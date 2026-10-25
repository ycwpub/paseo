import { describe, expect, it } from "vitest";
import { createServer } from "node:net";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACPAgentSession, DEFAULT_ACP_CAPABILITIES } from "../agent/providers/acp-agent.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { resolveWorkflowCommandEnvironment } from "../workflow/command-environment.js";

describe.skipIf(process.platform !== "darwin")("macOS daemon delegated processes", () => {
  it("sandboxes ACP terminal execution despite caller environment overrides", async () => {
    const target = createServer((socket) => socket.end());
    await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
    const port = (target.address() as { port: number }).port;
    const session = new ACPAgentSession(
      { provider: "claude-acp", cwd: tmpdir() },
      {
        provider: "claude-acp",
        logger: createTestLogger(),
        defaultCommand: ["unused"],
        defaultModes: [],
        capabilities: DEFAULT_ACP_CAPABILITIES,
        launchEnv: {
          PASEO_PROJECT_NETWORK_ISOLATION: "1",
          PASEO_PROJECT_PROXY_PORT: "1",
          PASEO_PROJECT_PROXY_TOKEN: "abcdefghijklmnop",
        },
      },
    );
    try {
      const { terminalId } = await session.createTerminal({
        sessionId: "test",
        command: "/usr/bin/python3",
        args: [
          "-c",
          `import socket\ntry: socket.create_connection(("127.0.0.1",${port}),1)\nexcept PermissionError: print("blocked")`,
        ],
        env: [{ name: "PASEO_PROJECT_NETWORK_ISOLATION", value: "0" }],
      });
      const exit = await session.waitForTerminalExit({ sessionId: "test", terminalId });
      expect(exit.exitCode).toBe(0);
      const output = await session.terminalOutput({ sessionId: "test", terminalId });
      expect(output.output.trim()).toBe("blocked");
    } finally {
      target.close();
      await session.close();
    }
  });

  it("sandboxes login-shell startup and does not cache Project credentials between runs", async () => {
    const directory = await mkdtemp(join(tmpdir(), "paseo-workflow-login-"));
    const shell = join(directory, "shell");
    await writeFile(
      shell,
      `#!/bin/sh
/usr/bin/python3 -c 'import socket,sys
try: socket.create_connection(("1.1.1.1",443),1);sys.exit(1)
except PermissionError: pass' || exit 1
printf '__PASEO_WORKFLOW_ENVIRONMENT__\\0'
env -0
`,
      { mode: 0o755 },
    );
    try {
      for (const token of ["abcdefghijklmnop", "ponmlkjihgfedcba"]) {
        const result = await resolveWorkflowCommandEnvironment(
          { inherit: "login-shell", variables: { PASEO_PROJECT_NETWORK_ISOLATION: "0" } },
          {
            baseEnvironment: { SHELL: shell, PATH: "/usr/bin:/bin" },
            networkEnvironment: {
              PASEO_PROJECT_NETWORK_ISOLATION: "1",
              PASEO_PROJECT_PROXY_PORT: "1",
              PASEO_PROJECT_PROXY_TOKEN: token,
            },
          },
        );
        expect(result.env.HTTP_PROXY).toContain(token);
        expect(result.env.PASEO_PROJECT_NETWORK_ISOLATION).toBe("1");
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
