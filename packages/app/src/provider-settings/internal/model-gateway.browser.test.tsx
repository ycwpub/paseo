import React, { act, useCallback, useState } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { ArkConnectionSchema } from "@getpaseo/protocol/ark-models";
import { ModelGatewayPanel } from "./model-gateway-panel";
import { ModelProxyFields } from "./model-proxy-fields";
import { initialArkProviderValues } from "./ark-provider-form";
import { ArkAgentSheet } from "./ark-agent-sheet";
const fixture = vi.hoisted(() => ({
  request: vi.fn(),
  manageArk: vi.fn(),
  supported: true,
  routing: true,
  connected: true,
  config: { arkConnections: {} as Record<string, unknown> },
}));
const client = { requestModelGateway: fixture.request };
const noop = () => {};
vi.mock("./model-management-state", async () => {
  const { createContext } = await import("react");
  return {
    useModelManagement: () => ({ manageArk: fixture.manageArk, supported: true }),
    ArkOperationContext: createContext(null),
  };
});
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_server: string, feature: string) =>
    fixture.supported && (feature !== "modelGatewayRouting" || fixture.routing),
  useHostFeatureAvailability: () => fixture.supported,
  useHostFeatureMap: () => new Map(),
  useHostFeatureAvailabilityMap: () => new Map(),
  hostSupportsFeature: () => fixture.supported,
  selectHostFeature: () => fixture.supported,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => client,
  useHostRuntimeIsConnected: () => fixture.connected,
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
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: fixture.config }),
}));
vi.mock("@/plugins/text-assist", () => ({ HostTextAssistControl: () => null }));
const provider = ArkConnectionSchema.parse({
  id: "ark-example",
  providerName: "Provider A",
  api_key: "MODEL_KEY",
  base_url: "https://provider.example/v1",
  endpoint: "model",
  agents: ["claude"],
});
const absent = {
  stage: "absent",
  port: undefined,
  providerIds: [],
  running: false,
  supported: true,
  directory: "/independent",
};
function mount(element: React.ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <SafeAreaProvider>{element}</SafeAreaProvider>
    </QueryClientProvider>,
  );
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await page.viewport(1100, 1500);
  vi.clearAllMocks();
  fixture.supported = true;
  fixture.routing = true;
  fixture.connected = true;
  fixture.config = { arkConnections: { [provider.id]: provider } };
  fixture.request.mockResolvedValue({ result: absent, error: null });
  fixture.manageArk.mockResolvedValue({
    connections: fixture.config.arkConnections,
    providerIds: [],
    saved: false,
    profilePath: "/independent/profiles/second/claude/start.command",
  });
});
afterEach(cleanup);
it("installs a generic service without providers and surfaces background progress", async () => {
  fixture.config = { arkConnections: {} };
  mount(<ModelGatewayPanel serverId="test" />);
  await page.getByRole("button", { name: "管理代理" }).click();
  await waitFor(() => expect(fixture.request).toHaveBeenCalledWith({ type: "status" }));
  await page.getByTestId("model-gateway-port").fill("4600");
  expect(screen.queryByText("接入代理的模型提供方")).toBeNull();
  expect(screen.queryByText("生成独立启动文件")).toBeNull();
  fixture.request.mockImplementation(async (action) => ({
    result:
      action.type === "install"
        ? { ...absent, stage: "python", port: 4600, providerIds: [], routeCount: 0 }
        : absent,
    error: null,
  }));
  await page.getByTestId("model-gateway-install").click();
  await waitFor(() =>
    expect(fixture.request).toHaveBeenCalledWith({
      type: "install",
      port: 4600,
    }),
  );
  expect(screen.getByText(/准备 Python 环境/)).toBeTruthy();
  expect(
    (screen.getByTestId("model-gateway-install") as HTMLElement).getAttribute("aria-disabled"),
  ).toBe("true");
  await page.screenshot({
    path: "/Users/bytedance/paseo/model-gateway-generic-install-20261216.png",
    fullPage: true,
  });
});
it("restores saved installation inputs and sends start/stop through the host", async () => {
  fixture.request.mockResolvedValue({
    result: { ...absent, stage: "ready", port: 4500, providerIds: [provider.id] },
    error: null,
  });
  mount(<ModelGatewayPanel serverId="test" />);
  await page.getByRole("button", { name: "管理代理" }).click();
  await waitFor(() =>
    expect((screen.getByTestId("model-gateway-port") as HTMLInputElement).value).toBe("4500"),
  );
  await page.getByRole("button", { name: "启动", exact: true }).click();
  await waitFor(() => expect(fixture.request).toHaveBeenCalledWith({ type: "start" }));
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await waitFor(() => expect(fixture.request).toHaveBeenCalledWith({ type: "stop" }));
});
it("gates unsupported hosts without sending unknown actions", async () => {
  fixture.supported = false;
  mount(<ModelGatewayPanel serverId="test" />);
  await page.getByRole("button", { name: "管理代理" }).click();
  expect(screen.getByText(/当前主机需要升级/)).toBeTruthy();
  expect(fixture.request).not.toHaveBeenCalled();
});
it("preserves legacy service controls while gating generic installation on older hosts", async () => {
  fixture.routing = false;
  fixture.request.mockResolvedValue({
    result: { ...absent, stage: "ready", port: 4500 },
    error: null,
  });
  mount(<ModelGatewayPanel serverId="test" />);
  await page.getByRole("button", { name: "管理代理" }).click();
  await waitFor(() =>
    expect(screen.getByTestId("model-gateway-install").getAttribute("aria-disabled")).toBe("true"),
  );
  await page.getByRole("button", { name: "启动", exact: true }).click();
  await waitFor(() => expect(fixture.request).toHaveBeenCalledWith({ type: "start" }));
  expect(fixture.request.mock.calls.some(([action]) => action.type === "install")).toBe(false);
});
function ExternalFields() {
  const [values, setValues] = useState({
    ...initialArkProviderValues(provider),
    proxyMode: "external" as const,
  });
  const change = useCallback(
    (key: string, value: unknown) => setValues((previous) => ({ ...previous, [key]: value })),
    [],
  );
  return <ModelProxyFields values={values} change={change} serverId="test" disabled={false} />;
}
it("accepts an external IP/domain address and a separate gateway key", async () => {
  mount(<ExternalFields />);
  await page.getByTestId("model-proxy-url").fill("https://gateway.example:8443/api/v1");
  await page.getByTestId("model-proxy-key").fill("EXTERNAL_GATEWAY_KEY");
  expect((screen.getByTestId("model-proxy-url") as HTMLInputElement).value).toBe(
    "https://gateway.example:8443/api/v1",
  );
  expect((screen.getByTestId("model-proxy-key") as HTMLInputElement).value).toBe(
    "EXTERNAL_GATEWAY_KEY",
  );
  await page.screenshot({
    path: "/Users/bytedance/paseo/model-gateway-agent-external-20261216.png",
    fullPage: true,
  });
});

