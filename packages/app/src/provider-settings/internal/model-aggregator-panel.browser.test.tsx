import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import type { ModelAggregatorStatus } from "@getpaseo/protocol/model-aggregator";
import { ModelAggregatorConfigPanel as ModelAggregatorPanel } from "./model-aggregator-panel";
import { ModelAggregatorTargetPage } from "./model-aggregator-target-page";
import { ModelAggregatorPanel as ModelAggregatorOverview } from "./model-aggregator-overview";
import { ModelAggregatorAgentSection } from "./model-aggregator-agent-card";

const fixture = vi.hoisted(() => ({
  request: vi.fn(),
  coordinationRequest: vi.fn(),
  gatewayRequest: vi.fn(),
  copy: vi.fn(),
  patchConfig: vi.fn(),
  daemonConfig: {
    providers: {} as Record<
      string,
      { modelSources: Array<{ id: string; url: string; [key: string]: unknown }> }
    >,
  },
  supported: true,
  push: vi.fn(),
  replace: vi.fn(),
  dismissTo: vi.fn(),
}));

const client = {
  requestModelAggregator: fixture.request,
  requestModelCoordination: fixture.coordinationRequest,
  requestModelGateway: fixture.gatewayRequest,
};

vi.mock("@/utils/copy-to-clipboard", () => ({
  copyToClipboard: fixture.copy,
}));

vi.mock("expo-router", () => ({
  router: {
    push: fixture.push,
    replace: fixture.replace,
    dismissTo: fixture.dismissTo,
  },
  useLocalSearchParams: () => ({}),
}));

vi.mock("@/runtime/host-features", () => ({
  useHostFeature: () => fixture.supported,
  useHostFeatureAvailability: () => fixture.supported,
  useHostFeatureMap: () => new Map(),
  useHostFeatureAvailabilityMap: () => new Map(),
  hostSupportsFeature: () => fixture.supported,
  selectHostFeature: () => fixture.supported,
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => client,
  useHostRuntimeIsConnected: () => true,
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
  useHostRuntimeConnectionStatusSince: () => null,
  useHosts: () => [],
}));

vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({
    config: fixture.daemonConfig,
    patchConfig: fixture.patchConfig,
  }),
}));

const arkTarget = {
  id: "ark",
  name: "方舟",
  sourceType: "ark" as const,
  baseUrl: "https://ark.example/api",
  wireApi: "responses" as const,
  auth: { type: "bearer" as const, secretRef: "target-ark-key" },
  models: [
    {
      endpoint: "ep-20261214193227-fjkqw",
      modelName: "deepseek-v4-1-flash-261214",
      displayName: "DeepSeek V4.1 Flash",
      contextWindow: 200_000,
      tokensPerMinute: 120_000,
      maxConcurrency: 4,
      reasoningEfforts: ["low", "medium", "high"],
    },
  ],
  modelMapping: { prefix: "ark-" },
  match: { enabled: true, match: "prefix" as const, pattern: "ark-", priority: 90 },
};

const ferryTarget = {
  id: "ferry",
  name: "Ferry",
  sourceType: "ferry" as const,
  baseUrl: "http://127.0.0.1:8790/v1",
  wireApi: "responses" as const,
  auth: { type: "none" as const },
  models: [] as string[],
  match: { enabled: true, match: "prefix" as const, pattern: "ferry-", priority: 100 },
};

const statusFixture: ModelAggregatorStatus = {
  supported: true,
  platform: "darwin",
  directory: "/tmp/paseo-aggregator",
  installed: true,
  running: true,
  health: true,
  pid: 4321,
  port: 8791,
  host: "127.0.0.1",
  autostart: true,
  nodePath: "/usr/local/bin/node",
  mode: "local",
  accessKeyConfigured: true,
  remoteSecretConfigured: false,
  config: {
    version: 1,
    name: "Paseo 透明聚合",
    host: "127.0.0.1",
    port: 8791,
    autostart: true,
    defaultTargetId: "ark",
    maxBodyBytes: 134_217_728,
    targets: [arkTarget, ferryTarget],
    routes: [],
  },
  targets: [
    { ...arkTarget, secretConfigured: true },
    { ...ferryTarget, secretConfigured: false },
  ],
  checks: [
    { id: "node", label: "Node 运行时", status: "pass", message: "/usr/local/bin/node" },
    { id: "config", label: "路由配置", status: "pass", message: "2 个目标 / 2 个匹配条件" },
    { id: "service", label: "系统服务", status: "pass", message: "运行中" },
  ],
  codex: {
    configPath: "/tmp/codex-config.toml",
    providerPresent: true,
    isDefault: false,
    profilePresent: false,
  },
  conversionRuntime: {
    paths: {
      python: "/tmp/python3",
      venv: "/tmp/venv",
      litellm: "/tmp/site-packages",
    },
    ready: false,
    state: "missing",
  },
};

function mount(element: React.ReactElement) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <SafeAreaProvider>{element}</SafeAreaProvider>
    </QueryClientProvider>,
  );
}

function mountPanel() {
  return mount(<ModelAggregatorPanel serverId="test" />);
}

const coordinationStatusFixture = {
  supported: true,
  platform: "darwin" as const,
  directory: "/tmp/paseo-coordination",
  installed: true,
  running: true,
  health: true,
  pid: 4321,
  port: 8792,
  host: "127.0.0.1",
  autostart: true,
  nodePath: "/usr/local/bin/node",
  secretConfigured: true,
  embedded: true,
  config: {
    version: 1 as const,
    enabled: true,
    host: "127.0.0.1",
    port: 8792,
    autostart: true,
    coordinatorUrl: "",
    remoteHosts: [],
    fallbackLocal: true,
    tpmWaitMs: 86_400_000,
    lockWaitMs: 86_400_000,
  },
};

const gatewayStatusFixture = {
  stage: "absent" as const,
  port: 4500,
  providerIds: [],
  routeCount: 0,
  running: false,
  supported: true,
  directory: "/tmp/paseo-gateway",
};

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await page.viewport(1100, 1500);
  vi.clearAllMocks();
  fixture.daemonConfig = { providers: {} };
  fixture.supported = true;
  fixture.copy.mockResolvedValue(undefined);
  fixture.request.mockImplementation(async (action: { type: string; endpoint?: string }) => {
    if (action.type === "localKey") {
      return { result: { ...statusFixture, localKey: "local-agg-key" }, error: null };
    }
    if (action.type === "remoteKey") {
      return { result: { ...statusFixture, remoteKey: "remote-agg-key" }, error: null };
    }
    if (action.type === "resolveArkModelName") {
      return {
        result: {
          ...statusFixture,
          arkModelLookup: {
            endpoint: action.endpoint,
            modelName: `deepseek-v4-1-flash-${action.endpoint}`,
          },
        },
        error: null,
      };
    }
    if (action.type === "testRoute") {
      return {
        result: {
          ...statusFixture,
          routeTest: {
            model: "ark-ep-20261214193227-fjkqw",
            matched: true,
            routeName: "方舟 匹配条件",
            targetName: "方舟",
            finalUrl: "https://ark.example/api/v3/responses",
            upstreamModel: "ep-20261214193227-fjkqw",
          },
        },
        error: null,
      };
    }
    return { result: statusFixture, error: null };
  });
  fixture.coordinationRequest.mockImplementation(async (action: { type: string }) => {
    if (action.type === "localSecret") {
      return {
        result: { ...coordinationStatusFixture, localSecret: "local-secret" },
        error: null,
      };
    }
    return { result: coordinationStatusFixture, error: null };
  });
  fixture.gatewayRequest.mockResolvedValue({ result: gatewayStatusFixture, error: null });
});

