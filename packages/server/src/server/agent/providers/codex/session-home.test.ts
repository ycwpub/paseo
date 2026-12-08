import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { CodexAppServerAgentClient } from "../codex-app-server-agent.js";
import { createFakeCodexAppServer } from "./test-utils/fake-app-server.js";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { ProviderRuntimeSettings } from "../../provider-launch-config.js";

import { resolveCodexSessionHome } from "./session-home.js";

const temporaryDirectories: string[] = [];

async function createTemporaryHome(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "paseo-codex-home-"));
  temporaryDirectories.push(directory);
  return directory;
}

async function writeRollout(codexHome: string, relativeDirectory: string, threadId: string) {
  const directory = path.join(codexHome, relativeDirectory);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, `rollout-2026-08-24T12-00-00-${threadId}.jsonl`), "{}\n");
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("resolveCodexSessionHome", () => {
  test.each(["process", "runtime-home", "launch-home", "runtime-codex", "launch-codex", "actual"])(
    "S1 resume fallback uses effective %s home with spawn precedence",
    async (source) => {
      const root = await createTemporaryHome();
      const processHome = path.join(root, "process");
      const runtimeHome = path.join(root, "runtime");
      const launchHome = path.join(root, "launch");
      const runtimeCodex = path.join(root, "runtime-codex");
      const launchCodex = path.join(root, "launch-codex");
      const actual = path.join(root, "actual");
      const threadId = "s1-home-thread";
      for (const home of [
        path.join(processHome, ".codex"),
        path.join(runtimeHome, ".codex"),
        path.join(launchHome, ".codex"),
        runtimeCodex,
        launchCodex,
        actual,
      ]) {
        await writeRollout(home, "sessions", threadId);
      }
      vi.stubEnv("HOME", processHome);
      vi.stubEnv("CODEX_HOME", undefined);
      const runtime: ProviderRuntimeSettings = { env: {} };
      const launch: Record<string, string> = {};
      if (source !== "process") runtime.env = { HOME: runtimeHome };
      if (["launch-home", "launch-codex", "actual"].includes(source)) launch.HOME = launchHome;
      if (["runtime-codex", "launch-codex", "actual"].includes(source))
        runtime.env!.CODEX_HOME = runtimeCodex;
      if (["launch-codex", "actual"].includes(source)) launch.CODEX_HOME = launchCodex;
      const expected = {
        process: path.join(processHome, ".codex"),
        "runtime-home": path.join(runtimeHome, ".codex"),
        "launch-home": path.join(launchHome, ".codex"),
        "runtime-codex": runtimeCodex,
        "launch-codex": launchCodex,
        actual,
      }[source];
      const appServer = createFakeCodexAppServer({
        initialize: () => ({ codexHome: expected }),
      });
      const provider = new CodexAppServerAgentClient(createTestLogger(), runtime);
      const internals = provider as unknown as {
        goalsEnabledPromise: Promise<boolean>;
        autoReviewEnabledPromise: Promise<boolean>;
        spawnAppServer: (env?: Record<string, string>) => Promise<ChildProcessWithoutNullStreams>;
      };
      internals.goalsEnabledPromise = Promise.resolve(false);
      internals.autoReviewEnabledPromise = Promise.resolve(false);
      const spawn = vi.fn(async () => appServer.child);
      internals.spawnAppServer = spawn;
      let session;
      try {
        session = await provider.resumeSession(
          {
            sessionId: threadId,
            metadata: { cwd: root, ...(source === "actual" ? { codexHome: actual } : {}) },
          },
          undefined,
          { agentId: "s1-home-agent", env: launch },
        );
        expect(spawn.mock.calls[0]?.[0]).toMatchObject({ CODEX_HOME: expected });
        expect(session.describePersistence()).toMatchObject({
          nativeHandle: threadId,
          metadata: { codexHome: expected },
        });
        expect(appServer.requests().filter((r) => r.method === "thread/start")).toEqual([]);
      } finally {
        await session?.close();
        appServer.disconnect();
        vi.unstubAllEnvs();
      }
    },
  );

  test("finds an active rollout in the Aiden Codex home", async () => {
    const homeDir = await createTemporaryHome();
    const codexHome = path.join(homeDir, ".codex", "aiden-app-home");
    const threadId = "01a02363-3217-7ac3-a3fd-cfbbd1d60bb6";
    await writeRollout(codexHome, "sessions/2026/08/21", threadId);

    await expect(resolveCodexSessionHome(threadId, { homeDir })).resolves.toBe(codexHome);
  });

  test("finds an archived rollout in an explicit Codex home", async () => {
    const homeDir = await createTemporaryHome();
    const codexHome = path.join(homeDir, "custom-codex-home");
    const threadId = "01999999-1111-7222-8333-abcdefabcdef";
    await writeRollout(codexHome, "archived_sessions", threadId);

    await expect(
      resolveCodexSessionHome(threadId, {
        codexHome,
        homeDir,
      }),
    ).resolves.toBe(codexHome);
  });

  test("returns undefined when no candidate contains the thread", async () => {
    const homeDir = await createTemporaryHome();

    await expect(
      resolveCodexSessionHome("01aaaaaaaaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee", { homeDir }),
    ).resolves.toBeUndefined();
  });
});
