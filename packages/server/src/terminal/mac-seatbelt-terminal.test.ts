import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import { createTerminal } from "./terminal.js";
import { installProjectTerminalNetworkBoundary } from "../server/project-call-permissions/project-terminal-network-boundary.js";

describe.skipIf(process.platform !== "darwin")("macOS terminal network isolation", () => {
  it("applies the sandbox before the PTY executable starts", async () => {
    const target = createServer((socket) => socket.end());
    await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
    const address = target.address();
    if (!address || typeof address === "string") throw new Error("Missing test port");
    const manager = { createTerminal };
    installProjectTerminalNetworkBoundary({
      manager,
      enforcer: {
        prepareExecutionEnvironment: async () => ({
          PASEO_PROJECT_NETWORK_ISOLATION: "1",
          PASEO_PROJECT_PROXY_PORT: String(address.port === 65535 ? 65534 : address.port + 1),
          PASEO_PROJECT_PROXY_TOKEN: "abcdefghijklmnop",
        }),
      },
    });
    const session = await manager.createTerminal({
      cwd: process.cwd(),
      workspaceId: "workspace-test",
      command: "/usr/bin/python3",
      args: [
        "-c",
        "import socket,sys\ntry:\n socket.create_connection(('127.0.0.1',int(sys.argv[1])),1)\n sys.exit(9)\nexcept PermissionError:\n sys.exit(0)",
        String(address.port),
      ],
      env: {
        PASEO_PROJECT_NETWORK_ISOLATION: "1",
        PASEO_PROJECT_PROXY_PORT: String(address.port === 65535 ? 65534 : address.port + 1),
        PASEO_PROJECT_PROXY_TOKEN: "abcdefghijklmnop",
      },
    });
    try {
      const exit = await new Promise<ReturnType<typeof session.getExitInfo>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Terminal did not exit")), 5000);
        session.onExit((info) => {
          clearTimeout(timer);
          resolve(info);
        });
      });
      expect(exit).toMatchObject({ exitCode: 0 });
    } finally {
      await session.killAndWait();
      target.close();
    }
  });
});