afterEach(cleanup);

it("loads targets, tests a route and saves target match conditions without standalone routes", async () => {
  mountPanel();

  await waitFor(() =>
    expect((screen.getByTestId("aggregator-port") as HTMLInputElement).value).toBe("8791"),
  );
  expect(screen.getAllByText("方舟").length).toBeGreaterThan(0);
  expect(screen.getAllByText("Ferry").length).toBeGreaterThan(0);
  expect(screen.getByText(/匹配条件：前缀 · ark-/u)).toBeTruthy();
  expect(screen.queryByTestId("agg-route-pattern-0")).toBeNull();

  await page.getByTestId("aggregator-test-model").fill("ark-ep-20261214193227-fjkqw");
  await page.getByRole("button", { name: "测试匹配", exact: true }).click();

  await waitFor(() =>
    expect(fixture.request).toHaveBeenCalledWith({
      type: "testRoute",
      model: "ark-ep-20261214193227-fjkqw",
    }),
  );
  await waitFor(() =>
    expect(screen.getByTestId("aggregator-test-result").textContent).toContain("命中"),
  );
  expect(screen.getByTestId("aggregator-test-result").textContent).toContain("方舟");

  await page.getByTestId("aggregator-save").click();
  await waitFor(() =>
    expect(fixture.request.mock.calls.some((call) => call[0]?.type === "save")).toBe(true),
  );
  const saveCall = fixture.request.mock.calls.find((call) => call[0]?.type === "save");
  expect(saveCall?.[0].config.port).toBe(8791);
  expect(saveCall?.[0].config.targets).toHaveLength(2);
  expect(saveCall?.[0].config.routes).toEqual([]);
  const savedArk = saveCall?.[0].config.targets.find(
    (target: { id: string }) => target.id === "ark",
  );
  expect(savedArk.match).toMatchObject({ match: "prefix", pattern: "ark-" });
  expect(savedArk.models[0]).toMatchObject({
    endpoint: "ep-20261214193227-fjkqw",
    displayName: "DeepSeek V4.1 Flash",
    contextWindow: 200_000,
    tokensPerMinute: 120_000,
    maxConcurrency: 4,
    reasoningEfforts: ["low", "medium", "high"],
  });
});

it("sends install when saving and restarting the aggregator service", async () => {
  mountPanel();
  await waitFor(() =>
    expect((screen.getByTestId("aggregator-port") as HTMLInputElement).value).toBe("8791"),
  );
  await page.getByTestId("aggregator-install").click();
  await waitFor(() =>
    expect(fixture.request.mock.calls.some((call) => call[0]?.type === "install")).toBe(true),
  );
  const installCall = fixture.request.mock.calls.find((call) => call[0]?.type === "install");
  expect(installCall?.[0].config.port).toBe(8791);
  expect(fixture.request.mock.calls.some((call) => call[0]?.type === "save")).toBe(false);
});

it("toggles a target source from the list and saves it as disabled", async () => {
  mountPanel();
  await waitFor(() =>
    expect((screen.getByTestId("aggregator-port") as HTMLInputElement).value).toBe("8791"),
  );
  await page.getByTestId("agg-target-enabled-0").click();
  await page.getByTestId("aggregator-save").click();
  await waitFor(() =>
    expect(fixture.request.mock.calls.some((call) => call[0]?.type === "save")).toBe(true),
  );
  const saveCall = fixture.request.mock.calls.find((call) => call[0]?.type === "save");
  const savedArk = saveCall?.[0].config.targets.find(
    (target: { id: string }) => target.id === "ark",
  );
  expect(savedArk.match.enabled).toBe(false);
});

it("labels a transparent route test with every inbound protocol URL", async () => {
  fixture.request.mockImplementation(async (action: { type: string; endpoint?: string }) => {
    if (action.type === "resolveArkModelName") {
      return {
        result: {
          ...statusFixture,
          arkModelLookup: {
            endpoint: action.endpoint,
            modelName: `deepseek-v4-1-flash-${action.endpoint}`,
          },
        },
        error: null,
      };
    }
    if (action.type === "testRoute") {
      return {
        result: {
          ...statusFixture,
          routeTest: {
            model: "ferry-gpt-5",
            matched: true,
            targetName: "Ferry",
            finalUrls: [
              { protocol: "responses", url: "http://127.0.0.1:8790/v1/responses" },
              {
                protocol: "chat_completions",
                url: "http://127.0.0.1:8790/v1/chat/completions",
              },
              { protocol: "messages", url: "http://127.0.0.1:8790/v1/messages" },
            ],
            upstreamModel: "ferry-gpt-5",
          },
        },
        error: null,
      };
    }
    return { result: statusFixture, error: null };
  });
  mountPanel();
  await waitFor(() =>
    expect((screen.getByTestId("aggregator-port") as HTMLInputElement).value).toBe("8791"),
  );
  await page.getByTestId("aggregator-test-model").fill("ferry-gpt-5");
  await page.getByRole("button", { name: "测试匹配", exact: true }).click();
  await waitFor(() =>
    expect(screen.getByTestId("aggregator-test-result").textContent).toContain("跟随入站协议"),
  );
  const text = screen.getByTestId("aggregator-test-result").textContent ?? "";
  expect(text).toContain("Chat Completions → http://127.0.0.1:8790/v1/chat/completions");
  expect(text).toContain("Messages → http://127.0.0.1:8790/v1/messages");
});

it("opens a target detail page and adds Ferry/Ark targets through navigation", async () => {
  mountPanel();
  await waitFor(() => expect(screen.getByTestId("agg-open-target-0")).toBeTruthy());
  await page.getByTestId("agg-open-target-0").click();
  expect(fixture.push).toHaveBeenCalledWith("/settings/hosts/test/model-aggregator/ark");

  await page.getByTestId("agg-add-ferry-target").click();
  expect(fixture.push).toHaveBeenCalledWith(
    "/settings/hosts/test/model-aggregator/new?sourceType=ferry",
  );
  await page.getByTestId("agg-add-ark-target").click();
  expect(fixture.push).toHaveBeenCalledWith(
    "/settings/hosts/test/model-aggregator/new?sourceType=ark",
  );
  await page.getByTestId("agg-add-custom-target").click();
  expect(fixture.push).toHaveBeenCalledWith(
    "/settings/hosts/test/model-aggregator/new?sourceType=custom",
  );
});

