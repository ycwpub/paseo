import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, expect, it, vi } from "vitest";
import { Session, type SessionOptions } from "../session.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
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
} from "../test-utils/session-stubs.js";
import { createStub } from "../test-utils/class-mocks.js";

const closes: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(closes.splice(0).map((close) => close()));
});
const action = {
  actionId: "operation",
  agentId: "a",
  runtimeGeneration: "generation",
  turnId: "turn",
  pendingToken: "pending",
  requestVersion: "version",
  kind: "once" as const,
  modelId: "alternate",
  policy: { modelId: "original", source: "config" as const, revision: 0 },
  expiresAt: Date.now() + 60_000,
  status: "offered" as string,
};
async function fixture(scopes = ["*"]) {
  const home = await mkdtemp(join(tmpdir(), "paseo-r2c-session-"));
  let current = { ...action };
  let exists = true;
  let stored = false;
  const confirm = vi.fn(async (_agentId, _actionId, context) => {
    context?.assertAuthorized();
    current = { ...current, status: "waiting" };
    return current;
  });
  const list = vi.fn(async () => [current]);
  const getAction = vi.fn((agentId: string, actionId: string) =>
    agentId === "a" && actionId === "operation" ? (current as never) : null,
  );
  const getRestoration = vi.fn(() => ({ status: "pending" }));
  let activeSubscriptions = 0;
  const subscribe = vi.fn(() => {
    activeSubscriptions++;
    return () => {
      activeSubscriptions--;
    };
  });
  const storedGet = vi.fn(async (id: string) =>
    stored && id === "a"
      ? ({
          id: "a",
          config: { model: "fixed" },
          labels: {
            "paseo.recovery.model.source": "recovery-fixed",
            "paseo.recovery.model.revision": "2",
          },
        } as never)
      : undefined,
  );
  const targeted: Array<{ source: object; message: SessionOutboundMessage }> = [];
  const broadcast: SessionOutboundMessage[] = [];
  const session = new Session({
    clientId: "authenticated-client",
    paseoHome: home,
    scopes,
    logger: pino({ level: "silent" }),
    onMessage: (message) => broadcast.push(message),
    onMessageToSource: (source, message) => targeted.push({ source, message }),
    downloadTokenStore: asDownloadTokenStore(),
    pushNotifications: asPushNotifications(),
    agentManager: asAgentManager({
      listAgents: () => [],
      listProviderSubagentActivity: () => [],
      getAgent: (id) => (exists && id === "a" ? ({ id: "a", cwd: home } as never) : undefined),
      subscribe,
      listAgentRecoveryActions: list,
      getAgentRecoveryAction: getAction,
      getAgentRecoveryRestoration: getRestoration,
      getAgentRecoveryPolicy: (_id, fallback) => {
        if (!exists && !fallback) throw new Error("Agent unloaded");
        return fallback
          ? { modelId: fallback.config.model ?? null, source: "recovery-fixed", revision: 2 }
          : action.policy;
      },
      getAgentRecoveryModels: async () => [
        { provider: "codex", id: "alternate", label: "Alternate" },
      ],
      confirmAgentRecoveryAction: confirm,
    }),
    agentStorage: asAgentStorage({
      list: async () => [],
      get: storedGet,
    }),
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
    checkoutDiffManager: asCheckoutDiffManager({}),
    workspaceGitService: asWorkspaceGitService({}),
    daemonConfigStore: asDaemonConfigStore({
      get: () => ({ mcp: { injectIntoAgents: false }, providers: {} }),
      onChange: () => () => {},
    }),
    providerSnapshotManager: createProviderSnapshotManagerStub().manager,
    stt: null,
    tts: null,
    terminalManager: null,
  });
  closes.push(async () => {
    await session.cleanup();
    await rm(home, { recursive: true, force: true });
  });
  const source = {};
  session.updateClientCapabilities({}, source);
  return {
    session,
    source,
    targeted,
    broadcast,
    confirm,
    list,
    getAction,
    getRestoration,
    subscribe,
    storedGet,
    activeSubscriptions: () => activeSubscriptions,
    setStatus: (status: string) => {
      current = {
        ...current,
        status,
        ...(status === "accepted" ? { nativeTurnId: "native-proof" } : {}),
      };
    },
    remove: () => {
      exists = false;
    },
    unload: () => {
      exists = false;
      stored = true;
    },
    send: (type: string, extra: object = {}, from = source) =>
      session.handleMessage(
        {
          type: `agent.recovery.${type}.request`,
          requestId: type,
          agentId: "a",
          ...extra,
        } as SessionInboundMessage,
        from,
      ),
  };
}

function suspendResourceLookup(f: Awaited<ReturnType<typeof fixture>>) {
  const lookup = f.storedGet.getMockImplementation()!;
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  f.storedGet.mockImplementation(async (id) => {
    entered();
    await gate;
    return lookup(id);
  });
  closes.push(async () => release());
  return { started, release };
}

