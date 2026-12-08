import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  LarkLaneService,
  resolveLarkLanePrincipal,
  type LarkLaneActor,
  type LarkLaneAdmitInput,
} from "./lark-lane-service.js";

const directories: string[] = [];
afterEach(() =>
  directories.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })),
);
function lanePath() {
  const dir = mkdtempSync(path.join(tmpdir(), "lark-lane-"));
  directories.push(dir);
  return path.join(dir, "lane.json");
}

function human(unionId: string, appId = "app-a"): LarkLaneActor {
  return {
    principal: resolveLarkLanePrincipal({ unionId, openId: null, appId, kind: "human" }),
    displayName: unionId,
  };
}
function humanByOpenId(openId: string, appId = "app-a"): LarkLaneActor {
  return {
    principal: resolveLarkLanePrincipal({ unionId: null, openId, appId, kind: "human" }),
    displayName: openId,
  };
}
function bot(openId: string, appId = "app-a"): LarkLaneActor {
  return {
    principal: resolveLarkLanePrincipal({ unionId: null, openId, appId, kind: "bot" }),
    displayName: null,
  };
}
function admitInput(actor: LarkLaneActor, threadId = "thread-1"): LarkLaneAdmitInput {
  return { botId: "bot-a", chatId: "chat-a", threadId, actor };
}

describe("Lark lane principal", () => {
  it("prefers a trusted union id over app+open id and keeps bot principals independent", () => {
    expect(
      resolveLarkLanePrincipal({ unionId: "u1", openId: "ou1", appId: "app-a", kind: "human" }),
    ).toMatchObject({ key: "union:u1" });
    expect(
      resolveLarkLanePrincipal({ unionId: null, openId: "ou1", appId: "app-a", kind: "human" }),
    ).toMatchObject({ key: "app:app-a:ou1" });
    const botPrincipal = resolveLarkLanePrincipal({
      unionId: "u1",
      openId: "ou1",
      appId: "app-a",
      kind: "bot",
    });
    expect(botPrincipal.key).toBe("bot:app-a:ou1");
    expect(botPrincipal.key).not.toBe("union:u1");
  });
});