it("creates and saves a custom third-party source from the new target page", async () => {
  mount(<ModelAggregatorTargetPage serverId="test" targetId="new" newSourceType="custom" />);
  await waitFor(() =>
    expect((screen.getByTestId("agg-target-name") as HTMLInputElement).value).toBe("自定义三方源"),
  );
  expect(screen.getAllByText("自定义三方源").length).toBeGreaterThan(0);
  expect(screen.getByTestId("agg-source-custom")).toBeTruthy();
  await page.getByTestId("agg-target-name").fill("团队第三方网关");
  await page.getByTestId("agg-target-base-url").fill("https://thirdparty.example/v1");
  await page.getByTestId("agg-target-prefix").fill("tp-");
  await page.getByTestId("agg-target-match-pattern").fill("tp-");
  await page.getByTestId("agg-add-model").click();
  await page.getByTestId("agg-model-endpoint-0").fill("gpt-5");
  await screen.findByDisplayValue("gpt-5");
  await page.getByTestId("agg-target-save").click();
  await waitFor(() =>
    expect(fixture.request.mock.calls.some((call) => call[0]?.type === "save")).toBe(true),
  );
  const saveCall = fixture.request.mock.calls.find((call) => call[0]?.type === "save");
  const saved = saveCall?.[0].config.targets.find(
    (target: { sourceType: string }) => target.sourceType === "custom",
  );
  expect(saved).toMatchObject({
    name: "团队第三方网关",
    sourceType: "custom",
    baseUrl: "https://thirdparty.example/v1",
    modelMapping: { prefix: "tp-" },
    match: { enabled: true, match: "prefix", pattern: "tp-" },
    models: [{ endpoint: "gpt-5" }],
  });
});

it("keeps the pulled model list when status polling refreshes without models", async () => {
  fixture.request.mockImplementation(async (action: { type: string }) => {
    if (action.type === "listModels") {
      return {
        result: {
          ...statusFixture,
          models: [
            {
              id: "ark-ep-20261214193227-fjkqw",
              targetId: "ark",
              upstreamId: "ep-20261214193227-fjkqw",
            },
          ],
        },
        error: null,
      };
    }
    return { result: statusFixture, error: null };
  });
  mountPanel();
  await waitFor(() =>
    expect((screen.getByTestId("aggregator-port") as HTMLInputElement).value).toBe("8791"),
  );

  await page.getByRole("button", { name: "拉取列表", exact: true }).click();
  await waitFor(() =>
    expect(screen.getAllByText(/ark-ep-20261214193227-fjkqw/).length).toBeGreaterThan(0),
  );
  await new Promise((resolve) => setTimeout(resolve, 2200));
  expect(screen.getAllByText(/ark-ep-20261214193227-fjkqw/).length).toBeGreaterThan(0);
  expect(screen.queryByText("尚未拉取模型列表。")).toBeNull();
});

it("refreshes pulled models when saved target metadata changes", async () => {
  let displayName = "旧展示名";
  const nextConfig = {
    ...statusFixture.config!,
    targets: [
      { ...arkTarget, models: [{ ...arkTarget.models[0]!, displayName: "新展示名" }] },
      ferryTarget,
    ],
  };
  fixture.request.mockImplementation(async (action: { type: string }) => {
    if (action.type === "listModels") {
      return {
        result: {
          ...statusFixture,
          models: [
            {
              id: "ark-ep-20261214193227-fjkqw",
              targetId: "ark",
              upstreamId: "ep-20261214193227-fjkqw",
              display_name: displayName,
            },
          ],
        },
        error: null,
      };
    }
    if (action.type === "save") {
      displayName = "新展示名";
      return { result: { ...statusFixture, config: nextConfig }, error: null };
    }
    return { result: statusFixture, error: null };
  });
  mountPanel();
  await waitFor(() => expect(screen.getByText("展示名：旧展示名")).toBeTruthy());
  await page.getByTestId("aggregator-save").click();
  await waitFor(() => expect(screen.getByText("展示名：新展示名")).toBeTruthy());
  expect(screen.queryByText("展示名：旧展示名")).toBeNull();
});

it("paginates pulled models ten per page and searches across all metadata", async () => {
  const models = Array.from({ length: 65 }, (_, index) => ({
    id: `model-${index}`,
    targetId: "ark",
    target_id: "ark",
    upstreamId: `ep-${index}`,
    upstream_id: `ep-${index}`,
    display_name: `模型 ${index}`,
    model_name: `deepseek-${index}`,
    context_window: 200_000,
    priority: index,
    tokens_per_minute: 1000 + index,
    max_concurrency: 4,
    source_type: "ark",
    wire_apis: ["responses", "chat_completions"],
    supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }],
  }));
  fixture.request.mockImplementation(async (action: { type: string }) => {
    if (action.type === "listModels") {
      return { result: { ...statusFixture, models }, error: null };
    }
    return { result: statusFixture, error: null };
  });
  mountPanel();
  await waitFor(() =>
    expect((screen.getByTestId("aggregator-port") as HTMLInputElement).value).toBe("8791"),
  );
  await page.getByRole("button", { name: "拉取列表", exact: true }).click();
  await waitFor(() =>
    expect(screen.getByText("共 65 个模型，展示全部模型与字段（每页 10 条）。")).toBeTruthy(),
  );
  expect(screen.getByText("model-0")).toBeTruthy();
  expect(screen.getByText("model-9")).toBeTruthy();
  expect(screen.queryByText("model-10")).toBeNull();
  expect(screen.getByText("展示名：模型 0")).toBeTruthy();
  expect(screen.getByText("上游 ID：ep-0")).toBeTruthy();
  expect(screen.getByText("TPM：1000")).toBeTruthy();
  expect(screen.getAllByText("上下文窗口：200000").length).toBe(10);
  expect(screen.getAllByText("最大并发：4").length).toBe(10);
  expect(screen.getAllByText("推理级别：low / high").length).toBe(10);
  expect(screen.getByTestId("aggregator-model-pager-status").textContent).toBe("第 1 / 7 页");

  await page.getByTestId("aggregator-model-pager-next").click();
  await waitFor(() => expect(screen.getByText("model-10")).toBeTruthy());
  expect(screen.queryByText("model-0")).toBeNull();
  expect(screen.getByTestId("aggregator-model-pager-status").textContent).toBe("第 2 / 7 页");

  await page.getByTestId("aggregator-model-search").fill("model-64");
  await waitFor(() => expect(screen.getByText("model-64")).toBeTruthy());
  expect(screen.queryByText("model-10")).toBeNull();
  expect(screen.getByText("展示名：模型 64")).toBeTruthy();
  expect(screen.getByText("上游 ID：ep-64")).toBeTruthy();
  expect(screen.getByText("TPM：1064")).toBeTruthy();
  expect(screen.getByText("共 65 个模型，匹配 1 个（每页 10 条）。")).toBeTruthy();
  expect(screen.queryByTestId("aggregator-model-pager-status")).toBeNull();

  await page.getByTestId("aggregator-model-search").fill("不存在");
  await waitFor(() => expect(screen.getByText("没有匹配的模型。")).toBeTruthy());

  await page.getByTestId("aggregator-model-search").fill("");
  await waitFor(() =>
    expect(screen.getByText("共 65 个模型，展示全部模型与字段（每页 10 条）。")).toBeTruthy(),
  );
  expect(screen.queryByText(/仅显示前 60 个/u)).toBeNull();
});