it("immediate cancellation during pending resource lookup cannot allocate a late wait", async () => {
  const f = await fixture();
  f.unload();
  const lookup = suspendResourceLookup(f);
  vi.useFakeTimers();
  const timers = vi.getTimerCount();
  const subscriptions = f.activeSubscriptions();
  const wait = f.send("wait", { actionId: "operation", timeoutMs: 30_000 });
  await lookup.started;
  await f.send("wait.cancel", { actionId: "operation", waitRequestId: "wait" });
  const cancellation = f.targeted.at(-1)?.message;
  lookup.release();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.activeSubscriptions()).toBe(subscriptions);
  expect(vi.getTimerCount()).toBe(timers);
  expect(cancellation).toMatchObject({ payload: { cancelled: true } });
  await wait;
  expect(f.targeted.at(-1)?.message).toMatchObject({
    type: "agent.recovery.wait.response",
    payload: {
      requestId: "wait",
      operationId: "operation",
      action: { status: "offered" },
      restoration: { status: "pending" },
      waitOutcome: "cancelled",
    },
  });
  expect(f.list).not.toHaveBeenCalled();
  expect(f.confirm).not.toHaveBeenCalled();
  expect(f.broadcast).toEqual([]);
});

it.each(["detach", "stop"] as const)(
  "pending resource lookup cannot allocate after Session %s",
  async (ending) => {
    const f = await fixture();
    f.unload();
    const lookup = suspendResourceLookup(f);
    vi.useFakeTimers();
    const timers = vi.getTimerCount();
    const allocations = f.subscribe.mock.calls.length;
    const wait = f.send("wait", { actionId: "operation", timeoutMs: 30_000 });
    await lookup.started;
    if (ending === "detach") f.session.clearAgentTimelineSubscription(f.source);
    else await f.session.cleanup();
    const subscriptions = f.activeSubscriptions();
    const messages = f.targeted.length;
    lookup.release();
    await wait;
    expect(f.subscribe).toHaveBeenCalledTimes(allocations);
    expect(f.activeSubscriptions()).toBe(subscriptions);
    expect(vi.getTimerCount()).toBe(timers);
    expect(f.targeted).toHaveLength(messages);
    expect(f.confirm).not.toHaveBeenCalled();
  },
);

it.each(["pending", "active"] as const)(
  "%s wait cancellation fences source, agent, action and request identity",
  async (phase) => {
    const f = await fixture();
    f.unload();
    const lookup = suspendResourceLookup(f);
    vi.useFakeTimers();
    const timers = vi.getTimerCount();
    const subscriptions = f.activeSubscriptions();
    const wait = f.send("wait", { actionId: "operation", timeoutMs: 30_000 });
    await lookup.started;
    if (phase === "active") {
      lookup.release();
      await vi.advanceTimersByTimeAsync(0);
      expect(f.activeSubscriptions()).toBe(subscriptions + 1);
      expect(vi.getTimerCount()).toBe(timers + 2);
    }
    const other = {};
    f.session.updateClientCapabilities({}, other);
    for (const [extra, source] of [
      [{ actionId: "operation", waitRequestId: "wait" }, other],
      [{ actionId: "operation", waitRequestId: "wait", agentId: "foreign" }, f.source],
      [{ actionId: "foreign", waitRequestId: "wait" }, f.source],
      [{ actionId: "operation", waitRequestId: "foreign" }, f.source],
    ] as const) {
      await f.send("wait.cancel", extra, source);
      expect(f.targeted.at(-1)?.message).toMatchObject({ payload: { cancelled: false } });
    }
    await f.send("wait.cancel", { actionId: "operation", waitRequestId: "wait" });
    expect(f.targeted.at(-1)?.message).toMatchObject({ payload: { cancelled: true } });
    lookup.release();
    await wait;
    expect(f.activeSubscriptions()).toBe(subscriptions);
    expect(vi.getTimerCount()).toBe(timers);
    expect(f.confirm).not.toHaveBeenCalled();
  },
);

it("pending waits reject duplicate source correlation before allocating resources", async () => {
  const f = await fixture();
  f.unload();
  const lookup = suspendResourceLookup(f);
  vi.useFakeTimers();
  const timers = vi.getTimerCount();
  const subscriptions = f.activeSubscriptions();
  const wait = f.send("wait", { actionId: "operation", timeoutMs: 30_000 });
  await lookup.started;
  const duplicate = f.send("wait", { actionId: "foreign", timeoutMs: 30_000 });
  await vi.advanceTimersByTimeAsync(0);
  expect(f.targeted.at(-1)?.message).toMatchObject({
    type: "rpc_error",
    payload: { requestId: "wait", error: "Recovery request rejected" },
  });
  expect(f.storedGet).toHaveBeenCalledOnce();
  await duplicate;
  const other = {};
  f.session.updateClientCapabilities({}, other);
  const distinct = f.send("wait", { actionId: "operation", timeoutMs: 30_000 }, other);
  await f.send("wait.cancel", { actionId: "operation", waitRequestId: "wait" });
  await f.send("wait.cancel", { actionId: "operation", waitRequestId: "wait" }, other);
  lookup.release();
  await Promise.all([wait, distinct]);
  expect(f.activeSubscriptions()).toBe(subscriptions);
  expect(vi.getTimerCount()).toBe(timers);
});

