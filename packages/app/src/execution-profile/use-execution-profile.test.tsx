/**
 * @vitest-environment jsdom
 */
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useExecutionProfile } from "./use-execution-profile";

const hosts = vi.hoisted(
  () =>
    new Map<
      string,
      {
        connected: boolean;
        supported: boolean;
        client: {
          getExecutionProfile: ReturnType<typeof vi.fn>;
          setExecutionProfile: ReturnType<typeof vi.fn>;
        };
      }
    >(),
);

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: (serverId: string) => hosts.get(serverId)?.client ?? null,
  useHostRuntimeIsConnected: (serverId: string) => hosts.get(serverId)?.connected ?? false,
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (serverId: string, feature: string) => {
    expect(feature).toBe("executionProfile");
    return hosts.get(serverId)?.supported ?? false;
  },
}));

function setupHost(serverId: string, zeroInjection = false) {
  const host = {
    connected: true,
    supported: true,
    client: {
      getExecutionProfile: vi.fn().mockResolvedValue({ requestId: serverId, zeroInjection }),
      setExecutionProfile: vi
        .fn()
        .mockImplementation((value: boolean) =>
          Promise.resolve({ requestId: serverId, zeroInjection: value }),
        ),
    },
  };
  hosts.set(serverId, host);
  return host;
}

afterEach(() => {
  hosts.clear();
  vi.clearAllMocks();
});

describe("useExecutionProfile", () => {
  it("get 成功后返回 zeroInjection", async () => {
    setupHost("host-a", true);
    const { result } = renderHook(() => useExecutionProfile("host-a"));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.zeroInjection).toBe(true);
    expect(result.current.error).toBeNull();
  });

  it("save 成功后更新 zeroInjection", async () => {
    const host = setupHost("host-a", false);
    const { result } = renderHook(() => useExecutionProfile("host-a"));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await result.current.save(true);
    await waitFor(() => expect(result.current.zeroInjection).toBe(true));
    expect(host.client.setExecutionProfile).toHaveBeenCalledWith(true);
    expect(result.current.saving).toBe(false);
  });

  it("get 失败暴露 error 状态", async () => {
    const host = setupHost("host-a");
    host.client.getExecutionProfile.mockRejectedValue(new Error("read-failed"));
    const { result } = renderHook(() => useExecutionProfile("host-a"));
    await waitFor(() => expect(result.current.error).toBe("read-failed"));
  });

  it("不支持时不发起 RPC 调用", async () => {
    const host = setupHost("host-a");
    host.supported = false;
    renderHook(() => useExecutionProfile("host-a"));
    await Promise.resolve();
    expect(host.client.getExecutionProfile).not.toHaveBeenCalled();
  });
});
