/**
 * @vitest-environment jsdom
 */
/* eslint-disable react-perf/jsx-no-new-function-as-prop -- Test-only DOM event adapter for SelectField. */
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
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

const providers = vi.hoisted(() => ({
  entries: [] as ProviderSnapshotEntry[],
  isLoading: false,
}));

vi.mock("./use-model-api", () => ({ useModelApi: () => mock.state }));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: providers.entries, isLoading: providers.isLoading }),
}));
vi.mock("@/components/ui/select-field", () => ({
  SelectField: ({
    label,
    value,
    options,
    onChange,
    disabled,
    testID,
  }: {
    label: string;
    value: string | null;
    options: { id: string; value: string; label: string }[];
    onChange: (value: string) => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <select
      aria-label={label}
      data-testid={testID}
      value={value ?? ""}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">请选择</option>
      {options.map((option) => (
        <option key={option.id} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));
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
  providers.entries = [];
  providers.isLoading = false;
});

const claudeProvider: ProviderSnapshotEntry = {
  provider: "claude",
  status: "ready",
  enabled: true,
  models: [
    { provider: "claude", id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5" },
    { provider: "claude", id: "claude-opus-4-1", label: "Claude Opus 4.1" },
  ],
};

const codexProvider: ProviderSnapshotEntry = {
  provider: "codex",
  status: "ready",
  enabled: true,
  models: [{ provider: "codex", id: "gpt-5-codex", label: "GPT-5 Codex" }],
};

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

  it("本机 Agent 模型 ID 从当前 Agent 的模型列表下拉选择", async () => {
    mock.state.config = baseConfig;
    providers.entries = [claudeProvider, codexProvider];
    render(<ModelApiSettingsPage serverId="host" />);
    const modelSelect = (await screen.findByTestId("model-api-grant-model-0")) as HTMLSelectElement;
    await waitFor(() => expect(modelSelect.value).toBe("claude-sonnet-4-5"));
    expect(screen.getByRole("option", { name: "Claude Opus 4.1" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "GPT-5 Codex" })).toBeNull();
  });

  it("模型变化时默认别名跟随模型 ID，自定义别名保持不变", async () => {
    mock.state.config = {
      ...baseConfig,
      grants: [{ alias: "claude-sonnet-4-5", model: "claude-sonnet-4-5" }],
    };
    providers.entries = [claudeProvider];
    render(<ModelApiSettingsPage serverId="host" />);
    const alias = screen.getByTestId("model-api-grant-alias-0") as HTMLInputElement;
    const modelSelect = (await screen.findByTestId("model-api-grant-model-0")) as HTMLSelectElement;
    await waitFor(() => expect(alias.value).toBe("claude-sonnet-4-5"));
    fireEvent.change(modelSelect, { target: { value: "claude-opus-4-1" } });
    expect(alias.value).toBe("claude-opus-4-1");
    fireEvent.change(alias, { target: { value: "chat" } });
    fireEvent.change(modelSelect, { target: { value: "claude-sonnet-4-5" } });
    expect(alias.value).toBe("chat");
  });

  it("新增 Agent 别名时默认与所选模型同名", async () => {
    mock.state.config = baseConfig;
    providers.entries = [claudeProvider];
    render(<ModelApiSettingsPage serverId="host" />);
    await waitFor(() =>
      expect((screen.getByTestId("model-api-grant-alias-0") as HTMLInputElement).value).toBe(
        "default",
      ),
    );
    fireEvent.click(screen.getByTestId("model-api-grant-add"));
    const alias = screen.getByTestId("model-api-grant-alias-1") as HTMLInputElement;
    const modelSelect = (await screen.findByTestId("model-api-grant-model-1")) as HTMLSelectElement;
    expect(alias.value).toBe("");
    fireEvent.change(modelSelect, { target: { value: "claude-opus-4-1" } });
    expect(alias.value).toBe("claude-opus-4-1");
  });

  it("已保存模型不在模型列表时仍保留显示", async () => {
    mock.state.config = {
      ...baseConfig,
      provider: "codex",
      grants: [{ alias: "chat", model: "ferry deepseek" }],
    };
    providers.entries = [codexProvider];
    render(<ModelApiSettingsPage serverId="host" />);
    const modelSelect = (await screen.findByTestId("model-api-grant-model-0")) as HTMLSelectElement;
    await waitFor(() => expect(modelSelect.value).toBe("ferry deepseek"));
    expect(screen.getByRole("option", { name: "ferry deepseek" })).toBeTruthy();
  });

  it("主机不支持时提示升级", () => {
    mock.supported = false;
    render(<ModelApiSettingsPage serverId="host" />);
    expect(screen.getByText(/不支持对外 Agent 能力/)).toBeTruthy();
  });
});