it("pending resource setups count toward 128 waits and cancellation frees exactly one slot", async () => {
  const f = await fixture();
  f.unload();
  const lookup = suspendResourceLookup(f);
  vi.useFakeTimers();
  const timers = vi.getTimerCount();
  const subscriptions = f.activeSubscriptions();
  const waits = Array.from({ length: 128 }, (_, i) =>
    f.send("wait", { requestId: `w${i}`, actionId: "operation", timeoutMs: 30_000 }),
  );
  await lookup.started;
  const overflow = f.send("wait", {
    requestId: "overflow",
    actionId: "operation",
    timeoutMs: 30_000,
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(f.targeted.at(-1)?.message).toMatchObject({
    type: "rpc_error",
    payload: { requestId: "overflow", error: "Recovery request rejected" },
  });
  await overflow;
  expect(f.storedGet).toHaveBeenCalledTimes(128);
  await f.send("wait.cancel", { actionId: "operation", waitRequestId: "w0" });
  const replacement = f.send("wait", {
    requestId: "w0",
    actionId: "operation",
    timeoutMs: 30_000,
  });
  lookup.release();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.activeSubscriptions()).toBe(subscriptions + 128);
  expect(vi.getTimerCount()).toBe(timers + 256);
  f.session.clearAgentTimelineSubscription(f.source);
  await Promise.all([...waits, replacement]);
  expect(f.activeSubscriptions()).toBe(subscriptions);
  expect(vi.getTimerCount()).toBe(timers);
  expect(f.confirm).not.toHaveBeenCalled();
});

it.each([false, true])(
  "pending missing-resource rejection is preserved with cancellation %s",
  async (cancel) => {
    const f = await fixture();
    f.remove();
    const lookup = suspendResourceLookup(f);
    vi.useFakeTimers();
    const timers = vi.getTimerCount();
    const subscriptions = f.activeSubscriptions();
    const wait = f.send("wait", { actionId: "operation", timeoutMs: 30_000 });
    await lookup.started;
    if (cancel) await f.send("wait.cancel", { actionId: "operation", waitRequestId: "wait" });
    lookup.release();
    await wait;
    await vi.advanceTimersByTimeAsync(0);
    expect(f.targeted.at(-1)?.message).toMatchObject({
      type: "rpc_error",
      payload: { requestId: "wait", error: "Recovery request rejected" },
    });
    expect(
      f.targeted.filter(({ message }) => message.type === "agent.recovery.wait.response"),
    ).toEqual([]);
    expect(f.activeSubscriptions()).toBe(subscriptions);
    expect(vi.getTimerCount()).toBe(timers);
    expect(f.confirm).not.toHaveBeenCalled();
  },
);

it("pending wait rechecks revoked authorization without allocating or exposing a receipt", async () => {
  const f = await fixture();
  f.unload();
  const lookup = suspendResourceLookup(f);
  vi.useFakeTimers();
  const timers = vi.getTimerCount();
  const subscriptions = f.activeSubscriptions();
  const wait = f.send("wait", { actionId: "operation", timeoutMs: 30_000 });
  await lookup.started;
  f.session.setScopes([]);
  lookup.release();
  await wait;
  expect(f.targeted.at(-1)?.message).toMatchObject({
    type: "rpc_error",
    payload: { requestId: "wait", error: "Recovery request rejected" },
  });
  expect(f.activeSubscriptions()).toBe(subscriptions);
  expect(vi.getTimerCount()).toBe(timers);
  expect(f.confirm).not.toHaveBeenCalled();
});

it("cancelled pending lookup cannot emit into a detached and rebound source", async () => {
  const f = await fixture();
  f.unload();
  const lookup = suspendResourceLookup(f);
  vi.useFakeTimers();
  const timers = vi.getTimerCount();
  const subscriptions = f.activeSubscriptions();
  const wait = f.send("wait", { actionId: "operation", timeoutMs: 30_000 });
  await lookup.started;
  await f.send("wait.cancel", { actionId: "operation", waitRequestId: "wait" });
  expect(f.targeted.at(-1)?.message).toMatchObject({ payload: { cancelled: true } });
  f.session.clearAgentTimelineSubscription(f.source);
  f.session.updateClientCapabilities({}, f.source);
  const messages = f.targeted.length;
  lookup.release();
  await wait;
  expect(f.targeted).toHaveLength(messages);
  expect(f.activeSubscriptions()).toBe(subscriptions);
  expect(vi.getTimerCount()).toBe(timers);
  expect(f.confirm).not.toHaveBeenCalled();
});

it("actual Session targets validated reads and derives confirmation actor from authenticated context", async () => {
  const f = await fixture(["agent.recovery.*"]);
  await f.send("list");
  expect(f.targeted.at(-1)).toMatchObject({
    source: f.source,
    message: {
      type: "agent.recovery.list.response",
      payload: { requestId: "list", actions: [action] },
    },
  });
  await f.send("models");
  expect(f.targeted.at(-1)?.message).toMatchObject({ payload: { policy: action.policy } });
  await f.send("confirm", { actionId: "operation" });
  expect(f.confirm).toHaveBeenCalledOnce();
  expect(f.confirm.mock.calls[0]?.[2]).toMatchObject({
    actor: { clientId: "authenticated-client", sessionId: f.session.getSessionId() },
  });
  expect(f.targeted.at(-1)?.message).toMatchObject({
    payload: {
      operationId: "operation",
      action: { status: "waiting" },
      restoration: { status: "pending" },
    },
  });
  expect(JSON.stringify(f.targeted)).not.toContain("authenticated-client");
  expect(f.broadcast).toEqual([]);
});

it("actual Session rejects denied, malformed, foreign and detached confirmations before effects", async () => {
  const f = await fixture([]);
  await f.send("confirm", { actionId: "operation" });
  expect(f.targeted.at(-1)?.message).toMatchObject({
    type: "rpc_error",
    payload: { code: "access_denied" },
  });
  expect(f.broadcast).toEqual([]);
  f.session.setScopes(["*"]);
  await f.send("confirm", { actionId: "operation", actor: { clientId: "forged" } });
  await f.send("confirm", { actionId: "foreign" });
  await f.send("confirm", { actionId: "operation", agentId: "foreign" });
  f.session.clearAgentTimelineSubscription(f.source);
  await f.send("confirm", { actionId: "operation" });
  expect(f.confirm).not.toHaveBeenCalled();
});

it("wait and reconcile retain exact unknown operation without minting or confirming", async () => {
  const f = await fixture();
  f.setStatus("unknown");
  await f.send("reconcile", { actionId: "operation" });
  expect(f.targeted.at(-1)?.message).toMatchObject({
    payload: { operationId: "operation", action: { status: "unknown" } },
  });
  await f.send("wait", { actionId: "operation", timeoutMs: 0 });
  expect(f.targeted.at(-1)?.message).toMatchObject({
    payload: { operationId: "operation", waitOutcome: "timed_out", action: { status: "unknown" } },
  });
  expect(f.list).not.toHaveBeenCalled();
  expect(f.confirm).not.toHaveBeenCalled();
});

it("stored unloaded resource exposes durable fixed policy and exact unknown receipt without loading or replay", async () => {
  const f = await fixture();
  f.setStatus("unknown");
  f.unload();
  await f.send("models");
  expect(f.targeted.at(-1)?.message).toMatchObject({
    type: "agent.recovery.models.response",
    payload: { models: [], policy: { modelId: "fixed", source: "recovery-fixed", revision: 2 } },
  });
  await f.send("get", { actionId: "operation" });
  expect(f.targeted.at(-1)?.message).toMatchObject({
    payload: { operationId: "operation", action: { status: "unknown" } },
  });
  expect(f.confirm).not.toHaveBeenCalled();
  expect(f.list).not.toHaveBeenCalled();
});

it("bounded wait uses distinct source correlation and explicit non-mutating cancellation", async () => {
  const f = await fixture();
  vi.useFakeTimers();
  const baselineTimers = vi.getTimerCount();
  const first = f.send("wait", { requestId: "w1", actionId: "operation", timeoutMs: 1000 });
  const second = f.send("wait", { requestId: "w2", actionId: "operation", timeoutMs: 1000 });
  await vi.advanceTimersByTimeAsync(0);
  const other = {};
  f.session.updateClientCapabilities({}, other);
  await f.send("wait.cancel", { actionId: "operation", waitRequestId: "w1" }, other);
  expect(f.targeted.at(-1)?.message).toMatchObject({ payload: { cancelled: false } });
  await f.send("wait.cancel", { actionId: "operation", waitRequestId: "w1" });
  await first;
  expect(
    f.targeted.some(
      ({ message }) =>
        message.type === "agent.recovery.wait.response" &&
        message.payload.requestId === "w1" &&
        message.payload.waitOutcome === "cancelled",
    ),
  ).toBe(true);
  f.remove();
  await vi.advanceTimersByTimeAsync(100);
  await second;
  expect(
    f.targeted.some(
      ({ message }) =>
        message.type === "agent.recovery.wait.response" &&
        message.payload.requestId === "w2" &&
        message.payload.waitOutcome === "deleted",
    ),
  ).toBe(true);
  expect(vi.getTimerCount()).toBe(baselineTimers);
  expect(f.confirm).not.toHaveBeenCalled();
});

it("detaching or closing actual Session releases its bounded wait without replay", async () => {
  const f = await fixture();
  vi.useFakeTimers();
  const baseline = vi.getTimerCount();
  const wait = f.send("wait", { actionId: "operation", timeoutMs: 30_000 });
  await vi.advanceTimersByTimeAsync(0);
  f.session.clearAgentTimelineSubscription(f.source);
  await wait;
  expect(vi.getTimerCount()).toBe(baseline);
  const other = {};
  f.session.updateClientCapabilities({}, other);
  const closed = f.send("wait", { actionId: "operation", timeoutMs: 30_000 }, other);
  await vi.advanceTimersByTimeAsync(0);
  await f.session.cleanup();
  await closed;
  expect(vi.getTimerCount()).toBe(baseline);
});

it("observed terminal operation cleans timers and subscription and remains the same receipt", async () => {
  const f = await fixture();
  vi.useFakeTimers();
  const baseline = vi.getTimerCount();
  const unsubscribe = vi.fn();
  f.subscribe.mockImplementation(() => unsubscribe);
  const wait = f.send("wait", { actionId: "operation", timeoutMs: 30_000 });
  await vi.advanceTimersByTimeAsync(0);
  f.setStatus("error");
  await vi.advanceTimersByTimeAsync(100);
  await wait;
  expect(f.targeted.at(-1)?.message).toMatchObject({
    payload: { operationId: "operation", action: { status: "error" }, waitOutcome: "observed" },
  });
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(baseline);
});

it("queued confirmation rechecks live Session authorization before committing any effect", async () => {
  const f = await fixture();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const effect = vi.fn();
  f.confirm.mockImplementation(async (_agentId, _actionId, context) => {
    await gate;
    context.assertAuthorized();
    effect();
    return action as never;
  });
  const pending = f.send("confirm", { actionId: "operation" });
  await vi.waitFor(() => expect(f.confirm).toHaveBeenCalledOnce());
  f.session.setScopes([]);
  release();
  await pending;
  expect(effect).not.toHaveBeenCalled();
  expect(f.targeted.at(-1)?.message).toMatchObject({
    type: "rpc_error",
    payload: { requestId: "confirm", error: "Recovery request rejected" },
  });
});

function controlledResourceLookup(f: Awaited<ReturnType<typeof fixture>>) {
  type Resource = Awaited<ReturnType<typeof f.storedGet>>;
  let release!: (resource: Resource) => void;
  let reject!: (error: Error) => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<Resource>((resolve, fail) => {
    release = resolve;
    reject = fail;
  });
  f.storedGet.mockImplementation(() => {
    entered();
    return gate;
  });
  closes.push(async () => release(undefined));
  return { started, release, reject };
}

function waitMessages(f: Awaited<ReturnType<typeof fixture>>, requestId = "wait") {
  return f.targeted.filter(
    ({ message }) =>
      "payload" in message &&
      "requestId" in message.payload &&
      message.payload.requestId === requestId,
  );
}

it.each([0, 10])(
  "pending deadline %sms settles hung admission and frees its correlation",
  async (timeoutMs) => {
    const f = await fixture();
    f.unload();
    const lookup = controlledResourceLookup(f);
    vi.useFakeTimers();
    const timers = vi.getTimerCount();
    const subscriptions = f.activeSubscriptions();
    const allocations = f.subscribe.mock.calls.length;
    let settled = false;
    const wait = f.send("wait", { actionId: "operation", timeoutMs }).then(() => {
      settled = true;
      return settled;
    });
    await lookup.started;
    await vi.advanceTimersByTimeAsync(timeoutMs);
    expect(settled).toBe(true);
    await wait;
    expect(waitMessages(f)).toEqual([
      {
        source: f.source,
        message: {
          type: "rpc_error",
          payload: {
            requestId: "wait",
            requestType: "agent.recovery.wait.request",
            code: "handler_error",
            error: "Recovery request rejected",
          },
        },
      },
    ]);
    expect(f.activeSubscriptions()).toBe(subscriptions);
    expect(f.subscribe).toHaveBeenCalledTimes(allocations);
    expect(vi.getTimerCount()).toBe(timers);
    await f.send("wait.cancel", { actionId: "operation", waitRequestId: "wait" });
    expect(f.targeted.at(-1)?.message).toMatchObject({ payload: { cancelled: false } });
    const replacement = f.send("wait", { actionId: "operation", timeoutMs: 10 });
    await vi.advanceTimersByTimeAsync(10);
    await replacement;
    expect(f.storedGet).toHaveBeenCalledTimes(2);
    expect(waitMessages(f)).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(timers);
    expect(f.list).not.toHaveBeenCalled();
    expect(f.confirm).not.toHaveBeenCalled();
    expect(f.broadcast).toEqual([]);
  },
);

it.each(["present", "missing", "error"] as const)(
  "late %s admission after deadline never acquires resources or sends another completion",
  async (outcome) => {
    const f = await fixture();
    f.unload();
    const lookup = controlledResourceLookup(f);
    vi.useFakeTimers();
    const timers = vi.getTimerCount();
    const allocations = f.subscribe.mock.calls.length;
    const subscriptions = f.activeSubscriptions();
    let settled = false;
    const wait = f.send("wait", { actionId: "operation", timeoutMs: 10 }).then(() => {
      settled = true;
      return settled;
    });
    await lookup.started;
    await vi.advanceTimersByTimeAsync(10);
    expect(settled).toBe(true);
    await wait;
    const messages = [...f.targeted];
    if (outcome === "error") lookup.reject(new Error("private storage failure"));
    else lookup.release(outcome === "present" ? ({ id: "a" } as never) : undefined);
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.targeted).toEqual(messages);
    expect(f.subscribe).toHaveBeenCalledTimes(allocations);
    expect(f.activeSubscriptions()).toBe(subscriptions);
    expect(vi.getTimerCount()).toBe(timers);
    expect(f.list).not.toHaveBeenCalled();
    expect(f.confirm).not.toHaveBeenCalled();
    expect(f.broadcast).toEqual([]);
  },
);

