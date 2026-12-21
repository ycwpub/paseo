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
    host: { hostname: "dev-host", platform: "darwin", arch: "arm64" },
    cpu: {
      usagePercent: 23.5,
      coreCount: 2,
      cores: [
        { index: 0, usagePercent: 10 },
        { index: 1, usagePercent: 37 },
      ],
      loadAverage: [1.25, 0.75, 0.5],
      memoryTotalBytes: 16 * 1073741824,
      memoryAvailableBytes: 4 * 1073741824,
      uptimeSeconds: 90061,
    },
    disk: {
      volumes: [
        {
          filesystem: "/dev/disk3s1",
          mountPoint: "/System/Volumes/Data",
          totalBytes: 1000 * 1073741824,
          usedBytes: 790 * 1073741824,
          availableBytes: 210 * 1073741824,
          usagePercent: 79,
        },
      ],
    },
    diskError: null,
  },
};
const diskScan: ProcessManagementResult["diskScan"] = {
  scannedAt: "2026-12-15T00:00:10Z",
  scanError: null,
  suggestions: [
    {
      id: "paseo-cache",
      category: "paseo-cache",
      path: "/tmp/paseo/cache",
      sizeBytes: 1073741824,
      risk: "safe",
    },
    {
      id: "paseo-recovery",
      category: "paseo-recovery",
      path: "/tmp/paseo/recovery",
      sizeBytes: null,
      risk: "caution",
    },
    {
      id: "paseo-log:20261220-1324-01-daemon.log",
      category: "paseo-log",
      path: "/Users/bytedance/.paseo/20261220-1324-01-daemon.log",
      sizeBytes: 10485760,
      risk: "safe",
    },
  ],
};
let cache: QueryClient;
beforeEach(async () => {
  await page.viewport(1100, 1100);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  runtime.manage.mockReset().mockImplementation((_client, action) => {
    if (action.type === "system-disk-scan")
      return Promise.resolve({
        ...data,
        system: undefined,
        processes: [],
        diskScan,
      });
    return Promise.resolve({ ...data, subscriptionId: "subscription-1" });
  });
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

it("combines the five tabs and keeps one system query across process, port, CPU and disk views", async () => {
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

it("shows host CPU metrics and disk usage with readonly cleanup suggestions", async () => {
  mount();
  await waitFor(() => expect(screen.getByTestId("system-row-12345")).toBeTruthy());
  await click("process-tab-cpu");
  selected("process-tab-cpu");
  expect(screen.getByTestId("system-cpu-summary")).toBeTruthy();
  expect(screen.getByText(/CPU 总使用率 23\.5%/)).toBeTruthy();
  expect(screen.getByText(/主机 dev-host · darwin\/arm64/)).toBeTruthy();
  expect(screen.getByTestId("system-cpu-core-1")).toBeTruthy();
  expect(screen.getByTestId("system-cpu-process-12345")).toBeTruthy();
  await click("process-tab-disk");
  selected("process-tab-disk");
  await waitFor(() => expect(screen.getByTestId("system-disk-volume-0")).toBeTruthy());
  expect(screen.getByText("/System/Volumes/Data")).toBeTruthy();
  expect(screen.getByText(/已用 790 GiB \/ 1000 GiB · 可用 210 GiB · 79%/)).toBeTruthy();
  await waitFor(() => expect(screen.getByTestId("system-disk-suggestion-0")).toBeTruthy());
  expect(screen.getByText("预计可释放 1.0 GiB")).toBeTruthy();
  expect(screen.getByText("大小暂无法统计")).toBeTruthy();
  expect(screen.getAllByText("可安全删除")).toHaveLength(2);
  expect(screen.getByText("谨慎清理")).toBeTruthy();
  expect(screen.getByText("/tmp/paseo/cache")).toBeTruthy();
  expect(runtime.manage).toHaveBeenCalledWith(runtime.clients.get("host-a"), {
    type: "system-disk-scan",
  });
  runtime.manage.mockClear();
  await click("system-disk-rescan");
  await waitFor(() =>
    expect(runtime.manage).toHaveBeenCalledWith(runtime.clients.get("host-a"), {
      type: "system-disk-scan",
      refresh: true,
    }),
  );
});

it("tells the user to upgrade the daemon when host resources are unsupported", async () => {
  runtime.unsupported.add("systemResources");
  mount();
  await waitFor(() => expect(screen.getByTestId("system-row-12345")).toBeTruthy());
  await click("process-tab-cpu");
  expect(screen.getByText(/当前主机不支持主机资源检查/)).toBeTruthy();
  await click("process-tab-disk");
  expect(screen.getByText(/当前主机不支持主机资源检查/)).toBeTruthy();
  expect(runtime.manage.mock.calls.every(([, action]) => action.type === "system-list")).toBe(true);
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

it.each([390, 1100])("fits all five tabs and their contents at %d pixels", async (width) => {
  await page.viewport(width, 1100);
  mount();
  await waitFor(() => expect(screen.getByTestId("system-row-12345")).toBeTruthy());
  for (const id of [
    "process-tab-processes",
    "process-tab-ports",
    "process-tab-cpu",
    "process-tab-disk",
    "process-tab-managed",
  ]) {
    const rect = screen.getByTestId(id).getBoundingClientRect();
    expect(rect.width).toBeGreaterThan(0);
    expect(rect.right).toBeLessThanOrEqual(width);
  }
  await page.screenshot({
    path: `/Users/bytedance/.cache/paseo-process-tabs-20261215/system-tabs-${width}.png`,
    fullPage: true,
  });
  await click("process-tab-cpu");
  expect(screen.getByTestId("system-cpu-summary")).toBeTruthy();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
  await page.screenshot({
    path: `/Users/bytedance/.cache/paseo-process-tabs-20261215/cpu-tab-${width}.png`,
    fullPage: true,
  });
  await click("process-tab-disk");
  await waitFor(() => expect(screen.getByTestId("system-disk-suggestion-0")).toBeTruthy());
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
  await page.screenshot({
    path: `/Users/bytedance/.cache/paseo-process-tabs-20261215/disk-tab-${width}.png`,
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
