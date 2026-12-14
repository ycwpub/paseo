import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { OpenCodeBridge } from "../agent/providers/opencode/bridge.js";
import {
  createMacSeatbeltProfile,
  resolveMacSeatbeltProcess,
} from "../../utils/mac-seatbelt-process.js";
import { runArkLauncher } from "./ark-launcher.js";
import type { ArkConnection } from "@getpaseo/protocol/ark-models";

const fixture = vi.hoisted(() => ({
  binary: "/bin/agent" as string | undefined,
  connection: {
    id: "ark-example",
    endpoint: "ep-example",
    api_key: "ARK_TEST_SECRET",
    base_url: "https://example.com/v3",
    wire_api: "responses",
    agents: ["opencode", "codex"],
    addTerminal: false,
  } as ArkConnection,
  args: [] as string[],
  env: {} as NodeJS.ProcessEnv,
  credential: vi.fn(async () => ({ value: "upstream-secret", status: "found" })),
  proxy: vi.fn(async () => ({
    baseUrl: "http://127.0.0.1:4321/v1",
    token: "local-token",
    close: async () => {},
  })),
}));
vi.mock("../../executable-resolution/executable-resolution.js", () => ({
  findExecutable: async () => fixture.binary,
}));
vi.mock("../persisted-config.js", () => ({
  loadPersistedConfigAsync: async () => ({
    daemon: { arkConnections: { "ark-example": fixture.connection } },
  }),
}));
vi.mock("./ark-credentials.js", () => ({ resolveArkCredential: fixture.credential }));
vi.mock("./ark-proxy.js", () => ({ startArkProxy: fixture.proxy }));
vi.mock("node:child_process", () => ({
  spawn: (_command: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
    fixture.args = args;
    fixture.env = options.env;
    const child = Object.assign(new EventEmitter(), { kill: vi.fn() });
    queueMicrotask(() => child.emit("exit", 0));
    return child;
  },
}));
const homes: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fixture.credential.mockClear();
  fixture.proxy.mockClear();
  fixture.binary = "/bin/agent";
  fixture.connection.agents = ["opencode", "codex"];
  delete fixture.connection.models;
  delete fixture.connection.defaultModelId;
  delete fixture.connection.legacyAliases;
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});
async function launch(agent = "opencode", args: string[] = []) {
  const home = await mkdtemp(path.join(os.tmpdir(), "ark-launch-test-"));
  homes.push(home);
  return runArkLauncher([
    "--paseo-home",
    home,
    "--connection",
    "ark-example",
    "--agent",
    agent,
    "--",
    ...args,
  ]);
}
test("actual launcher preserves the bridge-decorated OpenCode environment and other providers", async () => {
  const logger = {
    child() {
      return this;
    },
  };
  const bridge = new OpenCodeBridge({ paseoHome: "/tmp", logger: logger as never });
  Object.assign(bridge, {
    baseUrl: "http://127.0.0.1:1234",
    pluginUrl: "file:///tmp/paseo-bridge.mjs",
  });
  const inherited = {
    plugin: ["custom-plugin"],
    mcp: { tools: { type: "local", command: ["tool"] } },
    permission: { edit: "ask" },
    provider: { custom: { name: "Custom" }, "paseo-ark": { stale: true } },
    theme: "system",
  };
  const decorated = bridge.decorateServerEnv({
    OPENCODE_CONFIG_CONTENT: JSON.stringify(inherited),
  });
  vi.stubEnv("OPENCODE_CONFIG_CONTENT", decorated.OPENCODE_CONFIG_CONTENT);
  vi.stubEnv("ARK_TEST_SECRET", "upstream-secret");
  await launch();
  const result = JSON.parse(fixture.env.OPENCODE_CONFIG_CONTENT!);
  expect(result.plugin).toEqual(JSON.parse(decorated.OPENCODE_CONFIG_CONTENT!).plugin);
  expect(result).toMatchObject({
    mcp: inherited.mcp,
    permission: inherited.permission,
    theme: "system",
    provider: { custom: inherited.provider.custom },
  });
  expect(result.provider["paseo-ark"].stale).toBeUndefined();
  expect(result.model).toBe("paseo-ark/ep-example");
  expect(fixture.env.ARK_TEST_SECRET).toBeUndefined();
});
test("launcher receives a prepared selected model even when the native adapter sends no model flag", async () => {
  fixture.connection.models = {
    first: { endpoint: "ep-first" },
    second: { endpoint: "ep-SECOND" },
  };
  fixture.connection.defaultModelId = "first";
  vi.stubEnv("PASEO_ARK_MODEL_ID", "second");
  await launch("codex", ["app-server"]);
  expect(fixture.proxy).toHaveBeenCalledWith(expect.objectContaining({ endpoint: "ep-SECOND" }));
  expect(fixture.args.filter((arg) => arg.startsWith("model="))).toEqual(['model="ep-SECOND"']);
  expect(fixture.env.PASEO_ARK_MODEL_ID).toBeUndefined();
});

test("Claude SDK launch retains its prepared endpoint when another local ID overlaps", async () => {
  fixture.connection.agents = ["claude"];
  fixture.connection.models = {
    first: { endpoint: "ep-SECOND" },
    "ep-SECOND": { endpoint: "ep-OTHER" },
  };
  fixture.connection.defaultModelId = "first";
  vi.stubEnv("PASEO_ARK_MODEL_ID", "first");
  expect(await launch("claude", ["/sdk/cli.js", "--model", "ep-SECOND", "--print"])).toBe(0);
  expect(fixture.proxy).toHaveBeenCalledWith(expect.objectContaining({ endpoint: "ep-SECOND" }));
  expect(fixture.args).toEqual(["--model", "ep-SECOND", "--print"]);
});

