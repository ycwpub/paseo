import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { subscribeUsageAlerts } from "./usage-alert-source";
import { budgetAlert } from "./usage-fixtures";
import type { DaemonClient } from "@getpaseo/client";

const response = (alerts: ReturnType<typeof budgetAlert>[]) => ({
  requestId: "test",
  alerts,
  live: true as const,
});

function fixture() {
  let current = true;
  const client = {
    supportsUsageLiveAlerts: vi.fn(() => true),
    listUsageLiveBudgetAlerts: vi.fn<DaemonClient["listUsageLiveBudgetAlerts"]>(async () =>
      response([]),
    ),
    claimUsageLiveBudgetAlert: vi.fn<DaemonClient["claimUsageLiveBudgetAlert"]>(async (id) => ({
      requestId: "test",
      alert: budgetAlert(id),
    })),
    completeUsageBudgetAlert: vi.fn<DaemonClient["completeUsageBudgetAlert"]>(async () => ({
      requestId: "test",
      completed: true,
    })),
  };
  const present = vi.fn(async () => true);
  const input = { key: "a", client, serverId: "a", isCurrent: () => current, present };
  return {
    client,
    present,
    input,
    retire: () => {
      current = false;
    },
  };
}
const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test("a delayed first read delivers fresh pending intents without replaying pre-start history", async () => {
  const f = fixture();
  const startedAt = Date.now();
  const fresh = { ...budgetAlert("fresh"), createdAt: startedAt + 1 };
  const unknown = { ...budgetAlert("unknown"), status: "unknown" as const };
  const presented = { ...budgetAlert("presented"), status: "presented" as const };
  let resolve!: (value: ReturnType<typeof response>) => void;
  f.client.listUsageLiveBudgetAlerts.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const stop = subscribeUsageAlerts(f.input);
  const stop2 = subscribeUsageAlerts(f.input);
  await vi.advanceTimersByTimeAsync(1);
  // The host-owned boundary excludes old from live reads; history remains separately readable.
  resolve(response([fresh, unknown, presented]));
  await flush();
  expect(f.client.claimUsageLiveBudgetAlert).toHaveBeenCalledExactlyOnceWith(fresh.id);
  expect(f.present).toHaveBeenCalledOnce();
  expect(f.client.completeUsageBudgetAlert).toHaveBeenCalledExactlyOnceWith(fresh.id, "presented");
  f.client.listUsageLiveBudgetAlerts.mockResolvedValue(response([fresh, unknown, presented]));
  await vi.advanceTimersByTimeAsync(30_000);
  expect(f.client.claimUsageLiveBudgetAlert).toHaveBeenCalledOnce();
  stop();
  stop2();
});

test("history is read without claims and duplicate subscribers share one live source", async () => {
  const f = fixture();
  f.client.listUsageLiveBudgetAlerts.mockResolvedValue(response([]));
  const stop = subscribeUsageAlerts(f.input);
  const stop2 = subscribeUsageAlerts(f.input);
  await flush();
  expect(f.client.listUsageLiveBudgetAlerts).toHaveBeenCalledOnce();
  expect(f.client.claimUsageLiveBudgetAlert).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(15_000);
  const alert = budgetAlert("00000000-0000-4000-8000-000000000002");
  alert.createdAt = Date.now();
  f.client.listUsageLiveBudgetAlerts.mockResolvedValue(response([alert]));
  await vi.advanceTimersByTimeAsync(15_000);
  expect(f.client.claimUsageLiveBudgetAlert).toHaveBeenCalledOnce();
  expect(f.present).toHaveBeenCalledOnce();
  expect(f.client.completeUsageBudgetAlert).toHaveBeenCalledWith(alert.id, "presented");
  await vi.advanceTimersByTimeAsync(15_000);
  expect(f.present).toHaveBeenCalledOnce();
  stop();
  stop2();
  const calls = f.client.listUsageLiveBudgetAlerts.mock.calls.length;
  await vi.advanceTimersByTimeAsync(30_000);
  expect(f.client.listUsageLiveBudgetAlerts).toHaveBeenCalledTimes(calls);
});

