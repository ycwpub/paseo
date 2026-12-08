// @vitest-environment jsdom
import React, { useSyncExternalStore } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client";
import type { BudgetAlert } from "@getpaseo/protocol/usage/usage-messages";
import { SessionProvider } from "@/contexts/session-context";
import { sendOsNotification } from "@/utils/os-notifications";
import { UsageScreen } from "./usage-screen";
import { budgetAlert, budgetView, usageReport } from "./usage-fixtures";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InvocationLedger } from "../../../server/src/server/usage/invocation-ledger";
import { UsageSession } from "../../../server/src/server/usage/usage-session";
import { UsageRpcClient } from "../../../client/src/usage-rpc-client";
import {
  UsageInboundSchema,
  type UsageOutboundMessage,
} from "@getpaseo/protocol/usage/usage-messages";

(globalThis as typeof globalThis & { React: typeof React }).React = React;
const runtime = vi.hoisted(() => ({
  hosts: new Map<string, ReturnType<typeof host>>(),
  listeners: new Set<() => void>(),
  eventSubscriptions: new Set<object>(),
}));
function subscribe(listener: () => void) {
  runtime.listeners.add(listener);
  return () => runtime.listeners.delete(listener);
}
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeSnapshot: (id: string) =>
    useSyncExternalStore(subscribe, () => runtime.hosts.get(id)?.snapshot ?? null),
  useHostRuntimeIsConnected: (id: string) =>
    useSyncExternalStore(
      subscribe,
      () => runtime.hosts.get(id)?.snapshot.connectionStatus === "online",
    ),
  getHostRuntimeStore: () => ({
    getSnapshot: (id: string) => runtime.hosts.get(id)?.snapshot ?? null,
    createViewedTimelineOwner: () => ({
      setActive: vi.fn(),
      setConnected: vi.fn(),
      dispose: vi.fn(),
    }),
  }),
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (id: string) =>
    useSyncExternalStore(subscribe, () => runtime.hosts.get(id)?.supported ?? false),
}));
vi.mock("@/utils/os-notifications", () => ({ sendOsNotification: vi.fn(async () => true) }));
vi.mock("@/push-notifications", () => ({ startPushNotifications: () => () => {} }));
vi.mock("@/contexts/voice-context", () => ({
  useVoiceRuntimeOptional: () => null,
  useVoiceAudioEngineOptional: () => null,
}));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ error: vi.fn() }),
}));
vi.mock("@/components/adaptive-modal-sheet", async () => {
  const { TextInput } = await import("react-native");
  return { AdaptiveTextInput: TextInput };
});