it("embeds coordination and LiteLLM conversion runtime checks inside the aggregator page", async () => {
  mountPanel();
  await waitFor(() => {
    expect(screen.getByTestId("model-coordination-panel")).toBeTruthy();
    expect(screen.getByText("协议转换（按需安装 LiteLLM）")).toBeTruthy();
    expect(screen.getByTestId("agg-conversion-runtime")).toBeTruthy();
  });
  expect(screen.queryByText("协议转换（内置）")).toBeNull();
  expect(screen.queryByTestId("coordination-port")).toBeNull();
  expect(screen.queryByTestId("coordination-host")).toBeNull();
  expect(screen.getAllByText(/模型聚合代理/).length).toBeGreaterThan(0);
  expect(screen.queryByText("模型聚合透明代理")).toBeNull();
});

it("checks Python/venv/LiteLLM paths and confirms on-demand installation", async () => {
  mountPanel();
  await waitFor(() =>
    expect((screen.getByTestId("agg-conversion-python") as HTMLInputElement).value).toBe(
      "/tmp/python3",
    ),
  );
  const plan = {
    paths: {
      python: "/tmp/python3",
      venv: "/tmp/venv",
      litellm: "/tmp/site-packages",
    },
    pythonVersion: "3.12.12",
    items: [
      { component: "python", operation: "reuse", path: "/tmp/python3", version: "3.12.12" },
      { component: "venv", operation: "create", path: "/tmp/venv" },
      {
        component: "litellm",
        operation: "install",
        path: "/tmp/site-packages",
        version: "1.113.5",
      },
    ],
    pip: { operation: "create" as const },
    canInstall: true,
    confirmationId: "confirm-1",
  };
  fixture.request.mockImplementation(async (action: { type: string }) => {
    if (action.type === "inspectConversionRuntime") {
      return {
        result: {
          ...statusFixture,
          conversionRuntime: {
            ...statusFixture.conversionRuntime!,
            installation: plan,
          },
        },
        error: null,
      };
    }
    if (action.type === "installConversionRuntime") {
      return {
        result: {
          ...statusFixture,
          conversionRuntime: {
            ...statusFixture.conversionRuntime!,
            state: "installing",
          },
        },
        error: null,
      };
    }
    return { result: statusFixture, error: null };
  });

  await page.getByTestId("agg-conversion-check").click();
  await waitFor(() =>
    expect(fixture.request).toHaveBeenCalledWith({
      type: "inspectConversionRuntime",
      paths: {
        python: "/tmp/python3",
        venv: "/tmp/venv",
        litellm: "/tmp/site-packages",
      },
    }),
  );
  await waitFor(() => expect(screen.getByTestId("agg-conversion-plan")).toBeTruthy());
  expect(screen.getByText(/venv · 创建/u)).toBeTruthy();
  expect(screen.getByText(/LiteLLM · 安装 · 1.113.5/u)).toBeTruthy();

  await page.getByTestId("agg-conversion-install").click();
  await waitFor(() =>
    expect(fixture.request).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "installConversionRuntime",
        paths: plan.paths,
        confirmationId: "confirm-1",
      }),
    ),
  );
});

it("copies the model aggregator access key and removes coordination secret controls", async () => {
  mountPanel();
  await waitFor(() => expect(screen.getByTestId("aggregator-copy-local-key")).toBeTruthy());
  expect(screen.queryByTestId("coordination-copy-local-secret")).toBeNull();
  expect(screen.queryByTestId("coordination-url")).toBeNull();
  expect(screen.queryByTestId("coordination-remote-secret")).toBeNull();

  await page.getByTestId("aggregator-copy-local-key").click();
  await waitFor(() => expect(fixture.request).toHaveBeenCalledWith({ type: "localKey" }));
  expect(fixture.copy).toHaveBeenCalledWith("local-agg-key");

  await page.getByTestId("coordination-save").click();
  await waitFor(() =>
    expect(fixture.coordinationRequest.mock.calls.some((call) => call[0]?.type === "save")).toBe(
      true,
    ),
  );
  const saveCall = fixture.coordinationRequest.mock.calls.find((call) => call[0]?.type === "save");
  expect(saveCall?.[0].config.coordinatorUrl).toBeUndefined();
  expect(saveCall?.[0].config.remoteHosts).toEqual([]);
  expect(saveCall?.[0].remoteSecrets).toBeUndefined();
  expect(screen.queryByTestId("coordination-add-host")).toBeNull();
});

it("moves Agent access to the Agents & Models page and exposes three protocols per target", async () => {
  mountPanel();
  await waitFor(() => expect(screen.getByTestId("model-aggregator-panel")).toBeTruthy());
  expect(screen.queryByText("Agent 接入")).toBeNull();
  cleanup();

  mount(<ModelAggregatorAgentSection serverId="test" />);
  await waitFor(() => expect(screen.getByText("Agent 接入")).toBeTruthy());
  expect(screen.getByTestId("aggregator-agent-connection").textContent).toContain(
    "http://127.0.0.1:8791",
  );
  cleanup();

  mount(<ModelAggregatorTargetPage serverId="test" targetId="ark" />);
  await waitFor(() =>
    expect((screen.getByTestId("agg-target-name") as HTMLInputElement).value).toBe("方舟"),
  );
  expect(screen.queryByText("Agent 接入")).toBeNull();
  expect(screen.queryByText("透明透传")).toBeNull();
  expect(screen.getByTestId("agg-wire-responses")).toBeTruthy();
  expect(screen.getByTestId("agg-wire-chat")).toBeTruthy();
  expect(screen.getByTestId("agg-wire-messages")).toBeTruthy();
  expect(screen.getByText(/可多选下游原生支持的协议/u)).toBeTruthy();
  expect(screen.getByText(/入站协议不在数组内时自动转换为数组首个协议/u)).toBeTruthy();

  await page.getByTestId("agg-wire-chat").click();
  await page.getByTestId("agg-target-save").click();
  await waitFor(() =>
    expect(fixture.request.mock.calls.some((call) => call[0]?.type === "save")).toBe(true),
  );
  const saveCall = fixture.request.mock.calls.find((call) => call[0]?.type === "save");
  const savedArk = saveCall?.[0].config.targets.find(
    (target: { id: string }) => target.id === "ark",
  );
  expect(savedArk.wireApis).toEqual(["responses", "chat_completions"]);
  expect(savedArk.wireApi).toBe("responses");
});

