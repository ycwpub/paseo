import React, { act, useCallback, useEffect, useState } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { ArkConnectionSchema } from "@getpaseo/protocol/ark-models";
import {
  ModelGatewayManagement,
  ModelGatewayPanel as ModelGatewayOverview,
} from "./model-gateway-panel";

function ModelGatewayPanel({ serverId }: { serverId: string }) {
  const [open, setOpen] = useState(false);
  const openManagement = useCallback(() => setOpen(true), []);
  useEffect(() => setOpen(false), [serverId]);
  return (
    <>
      <button type="button" onClick={openManagement}>
        管理代理
      </button>
      {open ? <ModelGatewayManagement serverId={serverId} /> : null}
    </>
  );
}
import { ModelProxyFields } from "./model-proxy-fields";
import { initialArkProviderValues } from "./ark-provider-form";
import { ArkAgentSheet } from "./ark-agent-sheet";
const fixture = vi.hoisted(() => ({
  request: vi.fn(),
  manageArk: vi.fn(),
  supported: true,
  routing: true,
  installPaths: true,
  diagnostics: true,
  copy: vi.fn(),
  connected: true,
  config: { arkConnections: {} as Record<string, unknown> },
}));
const client = { requestModelGateway: fixture.request };
const noop = () => {};
vi.mock("./model-management-state", async () => {
  const { createContext } = await import("react");
  return {
    useModelManagement: () => ({
      manageArk: fixture.manageArk,
      supported: true,
    }),
    ArkOperationContext: createContext(null),
  };
});
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_server: string, feature: string) =>
    fixture.supported &&
    (feature !== "modelGatewayRouting" || fixture.routing) &&
    (feature !== "modelGatewayInstallPaths" || fixture.installPaths) &&
    (feature !== "modelGatewayDiagnostics" || fixture.diagnostics),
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
vi.mock("@/utils/copy-to-clipboard", () => ({ copyToClipboard: fixture.copy }));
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
const installPaths = {
  python: "/home/user/.pyenv/versions/3.12.12",
  venv: "/independent/venv",
  litellm: "/independent/venv/lib/python3.12/site-packages",
};
const installation = {
  paths: installPaths,
  pythonVersion: "3.12.12",
  pip: { operation: "bootstrap" },
  canInstall: true,
  confirmationId: "checked-plan",
  items: [
    {
      component: "python",
      operation: "reuse",
      path: installPaths.python,
      version: "3.12.12",
    },
    { component: "venv", operation: "create", path: installPaths.venv },
    {
      component: "litellm",
      operation: "upgrade",
      path: installPaths.litellm,
      version: "1.80.0",
    },
    {
      component: "installer",
      operation: "download",
      path: "/tools/python-build",
      version: "2.6.0",
    },
  ],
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
  fixture.installPaths = true;
  fixture.diagnostics = true;
  fixture.connected = true;
  fixture.copy.mockResolvedValue(undefined);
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
it("checks host defaults without installing, shows all actions, and explicitly confirms installation", async () => {
  fixture.config = { arkConnections: {} };
  mount(<ModelGatewayPanel serverId="test" />);
  await page.getByRole("button", { name: "管理代理" }).click();
  await waitFor(() => expect(fixture.request).toHaveBeenCalledWith({ type: "status" }));
  expect((screen.getByTestId("model-gateway-python") as HTMLInputElement).value).toBe("");
  expect(screen.queryByText("接入代理的模型提供方")).toBeNull();
  expect(screen.queryByText("生成独立启动文件")).toBeNull();
  fixture.request.mockImplementation(async (action) => ({
    result:
      action.type === "inspect"
        ? { ...absent, installation }
        : { ...absent, stage: "python", port: 4000, installation },
    error: null,
  }));
  await page.getByTestId("model-gateway-check").click();
  expect(fixture.request.mock.calls.filter(([action]) => action.type === "install")).toEqual([]);
  expect(fixture.request).toHaveBeenCalledWith({ type: "inspect", port: 4000 });
  expect(screen.getByTestId("model-gateway-plan").textContent).toContain("Python · 复用 · 3.12.12");
  expect(screen.getByTestId("model-gateway-plan").textContent).toContain("venv · 创建");
  expect(screen.getByTestId("model-gateway-plan").textContent).toContain("LiteLLM · 升级 · 1.80.0");
  expect(screen.getByTestId("model-gateway-plan").textContent).toContain(
    "安装工具 / 依赖 · 下载 · 2.6.0",
  );
  expect(screen.getByTestId("model-gateway-plan").textContent).toContain("pip · 自动引导");
  expect(screen.getByTestId("model-gateway-plan").textContent).toContain("/tools/python-build");
  await page.getByRole("button", { name: "确认安装 / 更新", exact: true }).click();
  await waitFor(() =>
    expect(fixture.request).toHaveBeenCalledWith({
      type: "install",
      port: 4000,
      paths: installPaths,
      confirmationId: "checked-plan",
    }),
  );
  expect(screen.getByText(/准备 Python 环境/)).toBeTruthy();
  expect(
    (screen.getByTestId("model-gateway-install") as HTMLElement).getAttribute("aria-disabled"),
  ).toBe("true");
  await page.screenshot({
    path: "/Users/bytedance/.cache/paseo-model-gateway-install-paths-20261217/ui-confirm-install.png",
    fullPage: true,
  });
});
it("restores saved installation inputs and sends start/stop through the host", async () => {
  const stopped = {
    ...absent,
    stage: "ready",
    port: 4500,
    providerIds: [provider.id],
    paths: installPaths,
  };
  let running = false;
  fixture.request.mockImplementation(async (action) => {
    if (action.type === "start") running = true;
    if (action.type === "stop") running = false;
    return { result: { ...stopped, running }, error: null };
  });
  mount(<ModelGatewayPanel serverId="test" />);
  await page.getByRole("button", { name: "管理代理" }).click();
  await waitFor(() =>
    expect((screen.getByTestId("model-gateway-port") as HTMLInputElement).value).toBe("4500"),
  );
  expect((screen.getByTestId("model-gateway-python") as HTMLInputElement).value).toBe(
    installPaths.python,
  );
  expect((screen.getByTestId("model-gateway-venv") as HTMLInputElement).value).toBe(
    installPaths.venv,
  );
  expect((screen.getByTestId("model-gateway-litellm") as HTMLInputElement).value).toBe(
    installPaths.litellm,
  );
  const action = (name: string) =>
    screen.getByRole("button", { name }).getAttribute("aria-disabled");
  expect(action("启动")).toBeNull();
  expect(action("停止")).toBe("true");
  expect(action("重启")).toBe("true");
  expect(action("测试")).toBe("true");
  expect(action("日志")).toBeNull();
  await page.getByRole("button", { name: "启动", exact: true }).click();
  await waitFor(() => expect(fixture.request).toHaveBeenCalledWith({ type: "start" }));
  await waitFor(() => expect(action("启动")).toBe("true"));
  expect(action("停止")).toBeNull();
  expect(action("重启")).toBeNull();
  expect(action("测试")).toBeNull();
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await waitFor(() => expect(fixture.request).toHaveBeenCalledWith({ type: "stop" }));
  await waitFor(() => expect(action("停止")).toBe("true"));
  expect(action("启动")).toBeNull();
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
it("hides path installation on hosts without its capability while keeping existing controls", async () => {
  fixture.installPaths = false;
  fixture.request.mockResolvedValue({
    result: { ...absent, stage: "ready", port: 4500 },
    error: null,
  });
  mount(<ModelGatewayPanel serverId="test" />);
  await page.getByRole("button", { name: "管理代理" }).click();
  await waitFor(() => expect(screen.getByText(/升级主机后可安装或更新/)).not.toBeNull());
  expect(screen.queryByTestId("model-gateway-python")).toBeNull();
  expect(screen.queryByTestId("model-gateway-check")).toBeNull();
  await page.getByRole("button", { name: "启动", exact: true }).click();
  expect(fixture.request).toHaveBeenCalledWith({ type: "start" });
  expect(
    fixture.request.mock.calls.some(([action]) => ["inspect", "install"].includes(action.type)),
  ).toBe(false);
});
it("edits all paths, invalidates on port changes, cancels, and ignores polling plans", async () => {
  fixture.request.mockImplementation(async () => ({
    result: { ...absent, installation },
    error: null,
  }));
  mount(<ModelGatewayPanel serverId="test" />);
  await page.getByRole("button", { name: "管理代理" }).click();
  await page.getByTestId("model-gateway-python").fill("~/my python");
  await page.getByTestId("model-gateway-venv").fill("~/my venv");
  await page.getByTestId("model-gateway-litellm").fill("~/my packages");
  await page.getByTestId("model-gateway-check").click();
  expect(fixture.request).toHaveBeenCalledWith({
    type: "inspect",
    port: 4000,
    paths: {
      python: "~/my python",
      venv: "~/my venv",
      litellm: "~/my packages",
    },
  });
  expect(screen.getByTestId("model-gateway-plan").textContent).toContain(installPaths.python);
  await page.getByTestId("model-gateway-port").fill("4600");
  expect(screen.queryByTestId("model-gateway-plan")).toBeNull();
  await page.getByTestId("model-gateway-check").click();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  expect(screen.queryByTestId("model-gateway-plan")).toBeNull();
  const polls = fixture.request.mock.calls.filter(([action]) => action.type === "status").length;
  await waitFor(
    () =>
      expect(
        fixture.request.mock.calls.filter(([action]) => action.type === "status").length,
      ).toBeGreaterThan(polls),
    { timeout: 5000 },
  );
  expect((screen.getByTestId("model-gateway-python") as HTMLInputElement).value).toBe(
    "~/my python",
  );
  expect((screen.getByTestId("model-gateway-port") as HTMLInputElement).value).toBe("4600");
  expect(screen.queryByTestId("model-gateway-plan")).toBeNull();
  expect(fixture.request.mock.calls.some(([action]) => action.type === "install")).toBe(false);
});
it("shows invalid paths and transport failures without offering an install", async () => {
  fixture.request.mockImplementation(async (action) => ({
    result:
      action.type === "inspect"
        ? {
            ...absent,
            installation: {
              ...installation,
              canInstall: false,
              items: [
                {
                  component: "python",
                  operation: "reuse",
                  path: "/bad",
                  error: "Python 版本不兼容",
                },
              ],
            },
          }
        : absent,
    error: null,
  }));
  mount(<ModelGatewayPanel serverId="test" />);
  await page.getByRole("button", { name: "管理代理" }).click();
  await page.getByTestId("model-gateway-check").click();
  expect(screen.getByRole("alert").textContent).toBe("Python 版本不兼容");
  expect(screen.getByTestId("model-gateway-install").getAttribute("aria-disabled")).toBe("true");
  fixture.request.mockRejectedValueOnce(new Error("检查失败，请重试"));
  await page.getByTestId("model-gateway-check").click();
  expect(screen.getByRole("alert").textContent).toBe("检查失败，请重试");
  expect(screen.queryByTestId("model-gateway-plan")).toBeNull();
  expect(fixture.request.mock.calls.some(([action]) => action.type === "install")).toBe(false);
});
it("shows an install failure and requires checking again before retrying", async () => {
  fixture.request.mockImplementation(async (action) => {
    if (action.type === "install") throw new Error("安装计划已过期，请重新检查");
    return {
      result: action.type === "inspect" ? { ...absent, installation } : absent,
      error: null,
    };
  });
  mount(<ModelGatewayPanel serverId="test" />);
  await act(async () => {
    await page.getByRole("button", { name: "管理代理" }).click();
  });
  await act(async () => {
    await page.getByTestId("model-gateway-check").click();
  });
  await act(async () => {
    await page.getByTestId("model-gateway-install").click();
  });
  expect(screen.getByRole("alert").textContent).toBe("安装计划已过期，请重新检查");
  expect(screen.getByTestId("model-gateway-install").getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByTestId("model-gateway-check").getAttribute("aria-disabled")).not.toBe("true");
  expect(fixture.request.mock.calls.filter(([action]) => action.type === "install")).toHaveLength(
    1,
  );
  await act(async () => {
    await page.getByTestId("model-gateway-check").click();
  });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByTestId("model-gateway-install").getAttribute("aria-disabled")).not.toBe(
    "true",
  );
});
it("shows staged failure details, copies diagnostics, and runs environment diagnosis", async () => {
  const checks = [
    { id: "python", label: "Python", status: "pass", message: "Python 3.12.12 可用" },
    { id: "pip", label: "pip", status: "fail", message: "已有 venv 缺少 pip" },
  ];
  const diagnostics = "失败阶段：pip 依赖安装 (pip)\n原因：LiteLLM 依赖下载安装失败";
  fixture.request.mockImplementation(async (action) => ({
    result:
      action.type === "diagnose"
        ? { ...absent, stage: "failed", port: 4000, checks }
        : {
            ...absent,
            stage: "failed",
            port: 4000,
            error: "LiteLLM 依赖下载安装失败",
            errorStage: "pip",
            diagnostics,
          },
    error: null,
  }));
  mount(<ModelGatewayPanel serverId="test" />);
  await act(async () => {
    await page.getByRole("button", { name: "管理代理" }).click();
  });
  await waitFor(() => expect(screen.getByText("失败阶段：pip 依赖安装")).toBeTruthy());
  expect(screen.getByTestId("model-gateway-diagnostics").textContent).toContain(diagnostics);
  await page.getByTestId("model-gateway-copy-diagnostics").click();
  expect(fixture.copy).toHaveBeenCalledWith(diagnostics);
  await page.getByTestId("model-gateway-diagnose").click();
  await waitFor(() =>
    expect(fixture.request).toHaveBeenCalledWith({ type: "diagnose", port: 4000 }),
  );
  await waitFor(() => expect(screen.getByTestId("model-gateway-diagnostics-checks")).toBeTruthy());
  expect(screen.getByText("环境诊断")).toBeTruthy();
  expect(screen.getByText("pip · 失败")).toBeTruthy();
  expect(screen.getByText("已有 venv 缺少 pip")).toBeTruthy();
});
it("shows port validation and disables checking without sending an inspect", async () => {
  mount(<ModelGatewayPanel serverId="test" />);
  await act(async () => {
    await page.getByRole("button", { name: "管理代理" }).click();
  });
  await act(async () => {
    await page.getByTestId("model-gateway-port").fill("1023");
  });
  expect(screen.getByText("端口必须是 1024–65535 的整数")).not.toBeNull();
  expect(screen.getByTestId("model-gateway-check").getAttribute("aria-disabled")).toBe("true");
  expect(
    fixture.request.mock.calls.some(([action]) => ["inspect", "install"].includes(action.type)),
  ).toBe(false);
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
    path: "/Users/bytedance/.cache/paseo-model-gateway-install-paths-20261217/ui-agent-external.png",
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
    path: "/Users/bytedance/.cache/paseo-model-gateway-install-paths-20261217/ui-agent-launcher.png",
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
it.each(["edit", "host switch"])("does not restore a late inspection after %s", async (intent) => {
  let finish!: (value: unknown) => void;
  fixture.request.mockImplementation((action) => {
    if (action.type === "inspect")
      return new Promise((resolve) => {
        finish = resolve;
      });
    return Promise.resolve({ result: absent, error: null });
  });
  mount(<HostSwitcher />);
  await page.getByRole("button", { name: "管理代理" }).click();
  await page.getByTestId("model-gateway-check").click();
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  if (intent === "edit")
    await page.getByTestId("model-gateway-python").fill("~/edited while checking");
  else {
    await page.getByRole("button", { name: "切换主机" }).click();
    await page.getByRole("button", { name: "管理代理" }).click();
  }
  await act(async () => {
    finish({ result: { ...absent, installation }, error: null });
  });
  expect(screen.queryByTestId("model-gateway-plan")).toBeNull();
  const python = screen.getByTestId("model-gateway-python") as HTMLInputElement;
  expect(python.value).toBe(intent === "edit" ? "~/edited while checking" : "");
  expect(fixture.request.mock.calls.some(([action]) => action.type === "install")).toBe(false);
});
it("ignores a late status response after switching to a different host", async () => {
  let finish!: (value: unknown) => void;
  fixture.request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  fixture.request.mockResolvedValue({
    result: { ...absent, directory: "/new-host" },
    error: null,
  });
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
    path: "/Users/bytedance/.cache/paseo-model-gateway-install-paths-20261217/ui-model-details.png",
    fullPage: true,
  });
  fixture.request.mockResolvedValue({
    result: {
      ...absent,
      stage: "ready",
      port: 4600,
      routeCount: 1,
      models: models.slice(1),
    },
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
it("overview shows only gateway status and exposes management entry", async () => {
  fixture.request.mockResolvedValue({
    result: { ...absent, stage: "ready", port: 4500, running: true },
    error: null,
  });
  mount(<ModelGatewayOverview serverId="test" />);
  await waitFor(() => expect(screen.getByTestId("model-gateway-panel")).toBeTruthy());
  await waitFor(() =>
    expect(screen.getByTestId("model-gateway-overview-status").textContent).toContain(
      "安装完成 · 运行中",
    ),
  );
  expect(screen.getByRole("button", { name: "管理代理" })).toBeTruthy();
  expect(screen.queryByTestId("model-gateway-port")).toBeNull();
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