it("admission consumes the same finite deadline as active observation", async () => {
  const f = await fixture();
  f.unload();
  const lookup = controlledResourceLookup(f);
  vi.useFakeTimers();
  const timers = vi.getTimerCount();
  const subscriptions = f.activeSubscriptions();
  let settled = false;
  const wait = f.send("wait", { actionId: "operation", timeoutMs: 50 }).then(() => {
    settled = true;
    return settled;
  });
  await lookup.started;
  await vi.advanceTimersByTimeAsync(40);
  expect(settled).toBe(false);
  lookup.release({ id: "a" } as never);
  await vi.advanceTimersByTimeAsync(0);
  expect(f.activeSubscriptions()).toBe(subscriptions + 1);
  expect(vi.getTimerCount()).toBe(timers + 2);
  await vi.advanceTimersByTimeAsync(9);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(settled).toBe(true);
  await wait;
  expect(waitMessages(f)).toHaveLength(1);
  expect(f.targeted.at(-1)?.message).toMatchObject({
    type: "agent.recovery.wait.response",
    payload: { requestId: "wait", operationId: "operation", waitOutcome: "timed_out" },
  });
  expect(f.activeSubscriptions()).toBe(subscriptions);
  expect(vi.getTimerCount()).toBe(timers);
  expect(f.confirm).not.toHaveBeenCalled();
});