it("syncs aggregator model source URLs with wire_api and agent for every provider", async () => {
  fixture.daemonConfig = {
    providers: Object.fromEntries(
      ["codex", "claude", "traecli", "opencode"].map((provider) => [
        provider,
        {
          modelSources: [
            { id: "aggregator", url: "http://127.0.0.1:8791/v1/models" },
            { id: "custom", url: "https://example.com/models" },
          ],
        },
      ]),
    ),
  };
  mountPanel();
  await waitFor(() =>
    expect((screen.getByTestId("aggregator-port") as HTMLInputElement).value).toBe("8791"),
  );
  await page.getByTestId("aggregator-save").click();
  await waitFor(() => expect(fixture.patchConfig).toHaveBeenCalledTimes(1));
  const patch = fixture.patchConfig.mock.calls[0]?.[0] as {
    providers: Record<string, { modelSources: Array<{ id: string; url: string }> }>;
  };
  const expected: Record<string, string> = {
    codex: "http://127.0.0.1:8791/v1/models?wire_api=responses&agent=codex",
    claude: "http://127.0.0.1:8791/v1/models?wire_api=messages&agent=claude",
    traecli: "http://127.0.0.1:8791/v1/models?wire_api=responses&agent=traecli",
    opencode: "http://127.0.0.1:8791/v1/models?wire_api=chat_completions&agent=opencode",
  };
  for (const [provider, url] of Object.entries(expected)) {
    expect(patch.providers[provider]?.modelSources).toEqual([
      { id: "aggregator", url },
      { id: "custom", url: "https://example.com/models" },
    ]);
  }
});

it("offers every aggregated model in the default model dropdown", async () => {
  const ferryModels = Array.from({ length: 34 }, (_, index) => ({
    id: `ferry-model-${index + 1}`,
    targetId: "ferry",
  }));
  fixture.request.mockImplementation(async (action: { type: string }) => {
    if (action.type === "localKey") {
      return { result: { ...statusFixture, localKey: "local-agg-key" }, error: null };
    }
    if (action.type === "remoteKey") {
      return { result: { ...statusFixture, remoteKey: "remote-agg-key" }, error: null };
    }
    return { result: { ...statusFixture, models: ferryModels }, error: null };
  });
  mount(<ModelAggregatorAgentSection serverId="test" />);
  await waitFor(() => expect(screen.getByTestId("aggregator-agent-model-select")).toBeTruthy());
  await page.getByTestId("aggregator-agent-model-select").click();
  const lastOption = page.getByRole("button", { name: "ferry-model-34", exact: true });
  await expect.element(lastOption).toBeVisible();
  expect(page.getByRole("button", { name: "ferry-model-12", exact: true })).toBeTruthy();
  expect(document.querySelectorAll("[data-combobox-option-index]")).toHaveLength(34);
  await lastOption.click();
  await waitFor(() =>
    expect((screen.getByTestId("aggregator-agent-model") as HTMLInputElement).value).toBe(
      "ferry-model-34",
    ),
  );
});

it("renders nothing and sends no status request on hosts without the capability", async () => {
  fixture.supported = false;
  mountPanel();
  await waitFor(() => expect(screen.queryByTestId("model-aggregator-panel")).toBeNull());
  expect(fixture.request).not.toHaveBeenCalled();
});

it("overview lists aggregated sources and exposes configuration entry", async () => {
  mount(<ModelAggregatorOverview serverId="test" />);
  await waitFor(() => expect(screen.getByTestId("model-aggregator-panel")).toBeTruthy());
  await waitFor(() => expect(screen.getByText("方舟")).toBeTruthy());
  expect(screen.getByText("Ferry")).toBeTruthy();
  expect(screen.getByRole("button", { name: "配置" })).toBeTruthy();
  expect(screen.queryByTestId("aggregator-port")).toBeNull();
});

it("remote mode only shows the remote ip:port and key and saves them", async () => {
  const remoteUrl = "http://10.0.0.2:8791";
  const remoteStatus: ModelAggregatorStatus = {
    ...statusFixture,
    mode: "remote",
    remoteSecretConfigured: true,
    config: {
      ...statusFixture.config!,
      mode: "remote",
      remote: { url: remoteUrl },
    },
  };
  fixture.request.mockImplementation(async (action: { type: string }) => {
    if (action.type === "remoteKey") {
      return { result: { ...remoteStatus, remoteKey: "saved-remote-key" }, error: null };
    }
    if (action.type === "save") {
      return { result: { ...remoteStatus, ...action }, error: null };
    }
    return { result: remoteStatus, error: null };
  });
  mount(<ModelAggregatorOverview serverId="test" />);
  await waitFor(() => expect(screen.getByTestId("aggregator-remote-url")).toBeTruthy());
  expect((screen.getByTestId("aggregator-remote-url") as HTMLInputElement).value).toBe(
    "10.0.0.2:8791",
  );
  await waitFor(() =>
    expect((screen.getByTestId("aggregator-remote-key") as HTMLInputElement).value).toBe(
      "saved-remote-key",
    ),
  );
  expect(screen.queryByText("方舟")).toBeNull();
  expect(screen.queryByRole("button", { name: "配置" })).toBeNull();

  await page.getByTestId("aggregator-remote-url").fill("10.0.0.9:9000");
  await page.getByTestId("aggregator-remote-key").fill("new-remote-key");
  await page.getByTestId("aggregator-remote-save").click();
  await waitFor(() =>
    expect(fixture.request.mock.calls.some((call) => call[0]?.type === "save")).toBe(true),
  );
  const saveCall = fixture.request.mock.calls.find((call) => call[0]?.type === "save");
  expect(saveCall?.[0].config).toMatchObject({
    mode: "remote",
    remote: { url: "http://10.0.0.9:9000" },
  });
  expect(saveCall?.[0].secrets).toEqual({ "aggregator-remote-key": "new-remote-key" });
});

