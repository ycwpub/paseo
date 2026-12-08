import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, expect, it, vi } from "vitest";
import { Session } from "../session.js";
import type { SessionOptions } from "../session.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import { InvocationLedger } from "./invocation-ledger.js";
import { UsageSession, USAGE_CLAIM_LIMIT, USAGE_CLAIM_TTL_MS } from "./usage-session.js";
import { OWNER_PERMISSIONS } from "../authorization/index.js";
import {
  asAgentManager,
  asAgentStorage,
  asDownloadTokenStore,
  asPushNotifications,
  asScheduleService,
  asCheckoutDiffManager,
  asWorkspaceGitService,
  asDaemonConfigStore,
  createProviderSnapshotManagerStub,
  createAgentMessageDeliveryStub,
} from "../test-utils/session-stubs.js";
import { createStub } from "../test-utils/class-mocks.js";

const homes: string[] = [];
const sessions: Session[] = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.cleanup()));
  await Promise.all(homes.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

function client(path: string, ledger: InvocationLedger, scopes = ["*"]) {
  const messages: SessionOutboundMessage[] = [];
  const targeted: Array<{ source: object; message: SessionOutboundMessage }> = [];
  const options: SessionOptions = {
    clientId: "same-client-id",
    permissions: OWNER_PERMISSIONS,
    paseoHome: path,
    usageLedger: ledger,
    agentMessages: createAgentMessageDeliveryStub(),
    scopes,
    onMessage: (message) => messages.push(message),
    onMessageToSource: (source, message) => targeted.push({ source, message }),
    logger: pino({ level: "silent" }),
    downloadTokenStore: asDownloadTokenStore(),
    pushNotifications: asPushNotifications(),
    agentManager: asAgentManager({
      listAgents: () => [],
      listProviderSubagentActivity: () => [],
      subscribe: () => () => {},
    }),
    agentStorage: asAgentStorage({ list: async () => [], get: async () => undefined }),
    projectRegistry: createStub<SessionOptions["projectRegistry"]>({
      list: async () => [],
      get: async () => null,
      subscribeToMutations: () => () => {},
    }),
    workspaceRegistry: createStub<SessionOptions["workspaceRegistry"]>({
      list: async () => [],
      get: async () => null,
      subscribeToMutations: () => () => {},
    }),
    scheduleService: asScheduleService(),
    checkoutDiffManager: asCheckoutDiffManager({ scheduleRefreshForCwd: vi.fn() }),
    workspaceGitService: asWorkspaceGitService({}),
    daemonConfigStore: asDaemonConfigStore({
      get: () => ({ mcp: { injectIntoAgents: false }, providers: {} }),
      onChange: () => () => {},
    }),
    providerSnapshotManager: createProviderSnapshotManagerStub().manager,
    stt: null,
    tts: null,
    terminalManager: null,
  };
  const session = new Session(options);
  sessions.push(session);
  const source = {};
  return {
    session,
    source,
    messages,
    targeted,
    async send(type: string, requestId: string, extra: object = {}, from: object = source) {
      await session.handleMessage({ type, requestId, ...extra } as SessionInboundMessage, from);
      return (
        targeted.findLast(
          (entry) =>
            entry.source === from &&
            "payload" in entry.message &&
            "requestId" in entry.message.payload &&
            entry.message.payload.requestId === requestId,
        )?.message ??
        messages.findLast(
          (entry) =>
            "payload" in entry &&
            "requestId" in entry.payload &&
            entry.payload.requestId === requestId,
        )
      );
    },
  };
}
async function home() {
  const path = await mkdtemp(join(tmpdir(), "paseo-u2b-session-"));
  homes.push(path);
  return path;
}

it("leaves provider report requests to the provider usage session", () => {
  const usage = new UsageSession(undefined, () => {
    throw new Error("Analytics must not emit for provider reports");
  });
  expect(
    usage.dispatch({ type: "usage.list_reports.request", requestId: "provider-reports" }),
  ).toBeUndefined();
});

it("dispatches actual Session inbound usage to typed source-targeted results and errors", async () => {
  const path = await home();
  const ledger = new InvocationLedger(path, () => 1000);
  await ledger.begin({ invocationId: "one", agentId: "a", provider: "p", model: "m" });
  await ledger.finish("one", "completed", { inputTokens: 2, totalCostUsd: 0.1 });
  const c = client(path, ledger);
  expect(
    await c.send("usage.analytics.query.request", "q1", {
      query: { from: 1000, to: 1001, groupBy: ["provider"], rankLimit: 1 },
    }),
  ).toMatchObject({
    type: "usage.analytics.query.response",
    payload: {
      requestId: "q1",
      report: {
        source: "invocation-ledger-attempts",
        totals: { calls: 1, totalCostUsd: 0.1 },
        retention: { historicalCoverageComplete: false },
      },
    },
  });
  expect(
    await c.send("usage.analytics.query.request", "bad", {
      query: { from: 1001, to: 1000 },
    }),
  ).toMatchObject({ type: "rpc_error", payload: { requestId: "bad", code: "handler_error" } });
  const denied = client(path, ledger, []);
  expect(await denied.send("usage.budget.get.request", "denied")).toMatchObject({
    type: "rpc_error",
    payload: { requestId: "denied", code: "access_denied" },
  });
});

it("permits exactly one independent client claim, persists unknown before permission, denies foreign completion", async () => {
  const path = await home();
  const ledger = new InvocationLedger(path, () => 1000);
  await ledger.setBudget({ amountUsd: 1, thresholds: [10] });
  await ledger.begin({ invocationId: "one", agentId: "a", provider: "p" });
  await ledger.finish("one", "completed", { totalCostUsd: 0.2 });
  const [alert] = await ledger.getBudgetAlerts();
  const a = client(path, ledger);
  const b = client(path, new InvocationLedger(path, () => 1000));
  const results = await Promise.all([
    a.send("usage.alerts.claim.request", "a-claim", { alertId: alert!.id }),
    b.send("usage.alerts.claim.request", "b-claim", { alertId: alert!.id }),
  ]);
  expect(
    results.filter(
      (result) => result?.type === "usage.alerts.claim.response" && result.payload.alert !== null,
    ),
  ).toHaveLength(1);
  expect((await new InvocationLedger(path, () => 1000).getBudgetAlerts())[0]?.status).toBe(
    "unknown",
  );
  const winner =
    results[0]?.type === "usage.alerts.claim.response" && results[0].payload.alert ? a : b;
  const loser = winner === a ? b : a;
  expect(await loser.send("usage.alerts.list.request", "history")).toMatchObject({
    payload: { alerts: [expect.objectContaining({ id: alert!.id, status: "unknown" })] },
  });
  expect(
    await loser.send("usage.alerts.complete.request", "foreign", {
      alertId: alert!.id,
      outcome: "presented",
    }),
  ).toMatchObject({ type: "rpc_error", payload: { code: "handler_error" } });
  expect(
    await winner.send(
      "usage.alerts.complete.request",
      "foreign-source",
      {
        alertId: alert!.id,
        outcome: "presented",
      },
      {},
    ),
  ).toMatchObject({ type: "rpc_error", payload: { code: "handler_error" } });
  expect(
    await winner.send("usage.alerts.complete.request", "complete", {
      alertId: alert!.id,
      outcome: "presented",
    }),
  ).toMatchObject({ type: "usage.alerts.complete.response", payload: { completed: true } });
  expect((await ledger.getBudgetAlerts())[0]?.status).toBe("presented");
});

it("crash/reconnect cannot re-claim or complete another runtime session's permission", async () => {
  const path = await home();
  const ledger = new InvocationLedger(path, () => 1000);
  await ledger.setBudget({ amountUsd: 1, thresholds: [10] });
  await ledger.begin({ invocationId: "one", agentId: "a", provider: "p" });
  await ledger.finish("one", "completed", { totalCostUsd: 0.2 });
  const [alert] = await ledger.getBudgetAlerts();
  const a = client(path, ledger);
  await a.send("usage.alerts.claim.request", "claim", { alertId: alert!.id });
  await a.session.cleanup();
  const reconnect = client(path, new InvocationLedger(path, () => 1000));
  expect(
    await reconnect.send("usage.alerts.claim.request", "retry", { alertId: alert!.id }),
  ).toMatchObject({ payload: { alert: null } });
  expect(
    await reconnect.send("usage.alerts.complete.request", "spoof", {
      alertId: alert!.id,
      outcome: "presented",
      clientId: "same-client-id",
    }),
  ).toMatchObject({ type: "rpc_error" });
  expect((await ledger.getBudgetAlerts())[0]?.status).toBe("unknown");
});

it("bounds live ownership, releases expired capacity without resending ambiguous claims", async () => {
  const path = await home();
  let now = Date.UTC(2026, 11, 2);
  const ledger = new InvocationLedger(path, () => now);
  await ledger.begin({ invocationId: "one", agentId: "a", provider: "p" });
  await ledger.finish("one", "completed", { totalCostUsd: 100 });
  for (let offset = 0; offset < 48; offset += 16)
    await ledger.setBudget({
      amountUsd: 100,
      thresholds: Array.from({ length: 16 }, (_, i) => offset + i + 1),
    });
  const alerts = await ledger.getBudgetAlerts();
  const messages: unknown[] = [];
  const service = new UsageSession(
    ledger,
    (message) => messages.push(message),
    () => now,
  );
  const source = {};
  const send = (type: string, alertId: string, extra: object = {}) =>
    service.dispatch(
      { type, requestId: alertId, alertId, ...extra } as SessionInboundMessage,
      source,
    );
  try {
    await Promise.all(
      alerts
        .slice(0, USAGE_CLAIM_LIMIT)
        .map((alert) => send("usage.alerts.claim.request", alert.id)),
    );
    await expect(send("usage.alerts.claim.request", alerts[32]!.id)).rejects.toThrow("limit");
    expect((await ledger.getBudgetAlerts())[32]!.status).toBe("pending");
    now += USAGE_CLAIM_TTL_MS;
    await expect(
      send("usage.alerts.complete.request", alerts[0]!.id, {
        outcome: "presented",
      }),
    ).rejects.toThrow("live claim");
    await send("usage.alerts.claim.request", alerts[0]!.id);
    expect(messages.at(-1)).toMatchObject({ payload: { alert: null } });
    await send("usage.alerts.claim.request", alerts[32]!.id);
    await send("usage.alerts.complete.request", alerts[32]!.id, { outcome: "unknown" });
    await expect(
      send("usage.alerts.complete.request", alerts[32]!.id, {
        outcome: "presented",
      }),
    ).rejects.toThrow("live claim");
    expect((await ledger.getBudgetAlerts())[32]!.status).toBe("unknown");
  } finally {
    service.stop();
  }
});

it("serves consistent budget updates across same-home Sessions and strips internal decimal state", async () => {
  const path = await home();
  const ledger = new InvocationLedger(path, () => 1000);
  const a = client(path, ledger);
  const b = client(path, new InvocationLedger(path, () => 1000));
  expect(
    await a.send("usage.budget.set.request", "set", {
      budget: { amountUsd: 2, thresholds: [10, 100] },
    }),
  ).toMatchObject({ payload: { budget: { config: { amountUsd: 2 } } } });
  for (const [id, cost] of [
    ["one", 0.1],
    ["two", 0.2],
  ] as const) {
    await ledger.begin({ invocationId: id, agentId: "a", provider: "p" });
    await ledger.finish(id, "completed", { totalCostUsd: cost });
  }
  const result = await b.send("usage.budget.get.request", "get");
  expect(result).toMatchObject({ payload: { budget: { actualCostUsd: 0.3 } } });
  expect(JSON.stringify(result)).not.toMatch(/coefficient|actualCostUsdExact|nativeUsageCursors/);
  await b.send("usage.budget.clear.request", "clear");
  expect(await a.send("usage.budget.get.request", "cleared")).toMatchObject({
    payload: { budget: { config: null, actualCostUsd: 0.3 } },
  });
  for (const budget of [
    { amountUsd: 0, thresholds: [] },
    { amountUsd: 1, thresholds: [1, 1] },
    { amountUsd: 1, thresholds: Array.from({ length: 17 }, (_, i) => i + 1) },
  ])
    expect(
      await a.send("usage.budget.set.request", `bad-${JSON.stringify(budget)}`, { budget }),
    ).toMatchObject({ type: "rpc_error" });
});

it("consumes runtime ownership on completion write failure without automatic retry", async () => {
  const path = await home();
  const ledger = new InvocationLedger(path, () => 1000);
  await ledger.setBudget({ amountUsd: 1, thresholds: [10] });
  await ledger.begin({ invocationId: "one", agentId: "a", provider: "p" });
  await ledger.finish("one", "completed", { totalCostUsd: 0.2 });
  const [alert] = await ledger.getBudgetAlerts();
  const c = client(path, ledger);
  await c.send("usage.alerts.claim.request", "claim", { alertId: alert!.id });
  const write = vi
    .spyOn(ledger, "markBudgetAlertPresented")
    .mockRejectedValueOnce(new Error("disk write failed"));
  expect(
    await c.send("usage.alerts.complete.request", "failed-write", {
      alertId: alert!.id,
      outcome: "presented",
    }),
  ).toMatchObject({
    type: "rpc_error",
    payload: { error: expect.stringContaining("disk write failed") },
  });
  expect(
    await c.send("usage.alerts.complete.request", "retry-write", {
      alertId: alert!.id,
      outcome: "presented",
    }),
  ).toMatchObject({ type: "rpc_error" });
  expect(write).toHaveBeenCalledTimes(1);
  expect(
    await c.send("usage.alerts.claim.request", "retry-claim", { alertId: alert!.id }),
  ).toMatchObject({ payload: { alert: null } });
  expect((await ledger.getBudgetAlerts())[0]?.status).toBe("unknown");
  write.mockRestore();
});

it("actual Session owns equal-time live boundaries and denies pre-boundary live claims", async () => {
  const path = await home();
  const ledger = new InvocationLedger(path, () => Date.UTC(2026, 11, 2));
  await ledger.setBudget({ amountUsd: 1, thresholds: [10, 20] });
  await ledger.begin({ invocationId: "old", agentId: "a", provider: "p" });
  await ledger.finish("old", "completed", { totalCostUsd: 0.1 });
  const [old] = await ledger.getBudgetAlerts();
  const c = client(path, ledger);
  await c.session.activateUsageSource(c.source);
  await ledger.begin({ invocationId: "new", agentId: "a", provider: "p" });
  await ledger.finish("new", "completed", { totalCostUsd: 0.1 });
  const fresh = (await ledger.getBudgetAlerts()).find((alert) => alert.id !== old!.id)!;
  expect(fresh.createdAt).toBe(old!.createdAt);
  expect(await c.send("usage.alerts.list.request", "live", { live: true })).toMatchObject({
    payload: { live: true, alerts: [expect.objectContaining({ id: fresh.id })] },
  });
  expect(
    await c.send("usage.alerts.claim.request", "old-live", { live: true, alertId: old!.id }),
  ).toMatchObject({ payload: { alert: null } });
  expect((await ledger.getBudgetAlerts()).find((alert) => alert.id === old!.id)?.status).toBe(
    "pending",
  );
  expect(await c.send("usage.alerts.list.request", "history")).toMatchObject({
    payload: { alerts: expect.arrayContaining([expect.objectContaining({ id: old!.id })]) },
  });
});

it("live source evidence cannot be omitted, borrowed, or caller-selected by timestamp", async () => {
  const path = await home();
  const ledger = new InvocationLedger(path, () => Date.UTC(2026, 11, 2));
  const c = client(path, ledger);
  await c.session.activateUsageSource(c.source);
  for (const extra of [{ live: true }, { live: true, before: 0 }, { live: true, after: 0 }]) {
    expect(
      await c.send("usage.alerts.list.request", JSON.stringify(extra), extra, {}),
    ).toMatchObject({ type: "rpc_error" });
  }
  await c.session.handleMessage({
    type: "usage.alerts.list.request",
    requestId: "missing",
    live: true,
  });
  expect(
    [...c.messages, ...c.targeted.map((entry) => entry.message)].findLast(
      (message) => message.type === "rpc_error",
    ),
  ).toMatchObject({
    payload: { requestId: "missing" },
  });
  const denied = client(path, ledger, []);
  await denied.session.activateUsageSource(denied.source);
  expect(
    await denied.send("usage.alerts.list.request", "denied-live", { live: true }),
  ).toMatchObject({ type: "rpc_error", payload: { code: "access_denied" } });
});

it("failed activation never installs an empty boundary and explicit retry excludes intervening history", async () => {
  const path = await home();
  const ledger = new InvocationLedger(path, () => Date.UTC(2026, 11, 2));
  await ledger.setBudget({ amountUsd: 1, thresholds: [10] });
  const c = client(path, ledger);
  const read = vi.spyOn(ledger, "getBudgetAlerts").mockRejectedValueOnce(new Error("disk failure"));
  await expect(c.session.activateUsageSource(c.source)).rejects.toThrow("disk failure");
  expect(c.session.isUsageSourceReady(c.source)).toBe(false);
  expect(await c.send("usage.alerts.list.request", "failed-live", { live: true })).toMatchObject({
    type: "rpc_error",
  });
  await ledger.begin({ invocationId: "offline", agentId: "a", provider: "p" });
  await ledger.finish("offline", "completed", { totalCostUsd: 0.1 });
  await c.session.activateUsageSource(c.source);
  expect(c.session.isUsageSourceReady(c.source)).toBe(true);
  expect(await c.send("usage.alerts.list.request", "retried", { live: true })).toMatchObject({
    payload: { live: true, alerts: [] },
  });
  read.mockRestore();
});

it("a failed live list never rebaselines and another physical source has its own activation", async () => {
  const path = await home();
  const ledger = new InvocationLedger(path, () => Date.UTC(2026, 11, 2));
  await ledger.setBudget({ amountUsd: 1, thresholds: [10] });
  const c = client(path, ledger);
  await c.session.activateUsageSource(c.source);
  const read = vi
    .spyOn(ledger, "getBudgetAlerts")
    .mockRejectedValueOnce(new Error("first read failed"));
  expect(await c.send("usage.alerts.list.request", "failed-read", { live: true })).toMatchObject({
    type: "rpc_error",
  });
  await ledger.begin({ invocationId: "during-retry", agentId: "a", provider: "p" });
  await ledger.finish("during-retry", "completed", { totalCostUsd: 0.1 });
  const other = {};
  await c.session.activateUsageSource(other);
  expect(await c.send("usage.alerts.list.request", "first-source", { live: true })).toMatchObject({
    payload: { alerts: [expect.objectContaining({ status: "pending" })] },
  });
  expect(
    await c.send("usage.alerts.list.request", "second-source", { live: true }, other),
  ).toMatchObject({ payload: { live: true, alerts: [] } });
  read.mockRestore();
});

it.each(["read", "claim"])(
  "retirement during an awaited live %s cannot emit or resurrect authority",
  async (operation) => {
    const path = await home();
    const ledger = new InvocationLedger(path, () => Date.UTC(2026, 11, 2));
    await ledger.setBudget({ amountUsd: 1, thresholds: [10] });
    const c = client(path, ledger);
    await c.session.activateUsageSource(c.source);
    await ledger.begin({ invocationId: "live", agentId: "a", provider: "p" });
    await ledger.finish("live", "completed", { totalCostUsd: 0.1 });
    const [alert] = await ledger.getBudgetAlerts();
    let release!: () => void;
    const gate = new Promise<void>((done) => (release = done));
    let started!: () => void;
    const entered = new Promise<void>((done) => (started = done));
    const wait = async <T>(result: T) => {
      started();
      await gate;
      return result;
    };
    const originalRead = ledger.getBudgetAlerts.bind(ledger);
    const originalClaim = ledger.claimBudgetAlert.bind(ledger);
    const spy =
      operation === "read"
        ? vi
            .spyOn(ledger, "getBudgetAlerts")
            .mockImplementationOnce(async () => wait(await originalRead()))
        : vi
            .spyOn(ledger, "claimBudgetAlert")
            .mockImplementationOnce(async (id) => wait(await originalClaim(id)));
    const pending = c.send(
      `usage.alerts.${operation === "read" ? "list" : "claim"}.request`,
      "retired",
      { live: true, ...(operation === "claim" ? { alertId: alert!.id } : {}) },
    );
    await entered;
    c.session.detachUsageSource(c.source);
    const replacement = {};
    await c.session.activateUsageSource(replacement);
    release();
    await pending;
    expect(c.targeted.some((entry) => entry.message.type.endsWith(".response"))).toBe(false);
    expect(c.messages.some((message) => message.type === "rpc_error")).toBe(false);
    if (operation === "claim") {
      expect((await ledger.getBudgetAlerts())[0]?.status).toBe("unknown");
      expect(
        await c.send(
          "usage.alerts.complete.request",
          "foreign-complete",
          { alertId: alert!.id, outcome: "presented" },
          replacement,
        ),
      ).toMatchObject({ type: "rpc_error" });
    }
    spy.mockRestore();
  },
);

it("a late null claim from a retired source cannot delete the replacement's reservation", async () => {
  const path = await home();
  const ledger = new InvocationLedger(path, () => Date.UTC(2026, 11, 2));
  await ledger.setBudget({ amountUsd: 1, thresholds: [10] });
  const c = client(path, ledger);
  const replacement = {};
  await c.session.activateUsageSource(c.source);
  await c.session.activateUsageSource(replacement);
  await ledger.begin({ invocationId: "live", agentId: "a", provider: "p" });
  await ledger.finish("live", "completed", { totalCostUsd: 0.1 });
  const [alert] = await ledger.getBudgetAlerts();
  let entered!: () => void;
  const started = new Promise<void>((done) => (entered = done));
  let release!: () => void;
  const gate = new Promise<void>((done) => (release = done));
  const claim = vi.spyOn(ledger, "claimBudgetAlert").mockImplementationOnce(async () => {
    entered();
    await gate;
    return null;
  });
  const old = c.send("usage.alerts.claim.request", "old", { live: true, alertId: alert!.id });
  await started;
  c.session.detachUsageSource(c.source);
  expect(
    await c.send(
      "usage.alerts.claim.request",
      "replacement",
      { live: true, alertId: alert!.id },
      replacement,
    ),
  ).toMatchObject({ payload: { alert: { status: "unknown" } } });
  release();
  await old;
  expect(
    await c.send(
      "usage.alerts.complete.request",
      "replacement-complete",
      { alertId: alert!.id, outcome: "presented" },
      replacement,
    ),
  ).toMatchObject({ type: "usage.alerts.complete.response" });
  expect((await ledger.getBudgetAlerts())[0]?.status).toBe("presented");
  claim.mockRestore();
});