function eventSubscription() {
  const token = {};
  runtime.eventSubscriptions.add(token);
  return () => runtime.eventSubscriptions.delete(token);
}
function host(id: string) {
  const state = { status: "connected" };
  const client = {
    supportsUsageLiveAlerts: vi.fn(() => true),
    getConnectionState: vi.fn(() => state),
    getLastServerInfoMessage: vi.fn(() => null),
    on: vi.fn(eventSubscription),
    onAgentAttentionRequired: vi.fn(eventSubscription),
    subscribeConnectionStatus: vi.fn(eventSubscription),
    queryUsage: vi.fn(async () => ({ report: usageReport(id) })),
    getUsageBudget: vi.fn(async () => ({ budget: budgetView() })),
    listUsageBudgetAlerts: vi.fn(async (): Promise<{ alerts: BudgetAlert[] }> => ({ alerts: [] })),
    listUsageLiveBudgetAlerts: vi.fn(
      async (): Promise<{ alerts: BudgetAlert[]; live: true }> => ({
        live: true as const,
        alerts: [],
      }),
    ),
    claimUsageLiveBudgetAlert: vi.fn(
      async (alertId: string): Promise<{ alert: BudgetAlert | null }> => ({
        alert: budgetAlert(alertId),
      }),
    ),
    completeUsageBudgetAlert: vi.fn(async (_id: string, _outcome: "presented" | "unknown") => ({
      completed: true,
    })),
  };
  const value = {
    supported: true,
    client,
    snapshot: {
      client,
      connectionStatus: "online",
      clientGeneration: 1,
      connectionEpoch: 1,
      activeConnectionId: id,
    },
  };
  runtime.hosts.set(id, value);
  return value;
}
function mount(serverId = "a", usage = false) {
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const element = (id: string, showUsage: boolean) => (
    <QueryClientProvider client={cache}>
      <SessionProvider
        serverId={id}
        client={runtime.hosts.get(id)!.client as unknown as DaemonClient}
      >
        <div>Connected host</div>
      </SessionProvider>
      {showUsage ? <UsageScreen serverId={id} /> : null}
    </QueryClientProvider>
  );
  const view = render(element(serverId, usage));
  return {
    ...view,
    navigate: (id: string, showUsage = false) => view.rerender(element(id, showUsage)),
  };
}
async function tick(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
async function publish() {
  await act(async () => {
    for (const listener of runtime.listeners) listener();
  });
}
beforeEach(() => {
  vi.useFakeTimers();
  host("a");
});
afterEach(() => {
  cleanup();
  runtime.hosts.clear();
  runtime.listeners.clear();
  runtime.eventSubscriptions.clear();
  vi.useRealTimers();
  vi.clearAllMocks();
});

test("the actual mounted connected host delivers a new intent while usage is absent", async () => {
  const a = runtime.hosts.get("a")!;
  const view = mount();
  await tick();
  expect(a.client.queryUsage).not.toHaveBeenCalled();
  expect(a.client.getUsageBudget).not.toHaveBeenCalled();
  await tick(1);
  const alert = budgetAlert("off-page");
  a.client.listUsageLiveBudgetAlerts.mockResolvedValue({ live: true as const, alerts: [alert] });
  await tick(15_000);
  expect(a.client.claimUsageLiveBudgetAlert).toHaveBeenCalledExactlyOnceWith(alert.id);
  expect(sendOsNotification).toHaveBeenCalledOnce();
  expect(a.client.completeUsageBudgetAlert).toHaveBeenCalledExactlyOnceWith(alert.id, "presented");
  view.unmount();
  await tick(30_000);
  expect(vi.getTimerCount()).toBe(0);
  expect(runtime.listeners.size).toBe(0);
  expect(runtime.eventSubscriptions.size).toBe(0);
});

test("navigating usage in and out retains the host's original source interval", async () => {
  const a = runtime.hosts.get("a")!;
  const view = mount("a", true);
  await tick(1);
  await tick(7_000);
  view.navigate("a");
  const readsBeforeAway = a.client.listUsageLiveBudgetAlerts.mock.calls.length;
  const alert = budgetAlert("during-navigation");
  a.client.listUsageLiveBudgetAlerts.mockResolvedValue({ live: true as const, alerts: [alert] });
  await tick(7_999);
  expect(a.client.listUsageLiveBudgetAlerts).toHaveBeenCalledTimes(readsBeforeAway + 1);
  expect(a.client.claimUsageLiveBudgetAlert).toHaveBeenCalledExactlyOnceWith(alert.id);
  expect(sendOsNotification).toHaveBeenCalledOnce();
  view.navigate("a", true);
  await tick();
  const readsAfterReturn = a.client.listUsageLiveBudgetAlerts.mock.calls.length;
  await tick(14_999);
  expect(a.client.listUsageLiveBudgetAlerts).toHaveBeenCalledTimes(readsAfterReturn);
  await tick(1);
  expect(a.client.listUsageLiveBudgetAlerts).toHaveBeenCalledTimes(readsAfterReturn + 1);
  expect(sendOsNotification).toHaveBeenCalledOnce();
  view.unmount();
});

test.each(["unsupported", "offline", "connecting", "no-client"])(
  "the global %s host consumer performs no usage RPC",
  async (condition) => {
    const a = runtime.hosts.get("a")!;
    if (condition === "unsupported") a.supported = false;
    if (condition === "offline") a.snapshot.connectionStatus = "offline";
    if (condition === "connecting")
      a.client.getConnectionState.mockReturnValue({ status: "connecting" });
    if (condition === "no-client") {
      runtime.hosts.delete("a");
      // SessionProvider still has its captured client, but runtime ownership is gone.
      runtime.hosts.set("a", {
        ...a,
        snapshot: { ...a.snapshot, client: null as unknown as typeof a.client },
      });
    }
    const view = mount();
    await tick(30_000);
    expect(a.client.listUsageLiveBudgetAlerts).not.toHaveBeenCalled();
    expect(a.client.queryUsage).not.toHaveBeenCalled();
    expect(a.client.getUsageBudget).not.toHaveBeenCalled();
    expect(a.client.claimUsageLiveBudgetAlert).not.toHaveBeenCalled();
    expect(sendOsNotification).not.toHaveBeenCalled();
    view.unmount();
    expect(runtime.listeners.size).toBe(0);
    expect(runtime.eventSubscriptions.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  },
);

test("duplicate host consumers retain a single claimant after one consumer unmounts", async () => {
  const a = runtime.hosts.get("a")!;
  const view = mount();
  const second = mount();
  await tick(1);
  expect(a.client.listUsageLiveBudgetAlerts).toHaveBeenCalledOnce();
  const alert = budgetAlert("duplicate-host");
  let resolve!: (value: { alert: BudgetAlert | null }) => void;
  a.client.claimUsageLiveBudgetAlert.mockReturnValueOnce(new Promise((done) => (resolve = done)));
  a.client.listUsageLiveBudgetAlerts.mockResolvedValue({ live: true as const, alerts: [alert] });
  await tick(15_000);
  expect(a.client.claimUsageLiveBudgetAlert).toHaveBeenCalledExactlyOnceWith(alert.id);
  view.unmount();
  await act(async () => resolve({ alert }));
  expect(sendOsNotification).toHaveBeenCalledOnce();
  expect(a.client.completeUsageBudgetAlert).toHaveBeenCalledExactlyOnceWith(alert.id, "presented");
  await tick(30_000);
  expect(sendOsNotification).toHaveBeenCalledOnce();
  second.unmount();
  await tick(1);
  expect(vi.getTimerCount()).toBe(0);
  expect(runtime.listeners.size).toBe(0);
  expect(runtime.eventSubscriptions.size).toBe(0);
  a.client.listUsageLiveBudgetAlerts.mockResolvedValue({
    live: true as const,
    alerts: [{ ...alert, status: "unknown" }],
  });
  a.snapshot = { ...a.snapshot, connectionEpoch: a.snapshot.connectionEpoch + 1 };
  a.client.getConnectionState.mockReturnValue({ status: "connected" });
  const reconnected = mount();
  await tick(30_000);
  expect(sendOsNotification).toHaveBeenCalledOnce();
  expect(a.client.claimUsageLiveBudgetAlert).toHaveBeenCalledOnce();
  reconnected.unmount();
});

test.each(["host", "client", "state", "generation", "epoch", "connectionId", "offline"])(
  "a %s retirement fences a deferred claim using the actual captured runtime identity",
  async (change) => {
    const a = runtime.hosts.get("a")!;
    const view = mount();
    await tick(1);
    const alert = budgetAlert("retired-claim");
    let resolve!: (value: { alert: BudgetAlert | null }) => void;
    a.client.claimUsageLiveBudgetAlert.mockReturnValueOnce(new Promise((done) => (resolve = done)));
    a.client.listUsageLiveBudgetAlerts.mockResolvedValue({ live: true as const, alerts: [alert] });
    await tick(15_000);
    expect(a.client.claimUsageLiveBudgetAlert).toHaveBeenCalledOnce();
    await tick(1);
    let next = a;
    if (change === "host") {
      next = host("b");
      view.navigate("b");
    } else if (change === "client") {
      next = host("a");
      next.snapshot.clientGeneration++;
      view.navigate("a");
    } else {
      if (change === "state") a.client.getConnectionState.mockReturnValue({ status: "connected" });
      a.snapshot = {
        ...a.snapshot,
        ...(change === "generation" ? { clientGeneration: a.snapshot.clientGeneration + 1 } : {}),
        ...(change === "epoch" ? { connectionEpoch: a.snapshot.connectionEpoch + 1 } : {}),
        ...(change === "connectionId" ? { activeConnectionId: "replacement" } : {}),
        ...(change === "offline" ? { connectionStatus: "offline" } : {}),
      };
      // A renewed physical binding excludes existing IDs, regardless of the host timestamp.
      a.client.listUsageLiveBudgetAlerts.mockResolvedValue({ live: true, alerts: [] });
      await publish();
    }
    await act(async () => resolve({ alert }));
    await tick(30_000);
    expect(sendOsNotification).not.toHaveBeenCalled();
    expect(a.client.completeUsageBudgetAlert).not.toHaveBeenCalled();
    expect(next.client.completeUsageBudgetAlert).not.toHaveBeenCalled();
    expect(a.client.claimUsageLiveBudgetAlert).toHaveBeenCalledOnce();
    if (next !== a) expect(next.client.claimUsageLiveBudgetAlert).not.toHaveBeenCalled();
    view.unmount();
    await tick(1);
    expect(runtime.listeners.size).toBe(0);
    expect(runtime.eventSubscriptions.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  },
);

test("a retired runtime fences the old claim even before React observes the new snapshot", async () => {
  const a = runtime.hosts.get("a")!;
  const view = mount();
  await tick(1);
  const alert = budgetAlert("before-react");
  let resolve!: (value: { alert: BudgetAlert | null }) => void;
  a.client.claimUsageLiveBudgetAlert.mockReturnValueOnce(new Promise((done) => (resolve = done)));
  a.client.listUsageLiveBudgetAlerts.mockResolvedValue({ live: true as const, alerts: [alert] });
  await tick(15_000);
  a.snapshot = { ...a.snapshot, activeConnectionId: "foreign" };
  await act(async () => resolve({ alert }));
  expect(sendOsNotification).not.toHaveBeenCalled();
  expect(a.client.completeUsageBudgetAlert).not.toHaveBeenCalled();
  view.unmount();
});

test("the mounted global consumer handles fresh alerts in its delayed first reply", async () => {
  const a = runtime.hosts.get("a")!;
  let resolve!: (value: { alerts: BudgetAlert[]; live: true }) => void;
  a.client.listUsageLiveBudgetAlerts.mockReturnValueOnce(new Promise((done) => (resolve = done)));
  const view = mount();
  await tick(1);
  const fresh = budgetAlert("first-reply");
  await act(async () => resolve({ live: true as const, alerts: [fresh] }));
  expect(a.client.claimUsageLiveBudgetAlert).toHaveBeenCalledExactlyOnceWith(fresh.id);
  expect(sendOsNotification).toHaveBeenCalledOnce();
  expect(a.client.completeUsageBudgetAlert).toHaveBeenCalledExactlyOnceWith(fresh.id, "presented");
  view.unmount();
});

test("unmount during the first read prevents claims and clears runtime subscriptions", async () => {
  const a = runtime.hosts.get("a")!;
  let resolve!: (value: { alerts: BudgetAlert[]; live: true }) => void;
  a.client.listUsageLiveBudgetAlerts.mockReturnValueOnce(new Promise((done) => (resolve = done)));
  const view = mount();
  await tick(1);
  view.unmount();
  await act(async () => resolve({ live: true as const, alerts: [budgetAlert("unmounted-read")] }));
  expect(a.client.claimUsageLiveBudgetAlert).not.toHaveBeenCalled();
  expect(sendOsNotification).not.toHaveBeenCalled();
  expect(a.client.completeUsageBudgetAlert).not.toHaveBeenCalled();
  expect(runtime.listeners.size).toBe(0);
  expect(runtime.eventSubscriptions.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

test("unmount during presentation revokes the outlet guard and leaves completion unknown", async () => {
  const a = runtime.hosts.get("a")!;
  const view = mount();
  await tick(1);
  const alert = budgetAlert("unmounted-presentation");
  let resolve!: (value: boolean) => void;
  vi.mocked(sendOsNotification).mockReturnValueOnce(new Promise((done) => (resolve = done)));
  a.client.listUsageLiveBudgetAlerts.mockResolvedValue({ live: true as const, alerts: [alert] });
  await tick(15_000);
  expect(sendOsNotification).toHaveBeenCalledOnce();
  const guard = vi.mocked(sendOsNotification).mock.lastCall?.[1];
  expect(guard?.()).toBe(true);
  view.unmount();
  expect(guard?.()).toBe(false);
  await act(async () => resolve(true));
  expect(a.client.completeUsageBudgetAlert).not.toHaveBeenCalled();
  expect(runtime.listeners.size).toBe(0);
  expect(runtime.eventSubscriptions.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

test.each([-60_000, 60_000, 0])(
  "actual mounted SessionProvider uses host activation through a delayed read at skew %i",
  async (skew) => {
    const path = await mkdtemp(join(tmpdir(), "paseo-mounted-boundary-"));
    const a = runtime.hosts.get("a")!;
    let hostNow = Date.now() + skew;
    const ledger = new InvocationLedger(path, () => hostNow);
    const replies = new Map<string, UsageOutboundMessage>();
    const source = {};
    const service = new UsageSession(ledger, (message, owner) => {
      expect(owner).toBe(source);
      replies.set(message.payload.requestId, message);
    });
    let release!: () => void;
    const heldRead = new Promise<void>((done) => (release = done));
    let entered!: () => void;
    const readStarted = new Promise<void>((done) => (entered = done));
    let delivered!: () => void;
    const completion = new Promise<void>((done) => (delivered = done));
    const rpc = new UsageRpcClient(
      async ({ message, requestId }) => {
        if (message.type === "usage.alerts.list.request") {
          entered();
          await heldRead;
        }
        const request = UsageInboundSchema.parse(message);
        await service.dispatch(request, source);
        if (message.type === "usage.alerts.complete.request") delivered();
        return replies.get(requestId ?? request.requestId)!.payload;
      },
      () => true,
      () => true,
    );
    a.client.listUsageLiveBudgetAlerts.mockImplementation(rpc.listUsageLiveBudgetAlerts.bind(rpc));
    a.client.claimUsageLiveBudgetAlert.mockImplementation(rpc.claimUsageLiveBudgetAlert.bind(rpc));
    a.client.completeUsageBudgetAlert.mockImplementation(rpc.completeUsageBudgetAlert.bind(rpc));
    let view: ReturnType<typeof mount> | undefined;
    try {
      await ledger.setBudget({ amountUsd: 1, thresholds: [10, 20] });
      await ledger.begin({ invocationId: "old", agentId: "a", provider: "p" });
      await ledger.finish("old", "completed", { totalCostUsd: 0.1 });
      const [old] = await ledger.getBudgetAlerts();
      await service.activateSource(source);
      view = mount();
      await readStarted;
      if (skew < 0) hostNow -= 1000;
      await ledger.begin({ invocationId: "new", agentId: "a", provider: "p" });
      await ledger.finish("new", "completed", { totalCostUsd: 0.1 });
      const fresh = (await ledger.getBudgetAlerts()).find((alert) => alert.id !== old!.id)!;
      await act(async () => {
        release();
        await completion;
      });
      expect(a.client.claimUsageLiveBudgetAlert).toHaveBeenCalledExactlyOnceWith(fresh.id);
      expect(sendOsNotification).toHaveBeenCalledOnce();
      expect(a.client.queryUsage).not.toHaveBeenCalled();
      expect(a.client.getUsageBudget).not.toHaveBeenCalled();
      expect((await ledger.getBudgetAlerts()).find((alert) => alert.id === old!.id)?.status).toBe(
        "pending",
      );
    } finally {
      release();
      view?.unmount();
      service.stop();
      await rm(path, { recursive: true, force: true });
    }
  },
);