it.each([
  ["detach-rebind", "present"],
  ["detach-rebind", "missing"],
  ["detach-rebind", "error"],
  ["binding-replacement", "present"],
  ["binding-replacement", "missing"],
  ["binding-replacement", "error"],
] as const)("%s fences cancelled pending %s admission", async (change, outcome) => {
  const f = await fixture();
  f.unload();
  const lookup = controlledResourceLookup(f);
  vi.useFakeTimers();
  const timers = vi.getTimerCount();
  const allocations = f.subscribe.mock.calls.length;
  const subscriptions = f.activeSubscriptions();
  const wait = f.send("wait", { actionId: "operation", timeoutMs: 100 });
  await lookup.started;
  await f.send("wait.cancel", { actionId: "operation", waitRequestId: "wait" });
  expect(f.targeted.at(-1)?.message).toMatchObject({ payload: { cancelled: true } });
  if (change === "detach-rebind") f.session.clearAgentTimelineSubscription(f.source);
  f.session.updateClientCapabilities({}, f.source);
  const messages = [...f.targeted];
  if (outcome === "error") lookup.reject(new Error("private storage failure"));
  else lookup.release(outcome === "present" ? ({ id: "a" } as never) : undefined);
  await wait;
  await vi.advanceTimersByTimeAsync(100);
  expect(f.targeted).toEqual(messages);
  expect(f.subscribe).toHaveBeenCalledTimes(allocations);
  expect(f.activeSubscriptions()).toBe(subscriptions);
  expect(vi.getTimerCount()).toBe(timers);
  expect(f.confirm).not.toHaveBeenCalled();
  expect(f.broadcast).toEqual([]);
});