it("requires a remote key before saving remote mode", async () => {
  const remoteStatus: ModelAggregatorStatus = {
    ...statusFixture,
    mode: "remote",
    remoteSecretConfigured: false,
    config: {
      ...statusFixture.config!,
      mode: "remote",
      remote: { url: "http://10.0.0.2:8791" },
    },
  };
  fixture.request.mockImplementation(async () => ({ result: remoteStatus, error: null }));
  mount(<ModelAggregatorOverview serverId="test" />);
  await waitFor(() => expect(screen.getByTestId("aggregator-remote-save")).toBeTruthy());
  await page.getByTestId("aggregator-remote-key").fill("");
  await page.getByTestId("aggregator-remote-save").click();
  await waitFor(() =>
    expect(screen.getByTestId("aggregator-mode-feedback").textContent).toContain("需要密钥"),
  );
  expect(fixture.request.mock.calls.some((call) => call[0]?.type === "save")).toBe(false);
});

it("hides the pull models button for ark targets and only offers manual add", async () => {
  mount(<ModelAggregatorTargetPage serverId="test" targetId="ark" />);
  await waitFor(() =>
    expect((screen.getByTestId("agg-target-name") as HTMLInputElement).value).toBe("方舟"),
  );
  expect(screen.queryByTestId("agg-pull-ferry-models")).toBeNull();
  expect(screen.getByTestId("agg-add-model")).toBeTruthy();
  expect(screen.getByText(/方舟源不提供模型列表接口/u)).toBeTruthy();
  cleanup();

  mount(<ModelAggregatorTargetPage serverId="test" targetId="ferry" />);
  await waitFor(() =>
    expect((screen.getByTestId("agg-target-name") as HTMLInputElement).value).toBe("Ferry"),
  );
  expect(screen.getByTestId("agg-pull-ferry-models")).toBeTruthy();
});

it("target detail page edits ark manual models and match conditions", async () => {
  mount(<ModelAggregatorTargetPage serverId="test" targetId="ark" />);
  await waitFor(() =>
    expect((screen.getByTestId("agg-target-name") as HTMLInputElement).value).toBe("方舟"),
  );
  expect((screen.getByTestId("agg-target-base-url") as HTMLInputElement).value).toBe(
    "https://ark.example/api",
  );
  expect((screen.getByTestId("agg-target-match-pattern") as HTMLInputElement).value).toBe("ark-");
  expect((screen.getByTestId("agg-model-endpoint-0") as HTMLInputElement).value).toBe(
    "ep-20261214193227-fjkqw",
  );
  expect(screen.getByText("接入点")).toBeTruthy();
  expect(screen.getByText("模型名")).toBeTruthy();
  expect(screen.getByDisplayValue("DeepSeek V4.1 Flash")).toBeTruthy();
  expect(screen.queryByTestId("agg-pull-ferry-models")).toBeNull();
  expect(screen.getByText(/模型名会带上前缀： ark-\.\.\./u)).toBeTruthy();
  await page.getByTestId("agg-target-prefix").fill("ledger-");
  await waitFor(() => expect(screen.getByText(/模型名会带上前缀： ledger-\.\.\./u)).toBeTruthy());
  await page.getByTestId("agg-target-prefix").fill("ark-");
  await page.getByTestId("agg-model-priority-0").fill("120");

  await page.getByTestId("agg-target-match-pattern").fill("ark-");
  await page.getByTestId("agg-add-model").click();
  await page.getByTestId("agg-model-endpoint-1").fill("ep-second");
  await screen.findByDisplayValue("ep-second");
  fireEvent.blur(screen.getByTestId("agg-model-endpoint-1"));
  await waitFor(() =>
    expect((screen.getByTestId("agg-model-model-name-1") as HTMLInputElement).value).toBe(
      "deepseek-v4-1-flash-ep-second",
    ),
  );

  await page.getByTestId("agg-target-save").click();
  await waitFor(() =>
    expect(fixture.request.mock.calls.some((call) => call[0]?.type === "save")).toBe(true),
  );
  const saveCall = fixture.request.mock.calls.find((call) => call[0]?.type === "save");
  const savedArk = saveCall?.[0].config.targets.find(
    (target: { id: string }) => target.id === "ark",
  );
  expect(savedArk).toMatchObject({
    sourceType: "ark",
    baseUrl: "https://ark.example/api",
    match: { match: "prefix", pattern: "ark-" },
  });
  expect(savedArk.models).toHaveLength(2);
  expect(savedArk.models[0]).toMatchObject({
    endpoint: "ep-20261214193227-fjkqw",
    contextWindow: 200_000,
    tokensPerMinute: 120_000,
    maxConcurrency: 4,
    reasoningEfforts: ["low", "medium", "high"],
    priority: 120,
  });
  expect(savedArk.models[1]).toEqual({
    endpoint: "ep-second",
    modelName: "deepseek-v4-1-flash-ep-second",
  });
});

it("auto-resolves an Ark model name from the endpoint and supports manual retry", async () => {
  mount(<ModelAggregatorTargetPage serverId="test" targetId="ark" />);
  await waitFor(() =>
    expect((screen.getByTestId("agg-target-name") as HTMLInputElement).value).toBe("方舟"),
  );
  expect(
    screen.getByText(/填写接入点后会按当前 Base URL 与认证自动从方舟 API 获取模型名/u),
  ).toBeTruthy();

  await page.getByTestId("agg-model-endpoint-0").fill("ep-auto");
  fireEvent.blur(screen.getByTestId("agg-model-endpoint-0"));
  await waitFor(() =>
    expect((screen.getByTestId("agg-model-model-name-0") as HTMLInputElement).value).toBe(
      "deepseek-v4-1-flash-ep-auto",
    ),
  );
  const lookupCall = fixture.request.mock.calls.find(
    (call) => call[0]?.type === "resolveArkModelName",
  );
  expect(lookupCall?.[0]).toMatchObject({
    type: "resolveArkModelName",
    targetId: "ark",
    endpoint: "ep-auto",
    baseUrl: "https://ark.example/api",
    wireApis: ["responses"],
    auth: { type: "bearer", secretRef: "target-ark-key" },
  });

  fixture.request.mockClear();
  fireEvent.blur(screen.getByTestId("agg-model-endpoint-0"));
  await waitFor(() =>
    expect(fixture.request.mock.calls.some((call) => call[0]?.type === "resolveArkModelName")).toBe(
      false,
    ),
  );
  await page.getByTestId("agg-model-resolve-name-0").click();
  await waitFor(() =>
    expect(fixture.request.mock.calls.some((call) => call[0]?.type === "resolveArkModelName")).toBe(
      true,
    ),
  );
});

