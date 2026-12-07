import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { spawn as spawnChild } from "node:child_process";
import { once } from "node:events";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { spawnProcess } from "../../utils/spawn.js";
import {
  captureAgentLaunchEnvironment,
  withAgentLaunchEnvironment,
  bindAgentLaunchEnvironment,
} from "./agent-launch-environment.js";
import {
  extractAgentLaunchIdentity,
  launchIdentityEnvironment,
  AgentLaunchIdentitySchema,
} from "./agent-launch-identity.js";
import { PiCliRuntime } from "./providers/pi/cli-runtime.js";
import { OmpCliRuntime } from "./providers/omp/cli-runtime.js";
import { JsonlRpcProcess } from "./providers/jsonl-rpc-process.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { buildOmpLaunch } from "./providers/omp/runtime.js";
import { createProviderEnv } from "./provider-launch-config.js";
import type { AgentLaunchContext } from "./agent-sdk-types.js";

describe("Final agent launch environment", () => {
  let root: string | undefined;
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  test("captures actual Pi spawn inheritance and runtime settings without changing process.env", async () => {
    root = await mkdtemp(path.join(tmpdir(), "agent-final-env-"));
    const fixture = path.join(root, "idle.cjs");
    await writeFile(fixture, "setInterval(() => {}, 1000);\n");
    const context: AgentLaunchContext = {};
    const captured = captureAgentLaunchEnvironment(context);
    const runtime = new PiCliRuntime({
      logger: createTestLogger(),
      command: [process.execPath, fixture],
      runtimeSettings: {
        env: {
          FEISHU_BOT_APP_ID: "fixture-app",
          BYTEDCLI_PROFILE: "fixture-profile",
          FEISHU_BOT_APP_SECRET: "fixture-secret",
        },
      },
    });
    const before = { ...process.env };
    const session = await withAgentLaunchEnvironment(context, () =>
      runtime.startSession({ cwd: root! }),
    );
    try {
      const actual = captured.require();
      expect(actual.FEISHU_BOT_APP_ID === "fixture-app").toBe(true);
      expect(actual.PATH === process.env.PATH).toBe(true);
      expect(Object.entries(before).every(([key, value]) => process.env[key] === value)).toBe(true);
      expect(extractAgentLaunchIdentity(actual).channels.includes("FEISHU_BOT_APP_SECRET")).toBe(
        true,
      );
    } finally {
      await session.close();
    }
  });

  test("blocks inherited OAuth channel before a real process spawns, including later session calls", async () => {
    const original = createProviderEnv({
      baseEnv: {},
      overlays: [
        { FEISHU_BOT_APP_ID: "app", BYTEDCLI_PROFILE: "profile", FEISHU_BOT_APP_SECRET: "old" },
      ],
    });
    const context: AgentLaunchContext = {};
    captureAgentLaunchEnvironment(context, {
      original,
      requested: { FEISHU_BOT_APP_SECRET: "fresh" },
    });
    const launch = buildOmpLaunch({
      command: [process.execPath],
      runtimeSettings: { env: { FEISHU_BOT_APP_SECRET: "fresh" } },
      session: { cwd: tmpdir(), env: original },
    });
    const env = createProviderEnv({
      baseEnv: {
        LARKSUITE_CLI_USER_ACCESS_TOKEN: "fixture-token",
        LARKSUITE_CLI_USER_OPEN_ID: "fixture-user",
      },
      overlays: [launch.env, { FEISHU_BOT_APP_SECRET: "fresh" }],
    });
    const session = await createTestAgentClient("pi").createSession({ provider: "pi" });
    session.startTurn = () => {
      const rpcProcess = new JsonlRpcProcess({
        launch: { command: process.execPath, args: ["-e", "process.exit(0)"], cwd: tmpdir(), env },
        logger: createTestLogger(),
      });
      return rpcProcess.close().then(() => ({ turnId: "forbidden" }));
    };
    expect(bindAgentLaunchEnvironment(session, context)).toBe(session);
    expect(() => session.startTurn()).toThrow(/identity|channel/);
  });

  test.each(["pi", "omp"] as const)(
    "captures actual %s injected transport final environment",
    async (provider) => {
      root = await mkdtemp(path.join(tmpdir(), "agent-injected-env-"));
      const fixture = path.join(root, "rpc.cjs");
      await writeFile(
        fixture,
        "process.stdout.write(JSON.stringify({type:'ready'})+'\\n'); setInterval(() => {}, 1000);\n",
      );
      const context: AgentLaunchContext = {};
      const capture = captureAgentLaunchEnvironment(context);
      const options = {
        logger: createTestLogger(),
        command: [process.execPath, fixture] as [string, ...string[]],
        runtimeSettings: {
          env: {
            FEISHU_BOT_APP_ID: "injected-app",
            BYTEDCLI_PROFILE: "injected-profile",
            FEISHU_BOT_APP_SECRET: "injected-secret",
          },
        },
        spawnProcess: (launch: { argv: string[]; cwd: string; env?: Record<string, string> }) =>
          spawnChild(launch.argv[0]!, launch.argv.slice(1), {
            cwd: launch.cwd,
            env: launch.env,
            stdio: ["pipe", "pipe", "pipe"],
          }),
      };
      const runtime = provider === "pi" ? new PiCliRuntime(options) : new OmpCliRuntime(options);
      const session = await withAgentLaunchEnvironment(context, () =>
        runtime.startSession({ cwd: root! }),
      );
      try {
        expect(capture.require().FEISHU_BOT_APP_ID === "injected-app").toBe(true);
        expect(capture.require().FEISHU_BOT_APP_SECRET === "injected-secret").toBe(true);
        expect(capture.require().PATH === process.env.PATH).toBe(true);
      } finally {
        await session.close();
      }
    },
  );

  test("unrelated provider probe process neither validates nor supplies original provenance", async () => {
    const context: AgentLaunchContext = {};
    const capture = captureAgentLaunchEnvironment(context, {
      original: {
        FEISHU_BOT_APP_ID: "app",
        BYTEDCLI_PROFILE: "profile",
        FEISHU_BOT_APP_SECRET: "old",
      },
    });
    const child = withAgentLaunchEnvironment(context, () =>
      spawnProcess(process.execPath, ["-e", "process.exit(0)"], { baseEnv: {} }),
    );
    await once(child, "exit");
    expect(capture.get()).toBeUndefined();
  });

  test("binding the typed session seam does not evaluate SDK probe getters", async () => {
    const session = await createTestAgentClient("codex").createSession({ provider: "codex" });
    const runtimeInfo = session.getRuntimeInfo.bind(session);
    let reads = 0;
    Object.defineProperty(session, "getRuntimeInfo", {
      configurable: true,
      get: () => {
        reads++;
        return runtimeInfo;
      },
    });
    bindAgentLaunchEnvironment(session, {});
    expect(reads).toBe(0);
    await session.close();
  });

  test("missing final provider capture cannot become trusted recovery provenance", () => {
    const captured = captureAgentLaunchEnvironment({ env: { FEISHU_BOT_APP_ID: "overlay-only" } });
    expect(() => captured.require()).toThrow(/final launch environment/);
  });

  test("durable identity schema excludes secrets and preserves proved channel presence", () => {
    const identity = extractAgentLaunchIdentity({
      FEISHU_BOT_APP_ID: "app",
      BYTEDCLI_PROFILE: "profile",
      FEISHU_BOT_APP_SECRET: "private-secret",
      PRIVATE_OTHER: "private-value",
    });
    const parsed = AgentLaunchIdentitySchema.parse(JSON.parse(JSON.stringify(identity)));
    expect(JSON.stringify(parsed).includes("private-secret")).toBe(false);
    expect(JSON.stringify(parsed).includes("private-value")).toBe(false);
    expect(launchIdentityEnvironment(parsed).FEISHU_BOT_APP_SECRET === "private-secret").toBe(
      false,
    );
    expect(() =>
      AgentLaunchIdentitySchema.parse({
        ...identity,
        identities: { FEISHU_BOT_APP_SECRET: "bad" },
      }),
    ).toThrow();
  });
});