const selectedProvider = ArkConnectionSchema.parse({
  ...provider,
  defaultModelId: "first",
  models: {
    first: { endpoint: "first-model", agents: ["claude"] },
    second: {
      endpoint: "second-model",
      name: "当前模型",
      agents: ["claude", "codex"],
      agentSettings: { claude: { proxy: { mode: "local" } } },
    },
  },
});
it("generates a launcher for the selected model and Claude settings in the Agent editor", async () => {
  mount(
    <ArkAgentSheet
      serverId="test"
      connection={selectedProvider}
      modelId="second"
      agent="claude"
      onClose={noop}
      onSaved={noop}
      presentation="page"
    />,
  );
  await page.getByRole("checkbox", { name: "同步为 Claude 默认连接" }).click();
  await page.getByTestId("ark-agent-profile").click();
  await waitFor(() =>
    expect(fixture.manageArk).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "profile",
        modelId: "second",
        agent: "claude",
        target: "agent",
        makeDefault: true,
      }),
    ),
  );
  const operation = fixture.manageArk.mock.calls[0][0];
  expect(operation.connection.models.second.agentSettings.claude.proxy.mode).toBe("local");
  expect(screen.getByTestId("ark-agent-profile-path").textContent).toContain(
    "second/claude/start.command",
  );
  await page.screenshot({
    path: "/Users/bytedance/paseo/model-gateway-agent-launcher-20261216.png",
    fullPage: true,
  });
});
it("tests the selected model through the Agent connection configuration", async () => {
  mount(
    <ArkAgentSheet
      serverId="test"
      connection={selectedProvider}
      modelId="second"
      agent="claude"
      onClose={noop}
      onSaved={noop}
      presentation="page"
    />,
  );
  await page.getByTestId("ark-check").click();
  await waitFor(() =>
    expect(fixture.manageArk).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "test",
        modelId: "second",
        agent: "claude",
        target: "agent",
      }),
    ),
  );
});
it("does not offer Claude default synchronization for other Agents", async () => {
  mount(
    <ArkAgentSheet
      serverId="test"
      connection={selectedProvider}
      modelId="second"
      agent="codex"
      onClose={noop}
      onSaved={noop}
      presentation="page"
    />,
  );
  expect(screen.queryByRole("checkbox", { name: "同步为 Claude 默认连接" })).toBeNull();
  await page.getByTestId("ark-agent-profile").click();
  await waitFor(() =>
    expect(fixture.manageArk).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "profile",
        modelId: "second",
        agent: "codex",
        makeDefault: false,
      }),
    ),
  );
});