it("target detail page pulls Ferry models from the aggregator model list", async () => {
  fixture.request.mockImplementation(async (action: { type: string }) => {
    if (action.type === "listModels") {
      return {
        result: {
          ...statusFixture,
          models: [
            {
              id: "ferry-alpha",
              targetId: "ferry",
              upstreamId: "ferry-alpha",
              display_name: "Ferry Alpha",
              context_window: 64_000,
            },
          ],
        },
        error: null,
      };
    }
    return { result: statusFixture, error: null };
  });
  mount(<ModelAggregatorTargetPage serverId="test" targetId="ferry" />);
  await waitFor(() =>
    expect((screen.getByTestId("agg-target-name") as HTMLInputElement).value).toBe("Ferry"),
  );
  await page.getByTestId("agg-pull-ferry-models").click();
  await waitFor(() => expect(screen.getByTestId("agg-model-0")).toBeTruthy());
  expect((screen.getByTestId("agg-model-endpoint-0") as HTMLInputElement).value).toBe(
    "ferry-alpha",
  );
  expect((screen.getByTestId("agg-model-model-name-0") as HTMLInputElement).value).toBe(
    "Ferry Alpha",
  );
  expect((screen.getByTestId("agg-model-display-name-0") as HTMLInputElement).value).toBe("");
  expect(screen.getByText("模型 ID")).toBeTruthy();
  expect(screen.getByText("模型名")).toBeTruthy();
  expect((screen.getByTestId("agg-model-priority-0") as HTMLInputElement).placeholder).toBe("100");

  await page.getByTestId("agg-target-save").click();
  await waitFor(() =>
    expect(fixture.request.mock.calls.some((call) => call[0]?.type === "save")).toBe(true),
  );
  const saveCall = fixture.request.mock.calls.find((call) => call[0]?.type === "save");
  const savedFerry = saveCall?.[0].config.targets.find(
    (target: { id: string }) => target.id === "ferry",
  );
  expect(savedFerry.models).toEqual([
    { endpoint: "ferry-alpha", modelName: "Ferry Alpha", contextWindow: 64_000 },
  ]);
});

it("syncs Ferry models by keeping surviving manual config, removing expired models and adding new ones", async () => {
  const ferryWithModels = {
    ...ferryTarget,
    models: [
      {
        endpoint: "ferry-keep",
        modelName: "manual-model",
        displayName: "手动展示名",
        contextWindow: 200_000,
        tokensPerMinute: 120_000,
        maxConcurrency: 4,
        reasoningEfforts: ["low", "high"],
        priority: 150,
      },
      { endpoint: "ferry-expired", displayName: "过期模型" },
    ],
  };
  const syncStatus: ModelAggregatorStatus = {
    ...statusFixture,
    config: {
      ...statusFixture.config!,
      targets: [arkTarget, ferryWithModels],
    },
    targets: [
      { ...arkTarget, secretConfigured: true },
      { ...ferryWithModels, secretConfigured: false },
    ],
  };
  fixture.request.mockImplementation(async (action: { type: string }) => {
    if (action.type === "listModels") {
      return {
        result: {
          ...syncStatus,
          models: [
            {
              id: "ferry-keep",
              targetId: "ferry",
              upstreamId: "ferry-keep",
              display_name: "上游展示名",
              upstream_listed: true,
            },
            {
              id: "ferry-expired",
              targetId: "ferry",
              upstreamId: "ferry-expired",
              display_name: "过期模型",
            },
            {
              id: "ferry-new",
              targetId: "ferry",
              upstreamId: "ferry-new",
              display_name: "Ferry New",
              context_window: 128_000,
              upstream_listed: true,
            },
          ],
        },
        error: null,
      };
    }
    return { result: syncStatus, error: null };
  });
  mount(<ModelAggregatorTargetPage serverId="test" targetId="ferry" />);
  await waitFor(() =>
    expect((screen.getByTestId("agg-target-name") as HTMLInputElement).value).toBe("Ferry"),
  );
  expect((screen.getByTestId("agg-model-endpoint-0") as HTMLInputElement).value).toBe("ferry-keep");
  expect((screen.getByTestId("agg-model-endpoint-1") as HTMLInputElement).value).toBe(
    "ferry-expired",
  );

  await page.getByTestId("agg-pull-ferry-models").click();
  await waitFor(() => expect(screen.getByText(/移除 1 个过期模型/u)).toBeTruthy());
  expect(screen.queryByDisplayValue("ferry-expired")).toBeNull();
  expect((screen.getByTestId("agg-model-endpoint-0") as HTMLInputElement).value).toBe("ferry-keep");
  expect(screen.getByDisplayValue("手动展示名")).toBeTruthy();
  expect(screen.getByDisplayValue("120000")).toBeTruthy();
  expect((screen.getByTestId("agg-model-priority-0") as HTMLInputElement).value).toBe("150");
  expect((screen.getByTestId("agg-model-endpoint-1") as HTMLInputElement).value).toBe("ferry-new");
  expect(screen.getByDisplayValue("Ferry New")).toBeTruthy();
  expect(screen.getByDisplayValue("128000")).toBeTruthy();
  expect(screen.queryByTestId("agg-model-2")).toBeNull();

  await page.getByTestId("agg-target-save").click();
  await waitFor(() =>
    expect(fixture.request.mock.calls.some((call) => call[0]?.type === "save")).toBe(true),
  );
  const saveCall = fixture.request.mock.calls.find((call) => call[0]?.type === "save");
  const savedFerry = saveCall?.[0].config.targets.find(
    (target: { id: string }) => target.id === "ferry",
  );
  expect(savedFerry.models).toEqual([
    {
      endpoint: "ferry-keep",
      modelName: "manual-model",
      displayName: "手动展示名",
      contextWindow: 200_000,
      tokensPerMinute: 120_000,
      maxConcurrency: 4,
      reasoningEfforts: ["low", "high"],
      priority: 150,
    },
    {
      endpoint: "ferry-new",
      modelName: "Ferry New",
      contextWindow: 128_000,
    },
  ]);
});

