import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import type { ModelAggregatorStatus } from "@getpaseo/protocol/model-aggregator";
import { ModelAggregatorConfigPanel as ModelAggregatorPanel } from "./model-aggregator-panel";
import { ModelAggregatorTargetPage } from "./model-aggregator-target-page";
import { ModelAggregatorPanel as ModelAggregatorOverview } from "./model-aggregator-overview";

const fixture = vi.hoisted(() => ({
  request: vi.fn(),
  supported: true,
  push: vi.fn(),
  replace: vi.fn(),
  dismissTo: vi.fn(),
}));

const client = { requestModelAggregator: fixture.request };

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
  useDaemonConfig: () => ({ config: {}, patchConfig: vi.fn() }),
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

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await page.viewport(1100, 1500);
  vi.clearAllMocks();
  fixture.supported = true;
  fixture.request.mockImplementation(async (action: { type: string }) => {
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

  await page.getByRole("button", { name: "保存配置", exact: true }).click();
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

it("toggles a target source from the list and saves it as disabled", async () => {
  mountPanel();
  await waitFor(() =>
    expect((screen.getByTestId("aggregator-port") as HTMLInputElement).value).toBe("8791"),
  );
  await page.getByTestId("agg-target-enabled-0").click();
  await page.getByRole("button", { name: "保存配置", exact: true }).click();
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
  fixture.request.mockImplementation(async (action: { type: string }) => {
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

it("configures a shared quota coordinator and saves secrets", async () => {
  mountPanel();
  await waitFor(() =>
    expect((screen.getByTestId("aggregator-port") as HTMLInputElement).value).toBe("8791"),
  );

  await page.getByRole("button", { name: "开放共享端", exact: true }).click();
  await page.getByTestId("aggregator-quota-serve-port").fill("8792");
  await page.getByTestId("aggregator-quota-coordinator-secret").fill("shared-secret");

  await page.getByRole("button", { name: "保存配置", exact: true }).click();
  await waitFor(() =>
    expect(fixture.request.mock.calls.some((call) => call[0]?.type === "save")).toBe(true),
  );
  const saveCall = fixture.request.mock.calls.find((call) => call[0]?.type === "save");
  expect(saveCall?.[0].config.quota).toMatchObject({
    groups: [],
    coordinatorServeHost: "127.0.0.1",
    coordinatorServePort: 8792,
    coordinatorSecretRef: "quota-coordinator",
  });
  expect(saveCall?.[0].secrets).toEqual({ "quota-coordinator": "shared-secret" });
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
  expect(screen.getByDisplayValue("DeepSeek V4.1 Flash")).toBeTruthy();

  await page.getByTestId("agg-target-match-pattern").fill("ark-");
  await page.getByTestId("agg-add-model").click();
  await page.getByTestId("agg-model-endpoint-1").fill("ep-second");
  await screen.findByDisplayValue("ep-second");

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
  });
  expect(savedArk.models[1]).toEqual({ endpoint: "ep-second" });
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

  await page.getByTestId("agg-target-save").click();
  await waitFor(() =>
    expect(fixture.request.mock.calls.some((call) => call[0]?.type === "save")).toBe(true),
  );
  const saveCall = fixture.request.mock.calls.find((call) => call[0]?.type === "save");
  const savedFerry = saveCall?.[0].config.targets.find(
    (target: { id: string }) => target.id === "ferry",
  );
  expect(savedFerry.models).toEqual([
    { endpoint: "ferry-alpha", displayName: "Ferry Alpha", contextWindow: 64_000 },
  ]);
});

it("shows port validation and stays usable at a narrow viewport", async () => {
  await page.viewport(390, 844);
  mountPanel();
  await waitFor(() =>
    expect((screen.getByTestId("aggregator-port") as HTMLInputElement).value).toBe("8791"),
  );

  await page.getByTestId("aggregator-port").fill("1023");
  await waitFor(() => expect(screen.getAllByText(/端口需为 1024–65535/).length).toBeGreaterThan(0));

  await page.getByRole("button", { name: "保存配置", exact: true }).click();
  expect(fixture.request.mock.calls.some((call) => call[0]?.type === "save")).toBe(false);
});
