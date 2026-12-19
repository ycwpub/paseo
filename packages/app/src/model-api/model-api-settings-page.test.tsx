/**
 * @vitest-environment jsdom
 */
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelApiSettingsPage } from "./model-api-settings-page";

interface MockConfig {
  enabled: boolean;
  provider: string;
  grants: { alias: string; model: string }[];
  maxBodyBytes: number;
  maxConcurrency: number;
  defaultDeadlineMs: number;
  clientTokenSet: boolean;
  providerSupported: boolean;
}

const mock = vi.hoisted(() => ({
  state: {
    config: null as MockConfig | null,
    configLoading: false,
    configError: null as Error | null,
    configReady: true,
    refresh: vi.fn(async () => {}),
    saveConfig: vi.fn(
      async (
        _config: unknown,
        _token?: string,
      ): Promise<{ config: MockConfig | null; error: string | null }> => ({
        config: null,
        error: null,
      }),
    ),
    statusEnabled: false,
    statusView: null as unknown,
    invocations: [],
    isRefreshing: false,
  },
  supported: true,
  connected: true,
}));

vi.mock("./use-model-api", () => ({ useModelApi: () => mock.state }));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: () => mock.supported,
  useHostFeatureAvailability: () => mock.supported,
  useHostFeatureMap: () => new Map(),
  useHostFeatureAvailabilityMap: () => new Map(),
  hostSupportsFeature: () => mock.supported,
  selectHostFeature: () => mock.supported,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeIsConnected: () => mock.connected,
  useHostRuntimeClient: () => null,
  getHostRuntimeStore: () => null,
  useHostRuntimeConnectionStatus: () => "connected",
  useHostRuntimeConnectionStatuses: () => ({}),
  useHostRuntimeSnapshot: () => null,
  useHostRuntimeLastError: () => null,
  useHostRuntimeHelloRejection: () => null,
  useHostRuntimeIsDirectoryLoading: () => false,
  useHostRegistryStatus: () => "ready",
  useHostRegistryLoaded: () => true,
  useHostConfirmation: () => null,
  useHostMutations: () => ({}),
  useHostRuntimeAgentDirectoryStatus: () => "ready",
  getHostRuntimeConnectionStatusSince: () => null,
  useHosts: () => [],
}));

const baseConfig = {
  enabled: false,
  provider: "claude",
  grants: [{ alias: "default", model: "claude-sonnet-4-5" }],
  maxBodyBytes: 1_000_000,
  maxConcurrency: 4,
  defaultDeadlineMs: 300_000,
  clientTokenSet: true,
  providerSupported: true,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mock.supported = true;
  mock.connected = true;
  mock.state.config = null;
  mock.state.configReady = true;
  mock.state.saveConfig.mockResolvedValue({ config: null, error: null });
});

describe("ModelApiSettingsPage", () => {
  it("展示完整配置并支持一键开启", async () => {
    mock.state.config = baseConfig;
    mock.state.saveConfig.mockResolvedValue({
      config: { ...baseConfig, enabled: true },
      error: null,
    });
    render(<ModelApiSettingsPage serverId="host" />);
    expect(screen.getByTestId("model-api-settings-page")).toBeTruthy();
    await waitFor(() =>
      expect((screen.getByTestId("model-api-grant-alias-0") as HTMLInputElement).value).toBe(
        "default",
      ),
    );
    expect(screen.getByTestId("model-api-effective-status").textContent).toContain("未开启");
    fireEvent.click(screen.getByTestId("model-api-enabled"));
    await waitFor(() => expect(mock.state.saveConfig).toHaveBeenCalledTimes(1));
    expect(mock.state.saveConfig).toHaveBeenCalledWith(
      {
        enabled: true,
        provider: "claude",
        grants: [{ alias: "default", model: "claude-sonnet-4-5" }],
        maxBodyBytes: 1_000_000,
        maxConcurrency: 4,
        defaultDeadlineMs: 300_000,
      },
      undefined,
    );
    await waitFor(() =>
      expect(screen.getByTestId("model-api-feedback").textContent).toContain("开启"),
    );
  });

  it("首次配置可以生成 Token，保存前缺少配置会提示错误", async () => {
    mock.state.config = null;
    render(<ModelApiSettingsPage serverId="host" />);
    fireEvent.click(screen.getByText("生成 Token"));
    expect(screen.getByTestId("model-api-generated-token").textContent).toContain("paseo-");
    fireEvent.click(screen.getByTestId("model-api-save"));
    await waitFor(() =>
      expect(screen.getByTestId("model-api-error").textContent).toContain(
        "至少需要一个 Agent 别名授权",
      ),
    );
    expect(mock.state.saveConfig).not.toHaveBeenCalled();
  });

  it("主机不支持时提示升级", () => {
    mock.supported = false;
    render(<ModelApiSettingsPage serverId="host" />);
    expect(screen.getByText(/不支持对外 Agent 能力/)).toBeTruthy();
  });
});