it("paginates target model config rows ten per page and searches by model fields", async () => {
  const ferryModels = Array.from({ length: 12 }, (_, index) => ({
    endpoint: `ferry-model-${index}`,
    modelName: `Ferry 模型 ${index}`,
    displayName: "",
  }));
  const ferryWithModels = { ...ferryTarget, models: ferryModels };
  const pagedStatus: ModelAggregatorStatus = {
    ...statusFixture,
    config: {
      ...statusFixture.config!,
      targets: [arkTarget, ferryWithModels],
    },
    targets: [
      { ...arkTarget, secretConfigured: true },
      { ...ferryWithModels, secretConfigured: false },
    ],
  };
  fixture.request.mockImplementation(async () => ({ result: pagedStatus, error: null }));
  mount(<ModelAggregatorTargetPage serverId="test" targetId="ferry" />);
  await waitFor(() =>
    expect((screen.getByTestId("agg-target-name") as HTMLInputElement).value).toBe("Ferry"),
  );
  expect(screen.getByText("共 12 个模型（每页 10 条）。")).toBeTruthy();
  expect((screen.getByTestId("agg-model-endpoint-0") as HTMLInputElement).value).toBe(
    "ferry-model-0",
  );
  expect(screen.getByTestId("agg-model-9")).toBeTruthy();
  expect(screen.queryByTestId("agg-model-10")).toBeNull();
  expect(screen.getByTestId("agg-model-pager-status").textContent).toBe("第 1 / 2 页");

  await page.getByTestId("agg-model-pager-next").click();
  await waitFor(() => expect(screen.getByTestId("agg-model-10")).toBeTruthy());
  expect(screen.queryByTestId("agg-model-0")).toBeNull();
  expect(screen.getByText("模型 12")).toBeTruthy();
  expect((screen.getByTestId("agg-model-endpoint-11") as HTMLInputElement).value).toBe(
    "ferry-model-11",
  );
  expect(screen.getByTestId("agg-model-pager-status").textContent).toBe("第 2 / 2 页");

  await page.getByTestId("agg-model-display-name-11").fill("分页编辑展示名");
  await page.getByTestId("agg-model-search").fill("ferry-model-11");
  await waitFor(() => expect(screen.getByTestId("agg-model-11")).toBeTruthy());
  expect(screen.queryByTestId("agg-model-10")).toBeNull();
  expect(screen.getByText("共 12 个模型，匹配 1 个（每页 10 条）。")).toBeTruthy();
  expect(screen.queryByTestId("agg-model-pager-status")).toBeNull();

  await page.getByTestId("agg-model-search").fill("不存在");
  await waitFor(() => expect(screen.getByText("没有匹配的模型。")).toBeTruthy());

  await page.getByTestId("agg-target-save").click();
  await waitFor(() =>
    expect(fixture.request.mock.calls.some((call) => call[0]?.type === "save")).toBe(true),
  );
  const saveCall = fixture.request.mock.calls.find((call) => call[0]?.type === "save");
  const savedFerry = saveCall?.[0].config.targets.find(
    (target: { id: string }) => target.id === "ferry",
  );
  expect(savedFerry.models[11]).toMatchObject({
    endpoint: "ferry-model-11",
    modelName: "Ferry 模型 11",
    displayName: "分页编辑展示名",
  });
});

it("edits and saves per-model dynamic concurrency tiers from the target page", async () => {
  const ferryWithModel = {
    ...ferryTarget,
    models: [{ endpoint: "ferry-dyn", maxConcurrency: 3 }],
  };
  const dynamicStatus: ModelAggregatorStatus = {
    ...statusFixture,
    config: {
      ...statusFixture.config!,
      targets: [arkTarget, ferryWithModel],
      quota: {
        enabled: true,
        concurrencyEnabled: true,
        maxWaitMs: 60_000,
        safetyRatio: 0.85,
        outputReserveTokens: 4096,
        groups: [],
      },
    },
    targets: [
      { ...arkTarget, secretConfigured: true },
      { ...ferryWithModel, secretConfigured: false },
    ],
  };
  fixture.request.mockImplementation(async () => ({ result: dynamicStatus, error: null }));
  mount(<ModelAggregatorTargetPage serverId="test" targetId="ferry" />);
  await waitFor(() =>
    expect((screen.getByTestId("agg-target-name") as HTMLInputElement).value).toBe("Ferry"),
  );
  expect(screen.queryByTestId("agg-model-0-dynamic-interval")).toBeNull();
  await page.getByTestId("agg-model-0-dynamic-toggle").click();
  await waitFor(() =>
    expect((screen.getByTestId("agg-model-0-dynamic-interval") as HTMLInputElement).value).toBe(
      "60",
    ),
  );
  expect((screen.getByTestId("agg-model-0-dynamic-window") as HTMLInputElement).value).toBe("60");
  expect((screen.getByTestId("agg-model-0-dynamic-percentile") as HTMLInputElement).value).toBe(
    "90",
  );
  expect((screen.getByTestId("agg-model-0-dynamic-tier-rate-0") as HTMLInputElement).value).toBe(
    "10",
  );
  await page.getByTestId("agg-model-0-dynamic-tier-concurrency-0").fill("4");
  await page.getByTestId("agg-model-0-dynamic-add-tier").click();
  await waitFor(() => expect(screen.getByTestId("agg-model-0-dynamic-tier-rate-4")).toBeTruthy());
  await page.getByTestId("agg-model-0-dynamic-tier-rate-4").fill("100");
  await page.getByTestId("agg-model-0-dynamic-tier-concurrency-4").fill("1");
  await page.getByTestId("agg-model-0-dynamic-remove-tier-3").click();
  await page.getByTestId("agg-target-save").click();
  await waitFor(() =>
    expect(fixture.request.mock.calls.some((call) => call[0]?.type === "save")).toBe(true),
  );
  const saveCall = fixture.request.mock.calls.find((call) => call[0]?.type === "save");
  const savedFerry = saveCall?.[0].config.targets.find(
    (target: { id: string }) => target.id === "ferry",
  );
  expect(savedFerry.models[0]).toMatchObject({
    endpoint: "ferry-dyn",
    maxConcurrency: 3,
    dynamicConcurrency: {
      enabled: true,
      updateIntervalMs: 3_600_000,
      windowMs: 3_600_000,
      percentile: 90,
      tiers: [
        { usageRatePercent: 10, concurrency: 4 },
        { usageRatePercent: 20, concurrency: 3 },
        { usageRatePercent: 30, concurrency: 2 },
        { usageRatePercent: 100, concurrency: 1 },
      ],
    },
  });
  expect(saveCall?.[0].config.quota).not.toHaveProperty("dynamicConcurrency");
});

it("does not render global dynamic concurrency tiers in the quota card", async () => {
  mountPanel();
  await waitFor(() =>
    expect((screen.getByTestId("aggregator-port") as HTMLInputElement).value).toBe("8791"),
  );
  expect(screen.getByTestId("aggregator-concurrency-enabled")).toBeTruthy();
  expect(screen.queryByTestId("aggregator-dynamic-toggle")).toBeNull();
  expect(screen.queryByTestId("aggregator-dynamic-interval")).toBeNull();
});

it("shows port validation and stays usable at a narrow viewport", async () => {
  await page.viewport(390, 844);
  mountPanel();
  await waitFor(() =>
    expect((screen.getByTestId("aggregator-port") as HTMLInputElement).value).toBe("8791"),
  );

  await page.getByTestId("aggregator-port").fill("1023");
  await waitFor(() => expect(screen.getAllByText(/端口需为 1024–65535/).length).toBeGreaterThan(0));

  await page.getByTestId("aggregator-save").click();
  expect(fixture.request.mock.calls.some((call) => call[0]?.type === "save")).toBe(false);
});
