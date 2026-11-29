import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { expect, test, vi } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import * as spawnUtils from "../../../utils/spawn.js";
import { ACPAgentSession } from "./acp-agent.js";

test("reports when a terminal process cannot be stopped during close", async () => {
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    kill: () => true,
  }) as unknown as ChildProcess;
  const spawn = vi.spyOn(spawnUtils, "spawnProcess").mockReturnValue(child);
  try {
    const session = new ACPAgentSession(
      { provider: "claude-acp", cwd: "/tmp/paseo-acp-test" },
      {
        provider: "claude-acp",
        logger: createTestLogger(),
        defaultCommand: ["claude", "--acp"],
        defaultModes: [],
        capabilities: {
          supportsStreaming: true,
          supportsSessionPersistence: true,
          supportsDynamicModes: true,
          supportsMcpServers: true,
          supportsReasoningStream: true,
          supportsToolInvocations: true,
        },
        terminateProcess: async () => "kill-timeout",
      },
    );
    const terminal = { sessionId: "session-1", command: "echo fixture" };
    await session.createTerminal(terminal);

    await expect(session.close()).rejects.toThrow("ACP process tree could not be stopped");
    await expect(session.createTerminal(terminal)).rejects.toThrow("ACP session is closed");
    expect(spawn).toHaveBeenCalledOnce();
  } finally {
    spawn.mockRestore();
  }
});