test("a null authenticated claim never grants presentation", async () => {
  const f = fixture();
  f.client.claimUsageLiveBudgetAlert.mockResolvedValue({ requestId: "test", alert: null });
  const stop = subscribeUsageAlerts(f.input);
  await flush();
  f.client.listUsageLiveBudgetAlerts.mockResolvedValue(response([budgetAlert()]));
  await vi.advanceTimersByTimeAsync(15_000);
  expect(f.client.claimUsageLiveBudgetAlert).toHaveBeenCalledOnce();
  expect(f.present).not.toHaveBeenCalled();
  expect(f.client.completeUsageBudgetAlert).not.toHaveBeenCalled();
  stop();
});

test.each(["false", "throw"])(
  "failed presentation %s stays unknown with no resend",
  async (failure) => {
    const f = fixture();
    const stop = subscribeUsageAlerts(f.input);
    await flush();
    if (failure === "throw") f.present.mockRejectedValue(new Error("ambiguous"));
    else f.present.mockResolvedValue(false);
    f.client.listUsageLiveBudgetAlerts.mockResolvedValue(response([budgetAlert()]));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.present).toHaveBeenCalledOnce();
    expect(f.client.completeUsageBudgetAlert).toHaveBeenCalledWith(budgetAlert().id, "unknown");
    stop();
  },
);

test("unmount or host switch during claim leaves persisted unknown and never completes elsewhere", async () => {
  const f = fixture();
  const stop = subscribeUsageAlerts(f.input);
  await flush();
  let resolve!: (value: Awaited<ReturnType<DaemonClient["claimUsageLiveBudgetAlert"]>>) => void;
  f.client.claimUsageLiveBudgetAlert.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  f.client.listUsageLiveBudgetAlerts.mockResolvedValue(response([budgetAlert()]));
  await vi.advanceTimersByTimeAsync(15_000);
  f.retire();
  stop();
  resolve({ requestId: "test", alert: budgetAlert() });
  await flush();
  expect(f.present).not.toHaveBeenCalled();
  expect(f.client.completeUsageBudgetAlert).not.toHaveBeenCalled();
});

test("host switch during presentation cannot complete using a new owner or connection", async () => {
  const f = fixture();
  const stop = subscribeUsageAlerts(f.input);
  await flush();
  let resolve!: (value: boolean) => void;
  f.present.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  f.client.listUsageLiveBudgetAlerts.mockResolvedValue(response([budgetAlert()]));
  await vi.advanceTimersByTimeAsync(15_000);
  f.retire();
  stop();
  resolve(true);
  await flush();
  expect(f.client.completeUsageBudgetAlert).not.toHaveBeenCalled();
  const next = fixture();
  next.input.key = "b";
  next.client.listUsageLiveBudgetAlerts.mockResolvedValue(
    response([{ ...budgetAlert(), status: "unknown" }]),
  );
  const stopNext = subscribeUsageAlerts(next.input);
  await flush();
  await vi.advanceTimersByTimeAsync(15_000);
  expect(next.present).not.toHaveBeenCalled();
  expect(next.client.completeUsageBudgetAlert).not.toHaveBeenCalled();
  stopNext();
});

test("an initial failed read grants no authority and does not hide live intents in the next reply", async () => {
  const f = fixture();
  f.client.listUsageLiveBudgetAlerts.mockRejectedValueOnce(new Error("initial-read-failed"));
  const stop = subscribeUsageAlerts(f.input);
  await flush();
  expect(f.client.claimUsageLiveBudgetAlert).not.toHaveBeenCalled();
  expect(f.present).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  const fresh = budgetAlert("fresh-after-failure");
  f.client.listUsageLiveBudgetAlerts.mockResolvedValue(response([fresh]));
  await vi.advanceTimersByTimeAsync(30_000);
  expect(f.client.claimUsageLiveBudgetAlert).toHaveBeenCalledExactlyOnceWith(fresh.id);
  expect(f.present).toHaveBeenCalledOnce();
  expect(f.client.completeUsageBudgetAlert).toHaveBeenCalledExactlyOnceWith(fresh.id, "presented");
  stop();
});

