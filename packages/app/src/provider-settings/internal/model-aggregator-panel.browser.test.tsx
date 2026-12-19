import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import type { ModelAggregatorStatus } from "@getpaseo/protocol/model-aggregator";
import { ModelAggregatorConfigPanel as ModelAggregatorPanel } from "./model-aggregator-panel";
import { ModelAggregatorPanel as ModelAggregatorOverview } from "./model-aggregator-overview";

const fixture = vi.hoisted(() => ({
  request: vi.fn(),
  supported: true,
}));

const client = { requestModelAggregator: fixture.request };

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
  getHostRuntimeConnectionStatusSince: () => null,
  useHosts: () => [],
}));

vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: {} }),
}));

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
    targets: [
      {
        id: "ark",
        name: "方舟",
        baseUrl: "https://ark.example/api/v3",
        auth: { type: "bearer", secretRef: "target-ark-key" },
      },
      { id: "ferry", name: "Ferry", baseUrl: "http://127.0.0.1:8790/v1", auth: { type: "none" } },
    ],
    routes: [
      {
        id: "route-ark",
        name: "方舟端点",
        enabled: true,
        match: "prefix",
        pattern: "ep-",
        priority: 90,
        targetId: "ark",
        modelOverride: "ep-real-model",
      },
    ],
  },
  targets: [
    {
      id: "ark",
      name: "方舟",
      baseUrl: "https://ark.example/api/v3",
      auth: { type: "bearer", secretRef: "target-ark-key" },
      secretConfigured: true,
    },
    {
      id: "ferry",
      name: "Ferry",
      baseUrl: "http://127.0.0.1:8790/v1",
      auth: { type: "none" },
      secretConfigured: false,
    },
  ],
  checks: [
    { id: "node", label: "Node 运行时", status: "pass", message: "/usr/local/bin/node" },
    { id: "config", label: "路由配置", status: "pass", message: "2 个目标 / 1 条规则" },
    { id: "service", label: "系统服务", status: "pass", message: "运行中" },
  ],
  codex: {
    configPath: "/tmp/codex-config.toml",
    providerPresent: true,
    isDefault: false,
    profilePresent: false,
  },
};

function mountPanel() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <SafeAreaProvider>
        <ModelAggregatorPanel serverId="test" />
      </SafeAreaProvider>
    </QueryClientProvider>,
  );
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
            model: "ep-test-model",
            matched: true,
            routeName: "方舟端点",
            targetName: "方舟",
            finalUrl: "https://ark.example/api/v3/responses",
            upstreamModel: "ep-real-model",
          },
        },
        error: null,
      };
    }
    return { result: statusFixture, error: null };
  });
});

afterEach(cleanup);

it("loads the saved config, tests a route, and saves through the host", async () => {
  mountPanel();

  await waitFor(() =>
    expect((screen.getByTestId("aggregator-port") as HTMLInputElement).value).toBe("8791"),
  );
  expect(screen.getByDisplayValue("方舟")).toBeTruthy();
  expect((screen.getByTestId("agg-route-pattern-0") as HTMLInputElement).value).toBe("ep-");

  await page.getByTestId("aggregator-test-model").fill("ep-test-model");
  await page.getByRole("button", { name: "测试匹配", exact: true }).click();

  await waitFor(() =>
    expect(fixture.request).toHaveBeenCalledWith({ type: "testRoute", model: "ep-test-model" }),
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
});

it("keeps the pulled model list when status polling refreshes without models", async () => {
  fixture.request.mockImplementation(async (action: { type: string }) => {
    if (action.type === "listModels") {
      return {
        result: {
          ...statusFixture,
          models: [{ id: "agg-ep-one", targetId: "ark", upstreamId: "ep-real-model" }],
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
  await waitFor(() => expect(screen.getByText(/agg-ep-one/)).toBeTruthy());
  expect(screen.getByText("聚合模型列表（1）")).toBeTruthy();

  await new Promise((resolve) => setTimeout(resolve, 2200));
  expect(screen.getByText(/agg-ep-one/)).toBeTruthy();
  expect(screen.queryByText("尚未拉取模型列表。")).toBeNull();
});

it("configures model quotas and a shared coordinator", async () => {
  mountPanel();
  await waitFor(() =>
    expect((screen.getByTestId("aggregator-port") as HTMLInputElement).value).toBe("8791"),
  );

  await page.getByTestId("agg-target-quotas-0").fill("ep-test-model=120000");
  await page.getByTestId("agg-route-quota-tpm-0").fill("50000");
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
  expect(saveCall?.[0].config.targets[0].modelQuotas).toMatchObject({ "ep-test-model": 120000 });
  expect(saveCall?.[0].config.routes[0].quotaTpm).toBe(50000);
  expect(saveCall?.[0].secrets).toEqual({ "quota-coordinator": "shared-secret" });
});

it("renders nothing and sends no status request on hosts without the capability", async () => {
  fixture.supported = false;
  mountPanel();
  await waitFor(() => expect(screen.queryByTestId("model-aggregator-panel")).toBeNull());
  expect(fixture.request).not.toHaveBeenCalled();
});

it("overview lists aggregated sources and exposes configuration entry", async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SafeAreaProvider>
        <ModelAggregatorOverview serverId="test" />
      </SafeAreaProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.getByTestId("model-aggregator-panel")).toBeTruthy());
  await waitFor(() => expect(screen.getByText("方舟")).toBeTruthy());
  expect(screen.getByText("Ferry")).toBeTruthy();
  expect(screen.getByRole("button", { name: "配置" })).toBeTruthy();
  expect(screen.queryByTestId("aggregator-port")).toBeNull();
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

  await page.screenshot({
    path: "/Users/bytedance/.cache/paseo-aggregator-20261218/panel-narrow.png",
    fullPage: true,
  });
  await page
    .getByTestId("agg-route-0")
    .screenshot({ path: "/Users/bytedance/.cache/paseo-aggregator-20261218/route-narrow.png" });
});
