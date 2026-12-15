import React from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import type { ProcessManagementResult } from "@getpaseo/protocol/process-management";
import { SystemProcessesScreen } from "./system-screen";

const runtime = vi.hoisted(() => ({
  push: vi.fn(),
  manage: vi.fn(),
  unsubscribe: vi.fn(),
  clients: new Map<string, { subscribeRawMessages: ReturnType<typeof vi.fn> }>(),
  unsupported: new Set<string>(),
}));
vi.mock("expo-router", () => ({ router: { push: runtime.push } }));
vi.mock("@getpaseo/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@getpaseo/client")>()),
  manageProcess: runtime.manage,
}));
// Browser mode links the runtime's full export surface before replacing the hooks.
// Keep that boundary mocked; the query hooks, subscription queue and panels stay real.
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: vi.fn(),
  isHostRuntimeConnected: vi.fn(),
  isHostRuntimeDirectoryLoading: vi.fn(),
  buildRoutedProbeClientConfig: vi.fn(),
  HostRuntimeController: vi.fn(),
  HostRuntimeStore: vi.fn(),
  readInitialDaemonConnectionHint: vi.fn(),
  hasConfiguredLocalDaemonOverride: vi.fn(),
  getHostRuntimeConnectionStatusSince: vi.fn(),
  useHostRuntimeConnectionStatus: vi.fn(),
  useHostRuntimeConnectionStatuses: vi.fn(),
  useHostRuntimeLastError: vi.fn(),
  useHostRuntimeHelloRejection: vi.fn(),
  useHostRuntimeAgentDirectoryStatus: vi.fn(),
  useHostRuntimeIsDirectoryLoading: vi.fn(),
  useHostRegistryStatus: vi.fn(),
  useHostRegistryLoaded: vi.fn(),
  useHostConfirmation: vi.fn(),
  useHostMutations: vi.fn(),
  useHostRuntimeSnapshot: () => null,
  useHosts: () => [],
  useHostRuntimeClient: (id: string) => runtime.clients.get(id),
  useHostRuntimeIsConnected: () => true,
}));
vi.mock("@/runtime/host-features", () => ({
  hostSupportsFeature: vi.fn(),
  selectHostFeature: vi.fn(),
  useHostFeature: vi.fn(),
  useHostFeatureMap: vi.fn(),
  useHostFeatureAvailabilityMap: vi.fn(),
  useHostFeatureAvailability: (_id: string, feature: string) => !runtime.unsupported.has(feature),
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: async () => true }));