it.each(["detach-rebind", "binding-replacement", "revoked-scope", "cancelled"] as const)(
  "pending deadline after %s settles with only the current source's safe correlated error",
  async (change) => {
    const f = await fixture();
    f.unload();
    const lookup = controlledResourceLookup(f);
    vi.useFakeTimers();
    const timers = vi.getTimerCount();
    const subscriptions = f.activeSubscriptions();
    const allocations = f.subscribe.mock.calls.length;
    let settled = false;
    const wait = f.send("wait", { actionId: "operation", timeoutMs: 10 }).then(() => {
      settled = true;
      return settled;
    });
    await lookup.started;
    if (change === "detach-rebind" || change === "cancelled") {
      await f.send("wait.cancel", { actionId: "operation", waitRequestId: "wait" });
      expect(f.targeted.at(-1)?.message).toMatchObject({ payload: { cancelled: true } });
    }
    if (change === "detach-rebind") f.session.clearAgentTimelineSubscription(f.source);
    if (change === "detach-rebind" || change === "binding-replacement")
      f.session.updateClientCapabilities({}, f.source);
    if (change === "revoked-scope") f.session.setScopes([]);
    const messages = f.targeted.length;
    await vi.advanceTimersByTimeAsync(10);
    expect(settled).toBe(true);
    await wait;
    const late = f.targeted.slice(messages);
    if (change === "revoked-scope")
      expect(late).toEqual([
        {
          source: f.source,
          message: {
            type: "rpc_error",
            payload: {
              requestId: "wait",
              requestType: "agent.recovery.wait.request",
              code: "handler_error",
              error: "Recovery request rejected",
            },
          },
        },
      ]);
    else expect(late).toEqual([]);
    expect(f.subscribe).toHaveBeenCalledTimes(allocations);
    expect(f.activeSubscriptions()).toBe(subscriptions);
    expect(vi.getTimerCount()).toBe(timers);
    lookup.reject(new Error("abandoned admission"));
    await vi.advanceTimersByTimeAsync(0);
    if (change === "cancelled")
      expect(f.targeted.slice(messages)).toEqual([
        {
          source: f.source,
          message: {
            type: "rpc_error",
            payload: {
              requestId: "wait",
              requestType: "agent.recovery.wait.request",
              code: "handler_error",
              error: "Recovery request rejected",
            },
          },
        },
      ]);
    else expect(f.targeted.slice(messages)).toEqual(late);
    expect(f.confirm).not.toHaveBeenCalled();
  },
);

it.each([false, true])(
  "current source keeps a safe admission IO error with pending cancellation %s",
  async (cancel) => {
    const f = await fixture();
    f.unload();
    const lookup = controlledResourceLookup(f);
    vi.useFakeTimers();
    const timers = vi.getTimerCount();
    const subscriptions = f.activeSubscriptions();
    const allocations = f.subscribe.mock.calls.length;
    const wait = f.send("wait", { actionId: "operation", timeoutMs: 100 });
    await lookup.started;
    if (cancel) await f.send("wait.cancel", { actionId: "operation", waitRequestId: "wait" });
    lookup.reject(new Error("private storage failure"));
    await wait;
    await vi.advanceTimersByTimeAsync(0);
    expect(waitMessages(f)).toHaveLength(1);
    expect(f.targeted.at(-1)?.message).toMatchObject({
      type: "rpc_error",
      payload: { requestId: "wait", error: "Recovery request rejected" },
    });
    expect(JSON.stringify(f.targeted)).not.toContain("private storage failure");
    expect(f.subscribe).toHaveBeenCalledTimes(allocations);
    expect(f.activeSubscriptions()).toBe(subscriptions);
    expect(vi.getTimerCount()).toBe(timers);
    expect(f.confirm).not.toHaveBeenCalled();
  },
);