describe("Lark lane admission", () => {
  it("isolates distinct humans under per-person policy and freezes each actor", async () => {
    const service = new LarkLaneService({ filePath: lanePath() });
    service.setPolicy("bot-a", "chat-a", "per-person", "isolated");
    const a = await service.admit(admitInput(human("u1")));
    const b = await service.admit(admitInput(human("u2")));
    expect(a.laneId).not.toBe(b.laneId);
    expect(a.actor.principal.key).toBe("union:u1");
    expect(b.actor.principal.key).toBe("union:u2");
  });

  it("shares one lane under shared policy and does not replace the initiating actor", async () => {
    const service = new LarkLaneService({ filePath: lanePath() });
    service.setPolicy("bot-a", "chat-a", "shared", "isolated");
    const first = await service.admit(admitInput(human("u1")));
    const second = await service.admit(admitInput(human("u2")));
    expect(second.laneId).toBe(first.laneId);
    expect(second.actor.principal.key).toBe("union:u1");
    expect(service.getFrozenActor(first.laneId)?.principal.key).toBe("union:u1");
  });

  it("does not map a bot message into a human lane even with matching open id", async () => {
    const service = new LarkLaneService({ filePath: lanePath() });
    service.setPolicy("bot-a", "chat-a", "per-person", "isolated");
    const a = await service.admit(admitInput(humanByOpenId("ou1")));
    const b = await service.admit(admitInput(bot("ou1")));
    expect(a.actor.principal.kind).toBe("human");
    expect(b.actor.principal.kind).toBe("bot");
    expect(a.laneId).not.toBe(b.laneId);
  });

  it("single-flights concurrent first messages onto one binding", async () => {
    const service = new LarkLaneService({ filePath: lanePath() });
    service.setPolicy("bot-a", "chat-a", "shared", "isolated");
    const [a, b] = await Promise.all([
      service.admit(admitInput(human("u1"))),
      service.admit(admitInput(human("u1"))),
    ]);
    expect(a.laneId).toBe(b.laneId);
    expect(JSON.parse(readFileSync(service.getFilePath(), "utf8")).bindings).toHaveLength(1);
  });

  it("materializes lanes strictly in admission order under FIFO", async () => {
    const service = new LarkLaneService({ filePath: lanePath() });
    service.setPolicy("bot-a", "chat-a", "per-person", "isolated");
    const order: string[] = [];
    const admit = async (name: string) => {
      const binding = await service.admit(admitInput(human(name)));
      order.push(binding.actor.principal.key);
    };
    await Promise.all([admit("u1"), admit("u2"), admit("u3")]);
    expect(order).toEqual(["union:u1", "union:u2", "union:u3"]);
  });

  it("bumps the policy epoch on switch and never resurrects old shared context", async () => {
    const filePath = lanePath();
    const service = new LarkLaneService({ filePath });
    service.setPolicy("bot-a", "chat-a", "shared", "isolated");
    const shared = await service.admit(admitInput(human("u1")));
    service.setPolicy("bot-a", "chat-a", "per-person", "isolated");
    const perPerson = await service.admit(admitInput(human("u1")));
    expect(perPerson.laneId).not.toBe(shared.laneId);
    expect(perPerson.policyEpoch).toBeGreaterThan(shared.policyEpoch);
    service.setPolicy("bot-a", "chat-a", "shared", "isolated");
    const sharedAgain = await service.admit(admitInput(human("u1")));
    expect(sharedAgain.laneId).not.toBe(shared.laneId);
    expect(service.getBinding(shared.laneId)).toBeNull();
  });

  it("defaults to isolated directory and requires an explicit shared choice", async () => {
    const service = new LarkLaneService({ filePath: lanePath() });
    expect(service.getPolicy("bot-a", "chat-a").directoryPolicy).toBe("isolated");
    const isolated = await service.admit(admitInput(human("u1")));
    expect(isolated.directoryPolicy).toBe("isolated");
    service.setPolicy("bot-a", "chat-a", "shared", "shared");
    const shared = await service.admit(admitInput(human("u1")));
    expect(shared.directoryPolicy).toBe("shared");
  });

  it("recovers bindings, frozen actors, and policy epochs after restart", async () => {
    const filePath = lanePath();
    const first = new LarkLaneService({ filePath });
    first.setPolicy("bot-a", "chat-a", "per-person", "isolated");
    const binding = await first.admit(admitInput(human("u1")));
    first.bindAgent(binding.laneId, "agent-1");
    const restarted = new LarkLaneService({ filePath });
    expect(restarted.getPolicy("bot-a", "chat-a").epoch).toBe(2);
    expect(restarted.getBinding(binding.laneId)).toMatchObject({
      laneId: binding.laneId,
      agentId: "agent-1",
      actor: { principal: { key: "union:u1" } },
    });
  });

  it("binds a distinct agent per lane and reports independent output routing", async () => {
    const service = new LarkLaneService({ filePath: lanePath() });
    service.setPolicy("bot-a", "chat-a", "per-person", "isolated");
    const a = await service.admit(admitInput(human("u1")));
    const b = await service.admit(admitInput(human("u2")));
    service.bindAgent(a.laneId, "agent-a");
    service.bindAgent(b.laneId, "agent-b");
    const lanes = service.listBindings("bot-a", "chat-a");
    expect(lanes).toHaveLength(2);
    expect(service.getBinding(a.laneId)?.agentId).toBe("agent-a");
    expect(service.getBinding(b.laneId)?.agentId).toBe("agent-b");
  });

  it("persists a private ledger with 0600 permissions", async () => {
    const filePath = lanePath();
    const service = new LarkLaneService({ filePath });
    await service.admit(admitInput(human("u1")));
    expect(statSync(filePath).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(filePath, "utf8")).bindings).toHaveLength(1);
  });

  it("enforces the binding and admission caps", async () => {
    const filePath = lanePath();
    const service = new LarkLaneService({ filePath, maxBindings: 1 });
    service.setPolicy("bot-a", "chat-a", "per-person", "isolated");
    await service.admit(admitInput(human("u1")));
    await expect(service.admit(admitInput(human("u2")))).rejects.toThrow("limit");
  });

  it("enforces the concurrent admission cap without losing the in-flight lane", async () => {
    const service = new LarkLaneService({ filePath: lanePath(), maxAdmissions: 1 });
    service.setPolicy("bot-a", "chat-a", "per-person", "isolated");
    const first = service.admit(admitInput(human("u1")));
    await expect(service.admit(admitInput(human("u2")))).rejects.toThrow("admission limit");
    await expect(first).resolves.toMatchObject({ actor: { principal: { key: "union:u1" } } });
  });

  it("enforces the policy cap for new group policies", () => {
    const service = new LarkLaneService({ filePath: lanePath(), maxPolicies: 1 });
    service.setPolicy("bot-a", "chat-a", "per-person", "isolated");
    expect(() => service.setPolicy("bot-a", "chat-b", "per-person", "isolated")).toThrow(
      "policy limit",
    );
  });

  it("round-trips a top-level (no-topic) binding with an empty threadId through reload", async () => {
    const filePath = lanePath();
    const first = new LarkLaneService({ filePath });
    first.setPolicy("bot-a", "chat-a", "shared", "isolated");
    await first.admit(admitInput(human("u1"), ""));
    // Reload from disk: an empty threadId (top-level chat message) must not fail validation.
    const reloaded = new LarkLaneService({ filePath });
    expect(reloaded.listBindings("bot-a", "chat-a")[0]?.threadId).toBe("");
  });
});
