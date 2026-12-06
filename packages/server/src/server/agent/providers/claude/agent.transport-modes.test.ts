import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import type { Query, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createTestLogger } from "../../../../test-utils/test-logger.js";
import type { ProviderRuntimeSettings } from "../../provider-launch-config.js";
import { ClaudeAgentClient } from "./agent.js";
import type { ClaudeQueryInput } from "./query.js";

const transports = [
  { name: "Bedrock", key: "CLAUDE_CODE_USE_BEDROCK" },
  { name: "Vertex", key: "CLAUDE_CODE_USE_VERTEX" },
] as const;
const nonAutoModes = ["plan", "default", "acceptEdits", "bypassPermissions"];
let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "claude-transport-modes-"));
  vi.stubEnv("CLAUDE_CODE_USE_BEDROCK", "");
  vi.stubEnv("CLAUDE_CODE_USE_VERTEX", "");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

function createClient(env: Record<string, string>, aiden = false) {
  let endQuery!: () => void;
  const ended = new Promise<void>((resolve) => {
    endQuery = resolve;
  });
  const query = {
    close: vi.fn(endQuery),
    return: vi.fn(async () => {
      endQuery();
      return { done: true, value: undefined };
    }),
    interrupt: vi.fn(async () => undefined),
    setPermissionMode: vi.fn(async () => undefined),
    [Symbol.asyncIterator](): AsyncIterator<SDKMessage, void> {
      return {
        next: async () => {
          await ended;
          return { done: true, value: undefined };
        },
      };
    },
  } as unknown as Query;
  const queryFactory = vi.fn((_input: ClaudeQueryInput) => query);
  const resolveBinary = vi.fn(async () => "/test/claude");
  const client = new ClaudeAgentClient({
    logger: createTestLogger(),
    queryFactory,
    resolveBinary,
    resolveVersion: async () => "2.1.150",
    discoverModels: async () => [],
    configDir: root,
    aidenConfigDir: root,
    aidenModelCommandRunner: async () => ({ stdout: '{"models":[]}', stderr: "" }),
    ...(aiden ? { customProvider: { id: "aiden-claude" } } : {}),
    runtimeSettings: { env } satisfies ProviderRuntimeSettings,
  });
  return { client, queryFactory, query, resolveBinary };
}

describe.each([false, true])("Claude transport catalog (Aiden: %s)", (aiden) => {
  test.each(transports)("omits auto for $name from the configured environment", async ({ key }) => {
    const { client } = createClient({ [key]: " true " }, aiden);
    const catalog = await client.fetchCatalog({ scope: "workspace", cwd: root });
    expect(catalog.modes.map((mode) => mode.id)).toEqual(nonAutoModes);
    expect(catalog.defaultModeId).toBe("default");
  });

  test.each(["", "0", " false ", "NO", "off"])(
    "keeps auto for disabled transport flags (%s)",
    async (value) => {
      const { client } = createClient(
        { CLAUDE_CODE_USE_BEDROCK: value, CLAUDE_CODE_USE_VERTEX: value },
        aiden,
      );
      const catalog = await client.fetchCatalog({ scope: "workspace", cwd: root });
      expect(catalog.modes.map((mode) => mode.id)).toEqual([
        ...nonAutoModes.slice(0, 3),
        "auto",
        "bypassPermissions",
      ]);
      expect(catalog.defaultModeId).toBe("auto");
    },
  );
});

describe("Claude transport launch guards", () => {
  test.each(transports)(
    "rejects explicit auto before launching on $name",
    async ({ name, key }) => {
      const { client, queryFactory, resolveBinary } = createClient({});
      const session = await client.createSession(
        { provider: "claude", cwd: root, modeId: "auto" },
        { env: { [key]: "1" } },
      );
      const failed = vi.fn();
      const unsubscribe = session.subscribe((event) => {
        if (event.type === "turn_failed") failed(event.error);
      });
      try {
        await session.startTurn("must not launch");
        expect(failed).toHaveBeenCalledExactlyOnceWith(
          `Claude Auto 模式不支持 ${name}。请选择其他权限模式，或禁用环境变量 ${key}。`,
        );
        expect(queryFactory).not.toHaveBeenCalled();
        expect(resolveBinary).not.toHaveBeenCalled();
      } finally {
        unsubscribe();
        await session.close();
      }
    },
  );

  test.each(transports)(
    "rejects switching an already launched query to auto on $name",
    async ({ name, key }) => {
      const { client, queryFactory, query } = createClient({ [key]: "1" });
      const session = await client.createSession({
        provider: "claude",
        cwd: root,
        modeId: "default",
      });
      try {
        await session.setMode("acceptEdits");
        await expect(session.setMode("auto")).rejects.toThrow(
          `Claude Auto 模式不支持 ${name}。请选择其他权限模式，或禁用环境变量 ${key}。`,
        );
        expect(queryFactory).toHaveBeenCalledTimes(1);
        expect(query.setPermissionMode).toHaveBeenCalledExactlyOnceWith("acceptEdits");
        expect(await session.getCurrentMode()).toBe("acceptEdits");
      } finally {
        await session.close();
      }
    },
  );

  test("uses launch overlay rather than the host transport for auto admission", async () => {
    vi.stubEnv("CLAUDE_CODE_USE_BEDROCK", "1");
    const { client, queryFactory } = createClient({ CLAUDE_CODE_USE_VERTEX: "1" });
    const session = await client.createSession(
      { provider: "claude", cwd: root, modeId: "auto" },
      { env: { CLAUDE_CODE_USE_BEDROCK: "off", CLAUDE_CODE_USE_VERTEX: "0" } },
    );
    try {
      await session.startTurn("allowed");
      expect(queryFactory.mock.calls[0]?.[0].options.permissionMode).toBe("auto");
    } finally {
      await session.close();
    }
  });

  test.each(nonAutoModes)("retains %s launches on Bedrock", async (modeId) => {
    const { client, queryFactory } = createClient({ CLAUDE_CODE_USE_BEDROCK: "yes" });
    const session = await client.createSession({ provider: "claude", cwd: root, modeId });
    try {
      await session.startTurn("allowed");
      expect(queryFactory.mock.calls[0]?.[0].options.permissionMode).toBe(modeId);
    } finally {
      await session.close();
    }
  });
});

test("runtime mode listing stays transport-aware after SDK init", async () => {
  const { client } = createClient({});
  const session = await client.createSession(
    { provider: "claude", cwd: root, modeId: "default" },
    { env: { CLAUDE_CODE_USE_VERTEX: "yes" } },
  );
  try {
    expect((await session.getAvailableModes()).map((mode) => mode.id)).toEqual(nonAutoModes);
    await (
      session as unknown as {
        translateMessageToEvents(message: SDKMessage): Promise<unknown>;
      }
    ).translateMessageToEvents({
      type: "system",
      subtype: "init",
      session_id: "transport-session",
      permissionMode: "default",
      model: "opus",
    } as SDKMessage);
    expect((await session.getAvailableModes()).map((mode) => mode.id)).toEqual(nonAutoModes);
  } finally {
    await session.close();
  }
});