it.each(["missing", "error", "revoked-scope", "binding-replacement"] as const)(
  "active observation %s cleans resources and preserves current-source error semantics",
  async (change) => {
    const f = await fixture();
    vi.useFakeTimers();
    const timers = vi.getTimerCount();
    const subscriptions = f.activeSubscriptions();
    const wait = f.send("wait", { actionId: "operation", timeoutMs: 500 });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.activeSubscriptions()).toBe(subscriptions + 1);
    f.remove();
    const lookup = controlledResourceLookup(f);
    await vi.advanceTimersByTimeAsync(100);
    await lookup.started;
    if (change === "revoked-scope") f.session.setScopes([]);
    if (change === "binding-replacement") f.session.updateClientCapabilities({}, f.source);
    if (change === "error") lookup.reject(new Error("private storage failure"));
    else lookup.release(change === "missing" ? undefined : ({ id: "a" } as never));
    await vi.advanceTimersByTimeAsync(0);
    expect(f.activeSubscriptions()).toBe(subscriptions);
    expect(vi.getTimerCount()).toBe(timers);
    await wait;
    if (change === "missing")
      expect(f.targeted.at(-1)?.message).toMatchObject({
        type: "agent.recovery.wait.response",
        payload: { requestId: "wait", waitOutcome: "deleted" },
      });
    else if (change === "binding-replacement") expect(waitMessages(f)).toEqual([]);
    else
      expect(f.targeted.at(-1)?.message).toMatchObject({
        type: "rpc_error",
        payload: { requestId: "wait", error: "Recovery request rejected" },
      });
    expect(f.confirm).not.toHaveBeenCalled();
    expect(f.list).not.toHaveBeenCalled();
    expect(f.broadcast).toEqual([]);
  },
);

it.each(["cancel", "detach", "stop", "cancel-detach", "cancel-stop"] as const)(
  "hung admission %s settles and releases owned resources before storage release",
  async (ending) => {
    const f = await fixture();
    f.unload();
    const lookup = controlledResourceLookup(f);
    vi.useFakeTimers();
    const timers = vi.getTimerCount();
    const subscriptions = f.activeSubscriptions();
    const allocations = f.subscribe.mock.calls.length;
    let settled = false;
    const wait = f.send("wait", { actionId: "operation", timeoutMs: 30_000 }).then(() => {
      settled = true;
      return settled;
    });
    await lookup.started;
    expect(vi.getTimerCount()).toBe(timers + 1);
    if (ending.startsWith("cancel")) {
      await f.send("wait.cancel", { actionId: "operation", waitRequestId: "wait" });
      expect(f.targeted.at(-1)?.message).toMatchObject({ payload: { cancelled: true } });
    }
    if (ending.includes("detach")) f.session.clearAgentTimelineSubscription(f.source);
    if (ending.includes("stop")) await f.session.cleanup();
    const remainingSubscriptions = ending.includes("stop") ? 0 : subscriptions;
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(true);
    await wait;
    expect(vi.getTimerCount()).toBe(timers);
    expect(f.activeSubscriptions()).toBe(remainingSubscriptions);
    expect(f.subscribe).toHaveBeenCalledTimes(allocations);
    expect(f.getAction).not.toHaveBeenCalled();
    expect(f.getRestoration).not.toHaveBeenCalled();
    expect(waitMessages(f)).toEqual([]);
    const messages = [...f.targeted];
    lookup.reject(new Error("private abandoned storage failure"));
    await vi.advanceTimersByTimeAsync(30_000);
    if (ending === "cancel")
      expect(waitMessages(f)).toEqual([
        {
          source: f.source,
          message: {
            type: "rpc_error",
            payload: {
              requestId: "wait",
              requestType: "agent.recovery.wait.request",
              code: "handler_error",
              error: "Recovery request rejected",
            },
          },
        },
      ]);
    else expect(f.targeted).toEqual(messages);
    expect(vi.getTimerCount()).toBe(timers);
    expect(f.activeSubscriptions()).toBe(remainingSubscriptions);
    expect(f.subscribe).toHaveBeenCalledTimes(allocations);
    expect(f.getAction).not.toHaveBeenCalled();
    expect(f.getRestoration).not.toHaveBeenCalled();
    expect(f.confirm).not.toHaveBeenCalled();
    expect(f.broadcast).toEqual([]);
  },
);

