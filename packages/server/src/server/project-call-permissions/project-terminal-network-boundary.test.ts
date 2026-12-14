import { describe, expect, it, vi } from "vitest";
import { installProjectTerminalNetworkBoundary } from "./project-terminal-network-boundary.js";

describe("Project terminal network boundary", () => {
  it("prepares optional managed transport before wrapping without changing the kernel profile", async () => {
    const launch = vi.fn(async () => null);
    const manager = { createTerminal: launch };
    const prepareManagedTransport = vi.fn(
      async (input: { workspaceId: string; networkEnv: Record<string, string> }) => {
        expect(input.workspaceId).toBe("workspace-a");
        expect(input.networkEnv.PASEO_PROJECT_PROXY_PORT).toBe("43123");
        return { PASEO_ARK_PROJECT_PORT: "43123", PASEO_ARK_PROJECT_TOKEN: "local-token" };
      },
    );
    installProjectTerminalNetworkBoundary({
      platform: "darwin",
      manager,
      enforcer: {
        prepareExecutionEnvironment: async () => ({
          PASEO_PROJECT_NETWORK_ISOLATION: "1",
          PASEO_PROJECT_PROXY_PORT: "43123",
          PASEO_PROJECT_PROXY_TOKEN: "abcdefghijklmnop",
        }),
      },
      prepareManagedTransport,
    });
    await manager.createTerminal({
      cwd: "/tmp",
      workspaceId: "workspace-a",
      command: "/bin/ark",
      args: ["--connection", "ark-example"],
    });
    expect(prepareManagedTransport).toHaveBeenCalledOnce();
    expect(launch.mock.calls[0]?.[0]).toMatchObject({
      command: "/usr/bin/sandbox-exec",
      env: { PASEO_ARK_PROJECT_PORT: "43123", PASEO_ARK_PROJECT_TOKEN: "local-token" },
    });
    expect(JSON.stringify(launch.mock.calls[0])).not.toContain("network-bind");
  });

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
