import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  ConfirmedRecoveryController,
  RECOVERY_LIMIT,
  RECOVERY_TTL_MS,
} from "./confirmed-recovery.js";
import type { ManagedAgent } from "./agent-manager.js";

function fixture(home: string) {
  const agents = new Map<string, ManagedAgent>();
  let now = 1000;
  const controller = new ConfirmedRecoveryController(
    { now: () => now },
    (id) => agents.get(id),
    async () => [{ provider: "codex", id: "alt", label: "Alternative" }],
    home,
  );
  function owned(id: string) {
    const agent = {
      id,
      provider: "codex",
      config: { model: "original" },
      session: {},
      activeForegroundTurnId: "turn",
      activeTurnId: "turn",
    } as unknown as ManagedAgent;
    agents.set(id, agent);
    controller.capture(agent, `token-${id}`, { prompt: `original-${id}` });
    controller.bind(agent, "turn");
    controller.observe(
      agent,
      {
        type: "timeline",
        provider: "codex",
        turnId: "turn",
        providerWait: { subtype: "capacity", code: "serverOverloaded" },
        item: { type: "error", message: "capacity" },
      },
      false,
    );
    return agent;
  }
  return {
    agents,
    controller,
    owned,
    clock: (value: number) => {
      now = value;
    },
  };
}

describe("bounded recovery ownership", () => {
  it("reclaims stale physical ownership before capacity can starve a new owned request", async () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-r2-controller-"));
    try {
      const f = fixture(home);
      for (let i = 0; i < RECOVERY_LIMIT; i++) f.owned(`old-${i}`);
      f.agents.clear();
      f.owned("new");
      expect(await f.controller.list("new")).toHaveLength(3);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("never reissues an expired request on repeated facts for the same native turn", async () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-r2-controller-"));
    try {
      const f = fixture(home);
      const agent = f.owned("agent");
      const actions = await f.controller.list("agent");
      f.clock(1000 + RECOVERY_TTL_MS);
      f.controller.observe(
        agent,
        {
          type: "timeline",
          provider: "codex",
          turnId: "turn",
          providerWait: { subtype: "capacity", code: "serverOverloaded" },
          item: { type: "error", message: "same capacity" },
        },
        false,
      );
      expect(await f.controller.list("agent")).toEqual([]);
      expect(f.controller.get("agent", actions[1].actionId)).toMatchObject({ status: "expired" });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("expires a stored offer when the same agent ID owns a new physical runtime", async () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-r2-controller-"));
    try {
      const f = fixture(home);
      f.owned("agent");
      const old = (await f.controller.list("agent"))[1];
      f.agents.delete("agent");
      f.owned("agent");
      const current = (await f.controller.list("agent"))[1];
      expect(current.runtimeGeneration).not.toBe(old.runtimeGeneration);
      expect(current.requestVersion).not.toBe(old.requestVersion);
      expect(f.controller.get("agent", old.actionId)).toMatchObject({ status: "expired" });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("authenticated recovery transport binding", () => {
  it("persists authenticated actor privately with the same operation and original input", async () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-r2c-context-"));
    try {
      const f = fixture(home);
      f.owned("agent");
      const wait = (await f.controller.list("agent")).find((action) => action.kind === "wait")!;
      const dispatch = vi.fn();
      const actor = { clientId: "session-client", sessionId: "actual-session" };
      const receipt = await f.controller.confirm("agent", wait.actionId, dispatch, {
        actor,
        assertAuthorized: () => {},
      });
      expect(receipt).toMatchObject({ actionId: wait.actionId, status: "waiting" });
      const store = JSON.parse(
        readFileSync(join(home, "runtime", "confirmed-recovery.json"), "utf8"),
      );
      const operation = store.operations.find(
        (row: { actionId: string }) => row.actionId === wait.actionId,
      );
      expect(operation).toMatchObject({
        originalInput: { prompt: "original-agent" },
        binding: { confirmedBy: actor, resource: { agentId: "agent" } },
      });
      expect(f.controller.get("agent", wait.actionId)).not.toHaveProperty("binding");
      expect(f.controller.get("agent", wait.actionId)).not.toHaveProperty("originalInput");
      expect(dispatch).not.toHaveBeenCalled();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("revoked Session cannot claim or dispatch an otherwise offered operation", async () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-r2c-context-"));
    try {
      const f = fixture(home);
      f.owned("agent");
      const offered = (await f.controller.list("agent"))[1];
      const dispatch = vi.fn();
      const before = readFileSync(join(home, "runtime", "confirmed-recovery.json"));
      await expect(
        f.controller.confirm("agent", offered.actionId, dispatch, {
          actor: { clientId: "client", sessionId: "session" },
          assertAuthorized: () => {
            throw new Error("revoked");
          },
        }),
      ).rejects.toThrow("revoked");
      expect(readFileSync(join(home, "runtime", "confirmed-recovery.json"))).toEqual(before);
      expect(dispatch).not.toHaveBeenCalled();
      expect(f.controller.get("agent", offered.actionId)?.status).toBe("offered");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
