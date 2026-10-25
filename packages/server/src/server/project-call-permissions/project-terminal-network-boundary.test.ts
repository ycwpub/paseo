import { describe, expect, it, vi } from "vitest";
import { installProjectTerminalNetworkBoundary } from "./project-terminal-network-boundary.js";

describe("Project terminal network boundary", () => {
  it("prepares the workspace policy before launching a terminal", async () => {
    const launch = vi.fn(async () => null);
    const manager = { createTerminal: launch };
    installProjectTerminalNetworkBoundary({
      platform: "darwin",
      manager,
      enforcer: {
        prepareExecutionEnvironment: async (workspaceId, source) => {
          expect(workspaceId).toBe("workspace-a");
          expect(source).toBe("terminal_process");
          return {
            PASEO_PROJECT_NETWORK_ISOLATION: "1",
            PASEO_PROJECT_PROXY_PORT: "43123",
            PASEO_PROJECT_PROXY_TOKEN: "abcdefghijklmnop",
          };
        },
      },
    });
    await manager.createTerminal({
      cwd: "/tmp",
      workspaceId: "workspace-a",
      env: { CUSTOM: "kept", PASEO_PROJECT_NETWORK_ISOLATION: "0" },
    });
    expect(launch).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: "/tmp",
        workspaceId: "workspace-a",
        command: "/usr/bin/sandbox-exec",
        env: expect.objectContaining({
          CUSTOM: "kept",
          HTTP_PROXY: "http://paseo:abcdefghijklmnop@127.0.0.1:43123",
        }),
      }),
    );
  });

  it("does not launch a terminal when network enforcement is unavailable", async () => {
    const launch = vi.fn(async () => null);
    const manager = { createTerminal: launch };
    installProjectTerminalNetworkBoundary({
      platform: "darwin",
      manager,
      enforcer: {
        prepareExecutionEnvironment: async () => {
          throw new Error("unavailable");
        },
      },
    });
    await expect(
      manager.createTerminal({ cwd: "/tmp", workspaceId: "workspace-a" }),
    ).rejects.toThrow("unavailable");
    expect(launch).not.toHaveBeenCalled();
  });
});