test("the live interval includes a pending intent created exactly at source start", async () => {
  const f = fixture();
  const alert = budgetAlert("at-start");
  f.client.listUsageLiveBudgetAlerts.mockResolvedValue(response([alert]));
  const stop = subscribeUsageAlerts(f.input);
  await flush();
  expect(f.client.claimUsageLiveBudgetAlert).toHaveBeenCalledExactlyOnceWith(alert.id);
  expect(f.present).toHaveBeenCalledOnce();
  stop();
});

test.each(["claim", "complete"])(
  "an ambiguous %s never resends a still-pending ID",
  async (failure) => {
    const f = fixture();
    const alert = budgetAlert("ambiguous");
    f.client.listUsageLiveBudgetAlerts.mockResolvedValue(response([alert]));
    if (failure === "claim")
      f.client.claimUsageLiveBudgetAlert.mockRejectedValue(new Error("lost-reply"));
    else f.client.completeUsageBudgetAlert.mockRejectedValue(new Error("lost-reply"));
    const stop = subscribeUsageAlerts(f.input);
    await flush();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.client.claimUsageLiveBudgetAlert).toHaveBeenCalledExactlyOnceWith(alert.id);
    expect(f.present).toHaveBeenCalledTimes(failure === "claim" ? 0 : 1);
    expect(f.client.completeUsageBudgetAlert).toHaveBeenCalledTimes(failure === "claim" ? 0 : 1);
    stop();
  },
);

test("reads and claims are sequential with the next timer scheduled only after settlement", async () => {
  const f = fixture();
  const alert = budgetAlert("sequential");
  let resolveRead!: (value: ReturnType<typeof response>) => void;
  let resolveClaim!: (
    value: Awaited<ReturnType<DaemonClient["claimUsageLiveBudgetAlert"]>>,
  ) => void;
  f.client.listUsageLiveBudgetAlerts.mockReturnValueOnce(
    new Promise((done) => (resolveRead = done)),
  );
  f.client.claimUsageLiveBudgetAlert.mockReturnValueOnce(
    new Promise((done) => (resolveClaim = done)),
  );
  const stop = subscribeUsageAlerts(f.input);
  await vi.advanceTimersByTimeAsync(45_000);
  expect(f.client.listUsageLiveBudgetAlerts).toHaveBeenCalledOnce();
  expect(f.client.claimUsageLiveBudgetAlert).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  resolveRead(response([alert]));
  await flush();
  await vi.advanceTimersByTimeAsync(45_000);
  expect(f.client.claimUsageLiveBudgetAlert).toHaveBeenCalledOnce();
  expect(f.client.listUsageLiveBudgetAlerts).toHaveBeenCalledOnce();
  expect(f.present).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  resolveClaim({ requestId: "test", alert });
  await flush();
  expect(f.present).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(14_999);
  expect(f.client.listUsageLiveBudgetAlerts).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(f.client.listUsageLiveBudgetAlerts).toHaveBeenCalledTimes(2);
  stop();
  expect(vi.getTimerCount()).toBe(0);
});

test("old host support and capability retirement grant no polling or claims", async () => {
  const f = fixture();
  f.client.supportsUsageLiveAlerts.mockReturnValue(false);
  const stop = subscribeUsageAlerts(f.input);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(f.client.listUsageLiveBudgetAlerts).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  stop();
  f.client.supportsUsageLiveAlerts.mockReturnValue(true);
  let resolve!: (value: ReturnType<typeof response>) => void;
  f.client.listUsageLiveBudgetAlerts.mockReturnValueOnce(new Promise((done) => (resolve = done)));
  const active = subscribeUsageAlerts(f.input);
  f.client.supportsUsageLiveAlerts.mockReturnValue(false);
  resolve(response([budgetAlert()]));
  await flush();
  expect(f.client.claimUsageLiveBudgetAlert).not.toHaveBeenCalled();
  expect(f.present).not.toHaveBeenCalled();
  active();
});