const data: ProcessManagementResult = {
  capabilities: { autoStart: true, platform: "darwin" },
  processes: [
    {
      id: "svc-ui",
      config: {
        id: "svc-ui",
        name: "测试服务",
        command: "node server.js",
        cwd: "/tmp",
        port: 18791,
        kind: "command",
        autoStart: false,
        autoRestart: true,
        startupTimeoutMs: 15000,
        stopTimeoutMs: 5000,
      },
      status: "running",
      pid: 12345,
      startedAt: "2026-12-15T00:00:00Z",
      checkedAt: "2026-12-15T00:00:05Z",
      portStatus: "listening",
      healthStatus: "healthy",
      restartCount: 1,
      error: null,
    },
  ],
  system: {
    checkedAt: "2026-12-15T00:00:00Z",
    portError: null,
    processes: [
      {
        pid: 12345,
        parentPid: 12,
        uid: 501,
        user: "tester",
        application: "node",
        command: "node server.js",
        startedAt: "2026-12-15T00:00:00Z",
        cpuPercent: 2.3,
        memoryBytes: 10485760,
        state: "S",
        identityToken: "a".repeat(64),
        canKill: true,
        protectedReason: null,
      },
    ],
    ports: [
      { pid: 12345, application: "node", address: "127.0.0.1", port: 18791, protocol: "TCP" },
    ],
  },
};
let cache: QueryClient;
beforeEach(async () => {
  await page.viewport(1100, 1100);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  runtime.manage.mockReset().mockResolvedValue({ ...data, subscriptionId: "subscription-1" });
  runtime.unsubscribe.mockReset();
  runtime.unsupported.clear();
  runtime.clients.clear();
  for (const id of ["host-a", "host-b"])
    runtime.clients.set(id, {
      subscribeRawMessages: vi.fn().mockReturnValue(runtime.unsubscribe),
    });
});
afterEach(() => {
  cleanup();
  cache.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(serverId = "host-a", initialTab?: "managed") {
  return render(
    <QueryClientProvider client={cache}>
      <SystemProcessesScreen serverId={serverId} initialTab={initialTab} />
    </QueryClientProvider>,
  );
}
async function click(id: string) {
  await act(async () => {
    await page.getByTestId(id).click();
  });
}
function selected(id: string) {
  expect(screen.getByTestId(id).getAttribute("aria-selected")).toBe("true");
}

it("combines the three tabs and keeps one system query across process and port views", async () => {
  mount();
  await waitFor(() => expect(screen.getByTestId("system-row-12345")).toBeTruthy());
  selected("process-tab-processes");
  expect(screen.queryByTestId("system-view-processes")).toBeNull();
  expect(screen.queryByTestId("system-view-ports")).toBeNull();
  expect(screen.getByTestId("process-tab-managed")).toBeTruthy();
  expect(runtime.manage).toHaveBeenCalledTimes(1);
  await click("process-tab-ports");
  selected("process-tab-ports");
  expect(screen.getByText("TCP · 127.0.0.1:18791")).toBeTruthy();
  expect(runtime.manage).toHaveBeenCalledTimes(1);
  await click("system-stop-12345-0");
  expect(runtime.manage).toHaveBeenCalledWith(runtime.clients.get("host-a"), {
    type: "system-kill",
    pid: 12345,
    identityToken: "a".repeat(64),
    signal: "SIGTERM",
  });
});

it("runs managed controls and releases the subscription and polling when leaving its tab", async () => {
  const timers = vi.spyOn(globalThis, "setInterval");
  const clearTimer = vi.spyOn(globalThis, "clearInterval");
  mount();
  await waitFor(() => expect(screen.getByTestId("system-row-12345")).toBeTruthy());
  expect(runtime.clients.get("host-a")!.subscribeRawMessages).not.toHaveBeenCalled();
  await click("process-tab-managed");
  await waitFor(() => expect(screen.getByTestId("process-stop-svc-ui")).toBeTruthy());
  selected("process-tab-managed");
  expect(screen.queryByTestId("system-search")).toBeNull();
  expect(
    cache
      .getQueryCache()
      .find({ queryKey: ["system-processes", "host-a"] })!
      .getObserversCount(),
  ).toBe(0);
  await click("process-stop-svc-ui");
  expect(runtime.manage).toHaveBeenCalledWith(runtime.clients.get("host-a"), {
    type: "stop",
    id: "svc-ui",
  });
  await click("process-logs-svc-ui");
  await waitFor(() => expect(screen.getByTestId("process-log-output")).toBeTruthy());
  const logTimerIndex = timers.mock.calls.findIndex(([, delay]) => delay === 2000);
  expect(logTimerIndex).toBeGreaterThanOrEqual(0);
  const logTimer = timers.mock.results[logTimerIndex]!.value;
  await click("process-tab-ports");
  await waitFor(() =>
    expect(runtime.manage).toHaveBeenCalledWith(runtime.clients.get("host-a"), {
      type: "list",
      subscribe: false,
    }),
  );
  expect(runtime.unsubscribe).toHaveBeenCalledTimes(1);
  expect(clearTimer).toHaveBeenCalledWith(logTimer);
  expect(screen.queryByTestId("process-log-output")).toBeNull();
  expect(
    cache
      .getQueryCache()
      .find({ queryKey: ["process-management", "host-a"] })!
      .getObserversCount(),
  ).toBe(0);
  expect(screen.getByText("TCP · 127.0.0.1:18791")).toBeTruthy();
});

it.each(["systemProcesses", "processManagement"])(
  "keeps the other feature accessible when %s is unsupported",
  async (unsupported) => {
    runtime.unsupported.add(unsupported);
    mount();
    if (unsupported === "processManagement") {
      await waitFor(() => expect(screen.getByTestId("system-row-12345")).toBeTruthy());
      await click("process-tab-managed");
      expect(screen.getByText(/当前主机不支持进程管理/)).toBeTruthy();
      expect(runtime.manage.mock.calls.every(([, action]) => action.type === "system-list")).toBe(
        true,
      );
    } else {
      expect(screen.getByText(/当前主机不支持/)).toBeTruthy();
      expect(runtime.manage).not.toHaveBeenCalled();
      await click("process-tab-managed");
      await waitFor(() => expect(screen.getByTestId("process-stop-svc-ui")).toBeTruthy());
      expect(runtime.manage.mock.calls.every(([, action]) => action.type === "list")).toBe(true);
    }
  },
);

it("opens the legacy entry on managed and resets the tab and form when switching hosts", async () => {
  const view = mount("host-a", "managed");
  await waitFor(() => expect(screen.getByTestId("process-add")).toBeTruthy());
  selected("process-tab-managed");
  expect(runtime.manage.mock.calls.every(([, action]) => action.type === "list")).toBe(true);
  await click("process-add");
  expect(runtime.push).toHaveBeenLastCalledWith("/settings/hosts/host-a/process-editor/new");
  expect(screen.queryByTestId("process-form")).toBeNull();
  view.rerender(
    <QueryClientProvider client={cache}>
      <SystemProcessesScreen serverId="host-b" />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.getByTestId("system-row-12345")).toBeTruthy());
  selected("process-tab-processes");
  expect(screen.queryByTestId("process-save")).toBeNull();
  await waitFor(() =>
    expect(runtime.manage).toHaveBeenCalledWith(runtime.clients.get("host-a"), {
      type: "list",
      subscribe: false,
    }),
  );
  expect(runtime.manage).toHaveBeenCalledWith(runtime.clients.get("host-b"), {
    type: "system-list",
  });
});

it.each([390, 1100])("fits all three tabs and their contents at %d pixels", async (width) => {
  await page.viewport(width, 1100);
  mount();
  await waitFor(() => expect(screen.getByTestId("system-row-12345")).toBeTruthy());
  for (const id of ["process-tab-processes", "process-tab-ports", "process-tab-managed"]) {
    const rect = screen.getByTestId(id).getBoundingClientRect();
    expect(rect.width).toBeGreaterThan(0);
    expect(rect.right).toBeLessThanOrEqual(width);
  }
  await page.screenshot({
    path: `/Users/bytedance/.cache/paseo-process-tabs-20261215/system-tabs-${width}.png`,
    fullPage: true,
  });
  await click("process-tab-managed");
  await waitFor(() => expect(screen.getByTestId("process-add")).toBeTruthy());
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
  await page.screenshot({
    path: `/Users/bytedance/.cache/paseo-process-tabs-20261215/merged-tabs-${width}.png`,
    fullPage: true,
  });
});