it("192 sequential hung cancellations retain no owned timers and free live capacity", async () => {
  const f = await fixture();
  f.unload();
  const lookup = controlledResourceLookup(f);
  vi.useFakeTimers();
  const timers = vi.getTimerCount();
  const allocations = f.subscribe.mock.calls.length;
  const subscriptions = f.activeSubscriptions();
  for (let i = 0; i < 192; i++) {
    const requestId = `cancelled-${i}`;
    let settled = false;
    const wait = f
      .send("wait", { requestId, actionId: "operation", timeoutMs: 30_000 })
      .then(() => {
        settled = true;
        return settled;
      });
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(timers + 1);
    expect(f.storedGet).toHaveBeenCalledTimes(i + 1);
    await f.send("wait.cancel", { actionId: "operation", waitRequestId: requestId });
    expect(f.targeted.at(-1)?.message).toMatchObject({ payload: { cancelled: true } });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(true);
    await wait;
    expect(vi.getTimerCount()).toBe(timers);
    expect(f.activeSubscriptions()).toBe(subscriptions);
    expect(f.subscribe).toHaveBeenCalledTimes(allocations);
    expect(waitMessages(f, requestId)).toEqual([]);
  }
  expect(f.getAction).not.toHaveBeenCalled();
  expect(f.getRestoration).not.toHaveBeenCalled();
  const fresh = f.send("wait", { requestId: "fresh", actionId: "operation", timeoutMs: 30_000 });
  await vi.advanceTimersByTimeAsync(0);
  expect(f.storedGet).toHaveBeenCalledTimes(193);
  expect(vi.getTimerCount()).toBe(timers + 1);
  f.session.clearAgentTimelineSubscription(f.source);
  await fresh;
  lookup.reject(new Error("abandoned storage failure"));
  await vi.advanceTimersByTimeAsync(30_000);
  expect(vi.getTimerCount()).toBe(timers);
  expect(f.activeSubscriptions()).toBe(subscriptions);
  expect(f.subscribe).toHaveBeenCalledTimes(allocations);
  expect(f.targeted.filter(({ message }) => message.type === "rpc_error")).toEqual([]);
  expect(f.getAction).not.toHaveBeenCalled();
  expect(f.getRestoration).not.toHaveBeenCalled();
  expect(f.confirm).not.toHaveBeenCalled();
});

it.each(["present", "missing", "error"] as const)(
  "late cancelled %s lookup cannot complete a fresh same-correlation wait",
  async (outcome) => {
    const f = await fixture();
    f.unload();
    const oldLookup = controlledResourceLookup(f);
    vi.useFakeTimers();
    const timers = vi.getTimerCount();
    const subscriptions = f.activeSubscriptions();
    const oldWait = f.send("wait", { actionId: "operation", timeoutMs: 30_000 });
    await oldLookup.started;
    await f.send("wait.cancel", { actionId: "operation", waitRequestId: "wait" });
    const freshLookup = controlledResourceLookup(f);
    let freshSettled = false;
    const freshWait = f.send("wait", { actionId: "operation", timeoutMs: 30_000 }).then(() => {
      freshSettled = true;
      return freshSettled;
    });
    await freshLookup.started;
    const messages = [...f.targeted];
    if (outcome === "error") oldLookup.reject(new Error("private old storage failure"));
    else oldLookup.release(outcome === "present" ? ({ id: "a" } as never) : undefined);
    await vi.advanceTimersByTimeAsync(0);
    await oldWait;
    expect(f.targeted).toEqual(messages);
    expect(freshSettled).toBe(false);
    expect(vi.getTimerCount()).toBe(timers + 1);
    expect(f.activeSubscriptions()).toBe(subscriptions);
    expect(f.getAction).not.toHaveBeenCalled();
    expect(f.getRestoration).not.toHaveBeenCalled();
    freshLookup.release({ id: "a" } as never);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.activeSubscriptions()).toBe(subscriptions + 1);
    expect(vi.getTimerCount()).toBe(timers + 2);
    await f.send("wait.cancel", { actionId: "operation", waitRequestId: "wait" });
    await freshWait;
    expect(waitMessages(f)).toHaveLength(1);
    expect(waitMessages(f)[0]?.message).toMatchObject({
      type: "agent.recovery.wait.response",
      payload: { waitOutcome: "cancelled" },
    });
    expect(vi.getTimerCount()).toBe(timers);
    expect(f.activeSubscriptions()).toBe(subscriptions);
    expect(f.confirm).not.toHaveBeenCalled();
  },
);

it("cancelled late present admission reauthorizes before reading its compatibility receipt", async () => {
  const f = await fixture();
  f.unload();
  const lookup = controlledResourceLookup(f);
  vi.useFakeTimers();
  const timers = vi.getTimerCount();
  const allocations = f.subscribe.mock.calls.length;
  let settled = false;
  const wait = f.send("wait", { actionId: "operation", timeoutMs: 30_000 }).then(() => {
    settled = true;
    return settled;
  });
  await lookup.started;
  await f.send("wait.cancel", { actionId: "operation", waitRequestId: "wait" });
  await vi.advanceTimersByTimeAsync(0);
  expect(settled).toBe(true);
  await wait;
  expect(vi.getTimerCount()).toBe(timers);
  expect(f.getAction).not.toHaveBeenCalled();
  expect(f.getRestoration).not.toHaveBeenCalled();
  f.session.setScopes([]);
  lookup.release({ id: "a" } as never);
  await vi.advanceTimersByTimeAsync(0);
  expect(waitMessages(f)).toHaveLength(1);
  expect(waitMessages(f)[0]?.message).toMatchObject({
    type: "rpc_error",
    payload: { error: "Recovery request rejected" },
  });
  expect(f.getAction).not.toHaveBeenCalled();
  expect(f.getRestoration).not.toHaveBeenCalled();
  expect(f.subscribe).toHaveBeenCalledTimes(allocations);
  expect(vi.getTimerCount()).toBe(timers);
});