test("prepared canonical selection is not reinterpreted as an overlapping legacy local ID", async () => {
  fixture.connection.models = { local: { endpoint: "ep-first" }, other: { endpoint: "ep-SECOND" } };
  fixture.connection.legacyAliases = {
    connectionIds: ["ark-old"],
    providerIds: ["ark-old-codex"],
    modelRefs: [
      {
        connectionId: "ark-old",
        providerId: "ark-old-codex",
        agent: "codex",
        modelId: "local",
        targetModelId: "other",
      },
    ],
  };
  vi.stubEnv("PASEO_ARK_MODEL_ID", "local");
  const home = await mkdtemp(path.join(os.tmpdir(), "ark-launch-test-"));
  homes.push(home);
  await runArkLauncher([
    "--paseo-home",
    home,
    "--connection",
    "ark-old",
    "--agent",
    "codex",
    "--",
    "app-server",
  ]);
  expect(fixture.proxy).toHaveBeenCalledWith(expect.objectContaining({ endpoint: "ep-first" }));
});
test.each(["{secret-malformed", "[]", "null", '{"provider":[]}'])(
  "actual launcher rejects malformed inherited config without echoing content: %s",
  async (content) => {
    vi.stubEnv("OPENCODE_CONFIG_CONTENT", content);
    await expect(launch()).rejects.toThrow("Invalid inherited OPENCODE_CONFIG_CONTENT");
  },
);
test.each(["missing", "unsupported", "empty", "conflict"])(
  "invalid %s selection never launches a child",
  async (kind) => {
    fixture.connection.models =
      kind === "empty"
        ? {}
        : {
            first: { endpoint: "ep-first", agents: ["codex"] },
            second: { endpoint: "ep-second", agents: ["codex"] },
          };
    fixture.args = [];
    const agent = kind === "unsupported" ? "opencode" : "codex";
    const args =
      kind === "empty"
        ? []
        : [
            "--model",
            kind === "missing" ? "unknown" : "first",
            ...(kind === "conflict" ? ["-c", 'model="second"'] : []),
          ];
    const errors: Record<string, string> = {
      empty: "no models",
      unsupported: "unsupported",
      conflict: "Conflicting",
      missing: "Unknown",
    };
    await expect(launch(agent, args)).rejects.toThrow(errors[kind]);
    expect(fixture.args).toEqual([]);
    expect(fixture.proxy).not.toHaveBeenCalled();
  },
);

test.each(["--model", "-m", "-c", "--config"])(
  "native %s selection leaves only one endpoint override",
  async (flag) => {
    fixture.connection.models = {
      first: { endpoint: "ep-first" },
      second: { endpoint: "ep-SECOND" },
    };
    fixture.connection.defaultModelId = "first";
    await launch("codex", [
      flag,
      flag.includes("config") || flag === "-c" ? 'model="second"' : "second",
      "app-server",
    ]);
    expect(fixture.args.filter((arg) => arg.startsWith("model="))).toEqual(['model="ep-SECOND"']);
    expect(fixture.args).toContain("app-server");
    expect(fixture.args).not.toContain("second");
  },
);

test("launcher option without a model value rejects before proxy or child", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "ark-launch-test-"));
  homes.push(home);
  await expect(
    runArkLauncher([
      "--paseo-home",
      home,
      "--connection",
      "ark-example",
      "--agent",
      "codex",
      "--model",
      "--",
    ]),
  ).rejects.toThrow("Missing");
  expect(fixture.proxy).not.toHaveBeenCalled();
});

test("empty provider error does not depend on a native CLI being installed", async () => {
  fixture.binary = undefined;
  fixture.connection.models = {};
  await expect(launch("codex")).rejects.toThrow("no models");
  expect(fixture.proxy).not.toHaveBeenCalled();
});

test("strict managed launcher never reads an upstream credential or starts a listener after wrapping", async () => {
  const port = "43123",
    lease = "a".repeat(32),
    token = "b".repeat(64);
  const network = {
    PASEO_PROJECT_NETWORK_ISOLATION: "1",
    PASEO_PROJECT_PROXY_PORT: port,
    PASEO_PROJECT_PROXY_TOKEN: "abcdefghijklmnop",
    PASEO_ARK_PROJECT_PORT: port,
    PASEO_ARK_PROJECT_LEASE: lease,
    PASEO_ARK_PROJECT_TOKEN: token,
  };
  const wrapped = resolveMacSeatbeltProcess({
    command: "/bin/ark-launcher",
    args: [],
    env: network,
  });
  expect(wrapped.args[1]).toBe(createMacSeatbeltProfile(Number(port)));
  expect(wrapped.args[1]).not.toContain("network-bind");
  for (const [key, value] of Object.entries(wrapped.env!)) vi.stubEnv(key, value);
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(
      JSON.stringify({ connection: fixture.connection, modelId: "ep-example", agent: "codex" }),
      {
        headers: { "content-type": "application/json" },
      },
    ),
  );
  await launch("codex");
  expect(fixture.credential).not.toHaveBeenCalled();
  expect(fixture.proxy).not.toHaveBeenCalled();
  expect(JSON.stringify(fixture.env)).not.toContain("upstream-secret");
});