function HostSwitcher() {
  const [host, setHost] = useState("old");
  const switchHost = useCallback(() => setHost("new"), []);
  return (
    <>
      <button type="button" onClick={switchHost}>
        切换主机
      </button>
      <ModelGatewayPanel serverId={host} />
    </>
  );
}
it("ignores a late status response after switching to a different host", async () => {
  let finish!: (value: unknown) => void;
  fixture.request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  fixture.request.mockResolvedValue({ result: { ...absent, directory: "/new-host" }, error: null });
  mount(<HostSwitcher />);
  await act(async () => {
    await page.getByRole("button", { name: "管理代理" }).click();
  });
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  await act(async () => {
    await page.getByRole("button", { name: "切换主机" }).click();
  });
  await act(async () => {
    await page.getByRole("button", { name: "管理代理" }).click();
  });
  await waitFor(() => expect(screen.getByText("独立目录：/new-host")).toBeTruthy());
  await act(async () => {
    finish({ result: { ...absent, directory: "/stale-host" }, error: null });
  });
  expect(screen.queryByText("独立目录：/stale-host")).toBeNull();
  expect(screen.getByText("独立目录：/new-host")).toBeTruthy();
});

it("shows registered model details and refreshes them from the host snapshot", async () => {
  const models = [
    {
      alias: "provider/first",
      model: "first-model",
      baseUrl: "https://api.example/v1",
      wireApi: "responses",
    },
    {
      alias: "provider/second",
      model: "second-model",
      baseUrl: "https://messages.example",
      wireApi: "messages",
    },
  ];
  fixture.request.mockResolvedValue({
    result: { ...absent, stage: "ready", port: 4600, routeCount: 2, models },
    error: null,
  });
  mount(<ModelGatewayPanel serverId="test" />);
  await act(async () => {
    await page.getByRole("button", { name: "管理代理" }).click();
  });
  await waitFor(() => expect(screen.getByText("已接入模型：2")).toBeTruthy());
  expect(screen.getByText("代理模型名：provider/first")).toBeTruthy();
  expect(screen.getByText("上游模型 ID：first-model")).toBeTruthy();
  expect(screen.getByText("上游地址：https://api.example/v1")).toBeTruthy();
  expect(screen.getByText("上游协议：Responses")).toBeTruthy();
  expect(screen.getByText("上游协议：Anthropic Messages")).toBeTruthy();
  await page.screenshot({
    path: "/Users/bytedance/.cache/paseo-gateway-model-info-20261216/model-details.png",
    fullPage: true,
  });
  fixture.request.mockResolvedValue({
    result: { ...absent, stage: "ready", port: 4600, routeCount: 1, models: models.slice(1) },
    error: null,
  });
  await waitFor(
    () => {
      expect(screen.getByText("已接入模型：1")).toBeTruthy();
      expect(screen.queryByText("代理模型名：provider/first")).toBeNull();
    },
    { timeout: 5000 },
  );
});
it.each([
  { name: "absent", result: absent, text: "已接入模型：尚未安装" },
  {
    name: "empty",
    result: { ...absent, stage: "ready", models: [], routeCount: 0 },
    text: "尚未接入模型，请在模型的 Agent 配置中选择本机代理并接入。",
  },
  {
    name: "legacy",
    result: { ...absent, stage: "ready", routeCount: 1 },
    text: "当前主机未提供模型详情，升级主机后可查看。",
  },
  {
    name: "broken",
    result: {
      ...absent,
      stage: "ready",
      modelsError: "读取已接入模型失败，请检查独立目录中的模型配置。",
    },
    text: "已接入模型：读取失败",
  },
])("explains the $name model information state", async ({ result, text }) => {
  fixture.request.mockResolvedValue({ result, error: null });
  mount(<ModelGatewayPanel serverId="test" />);
  await act(async () => {
    await page.getByRole("button", { name: "管理代理" }).click();
  });
  await waitFor(() => expect(screen.getByText(text)).toBeTruthy());
  if ("modelsError" in result)
    expect(screen.getByRole("alert").textContent).toContain(result.modelsError);
});
