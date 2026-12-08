import { afterEach, expect, it, vi } from "vitest";
import { DaemonClient, type DaemonTransport } from "./daemon-client.js";
import { ConfirmedRecoveryRpcClient } from "./confirmed-recovery-rpc-client.js";
import type { FeatureRpcRequest } from "./daemon-resource-rpc-client.js";

const clients: DaemonClient[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  vi.useRealTimers();
});
async function connect(features?: { confirmedRecovery: boolean }) {
  const sent: Array<Record<string, unknown>> = [];
  let receive!: (data: unknown) => void;
  let open!: () => void;
  let disconnect!: () => void;
  const transport: DaemonTransport = {
    send: (data) => {
      if (typeof data !== "string") return;
      const frame = JSON.parse(data);
      if (frame.type === "ping") receive(JSON.stringify({ type: "pong" }));
      if (frame.type === "session") sent.push(frame.message);
    },
    close: () => {},
    onMessage: (fn) => {
      receive = fn;
      return () => {};
    },
    onOpen: (fn) => {
      open = fn;
      return () => {};
    },
    onClose: (fn) => {
      disconnect = () => fn({ code: 1006 });
      return () => {};
    },
    onError: () => () => {},
  };
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "r2c",
    reconnect: { enabled: false },
    transportFactory: () => transport,
  });
  clients.push(client);
  const ready = client.connect();
  open();
  const respond = (message: unknown) => receive(JSON.stringify({ type: "session", message }));
  respond({
    type: "status",
    payload: {
      status: "server_info",
      serverId: "host",
      hostname: null,
      version: null,
      ...(features ? { features } : {}),
    },
  });
  await ready;
  sent.length = 0;
  return { client, sent, respond, disconnect };
}
const payload = (requestId: string, operationId = "operation") => ({
  requestId,
  agentId: "a",
  operationId,
  action: null,
  restoration: null,
});
it("actual client gates only recovery on absent or false optional capability", async () => {
  for (const features of [undefined, { confirmedRecovery: false }]) {
    const f = await connect(features);
    expect(f.client.supportsConfirmedRecovery()).toBe(false);
    await expect(f.client.listAgentRecoveryActions("a")).rejects.toThrow("confirmedRecovery");
    expect(f.sent).toEqual([]);
  }
});
it("actual client correlates concurrent operations and normalizes compatible absent fields", async () => {
  const f = await connect({ confirmedRecovery: true });
  const first = f.client.getAgentRecoveryAction("a", "one", { requestId: "r1" });
  const second = f.client.reconcileAgentRecoveryAction("a", "two", { requestId: "r2" });
  expect(f.sent).toHaveLength(2);
  f.respond({ type: "agent.recovery.get.response", payload: payload("unrelated", "one") });
  f.respond({ type: "agent.recovery.reconcile.response", payload: payload("r2", "two") });
  f.respond({
    type: "agent.recovery.get.response",
    payload: { requestId: "r1", agentId: "a", action: null },
  });
  await expect(first).resolves.toEqual(payload("r1", "one"));
  await expect(second).resolves.toEqual(payload("r2", "two"));
  expect(f.sent.map((message) => message.type)).toEqual([
    "agent.recovery.get.request",
    "agent.recovery.reconcile.request",
  ]);
});
it("actual client rejects invalid arguments and correlated daemon errors without auto confirm", async () => {
  const f = await connect({ confirmedRecovery: true });
  await expect(f.client.confirmAgentRecoveryAction("a", "")).rejects.toThrow();
  expect(f.sent).toEqual([]);
  const denied = f.client.confirmAgentRecoveryAction("a", "operation", { requestId: "denied" });
  f.respond({
    type: "rpc_error",
    payload: {
      requestId: "denied",
      requestType: "agent.recovery.confirm.request",
      code: "access_denied",
      error: "not authorized",
    },
  });
  await expect(denied).rejects.toMatchObject({ code: "access_denied" });
  expect(f.sent).toHaveLength(1);
});
it("abort cancels the shared waiter and explicitly cancels only its server wait", async () => {
  const f = await connect({ confirmedRecovery: true });
  const abort = new AbortController();
  const waiting = f.client.waitForAgentRecoveryAction("a", "operation", {
    requestId: "wait-one",
    timeoutMs: 30_000,
    signal: abort.signal,
  });
  const failed = expect(waiting).rejects.toThrow("cancelled");
  abort.abort(new Error("cancelled"));
  await vi.waitFor(() => expect(f.sent).toHaveLength(2));
  expect(f.sent[1]).toMatchObject({
    type: "agent.recovery.wait.cancel.request",
    agentId: "a",
    actionId: "operation",
    waitRequestId: "wait-one",
  });
  f.respond({
    type: "agent.recovery.wait.cancel.response",
    payload: {
      requestId: f.sent[1]!.requestId,
      agentId: "a",
      waitRequestId: "wait-one",
      cancelled: true,
    },
  });
  await failed;
  expect((f.client as unknown as { waiters: Set<unknown> }).waiters.size).toBe(0);
});
it("timeout explicitly cancels waiting; terminal response and disconnect leave no shared waiter", async () => {
  const f = await connect({ confirmedRecovery: true });
  vi.useFakeTimers();
  const wait = f.client.waitForAgentRecoveryAction("a", "operation", {
    requestId: "timeout",
    timeoutMs: 1000,
    timeout: 10,
  });
  const failed = expect(wait).rejects.toThrow("Timeout");
  await vi.advanceTimersByTimeAsync(10);
  expect(f.sent[1]?.type).toBe("agent.recovery.wait.cancel.request");
  f.respond({
    type: "agent.recovery.wait.cancel.response",
    payload: {
      requestId: f.sent[1]!.requestId,
      agentId: "a",
      waitRequestId: "timeout",
      cancelled: true,
    },
  });
  await failed;
  const terminal = f.client.waitForAgentRecoveryAction("a", "operation", { requestId: "done" });
  f.respond({
    type: "agent.recovery.wait.response",
    payload: { ...payload("done"), waitOutcome: "observed" },
  });
  await expect(terminal).resolves.toMatchObject({
    operationId: "operation",
    waitOutcome: "observed",
  });
  const disconnected = f.client.waitForAgentRecoveryAction("a", "operation", {
    requestId: "closed",
  });
  const closed = expect(disconnected).rejects.toThrow();
  f.disconnect();
  await closed;
  expect((f.client as unknown as { waiters: Set<unknown> }).waiters.size).toBe(0);
});

type SentRequest = Parameters<FeatureRpcRequest>[0];
function featureClient(
  response: (request: SentRequest) => Promise<unknown>,
  options: {
    supported?: boolean;
    connected?: boolean;
    cancel?: (request: SentRequest) => Promise<unknown>;
  } = {},
) {
  const sent: SentRequest[] = [];
  const client = new ConfirmedRecoveryRpcClient(
    async (request) => {
      sent.push(request);
      if (request.message.type === "agent.recovery.wait.cancel.request") {
        if (options.cancel) return options.cancel(request);
        return {
          requestId: request.requestId,
          agentId: request.message.agentId,
          waitRequestId: request.message.waitRequestId,
          cancelled: true,
        };
      }
      return response(request);
    },
    () => options.supported ?? true,
    () => options.connected ?? true,
  );
  return { client, sent };
}
function expectExactCancel(sent: SentRequest[], waitRequestId = "post-send-wait") {
  expect(sent).toHaveLength(2);
  const requestId = sent[1]!.requestId;
  expect(requestId).toEqual(expect.any(String));
  expect(requestId).not.toBe(waitRequestId);
  expect(sent[1]).toEqual({
    requestId,
    message: {
      type: "agent.recovery.wait.cancel.request",
      requestId,
      agentId: "a",
      actionId: "operation",
      waitRequestId,
    },
    responseType: "agent.recovery.wait.cancel.response",
    timeout: 1000,
    signal: undefined,
  });
}
const offeredAction = {
  actionId: "operation",
  agentId: "a",
  runtimeGeneration: "generation",
  turnId: "turn",
  pendingToken: "pending",
  requestVersion: "version",
  kind: "wait",
  modelId: null,
  policy: { modelId: null, source: "config", revision: 0 },
  expiresAt: 1000,
  status: "offered",
};
const invalidWaitResponses = [
  {
    name: "schema-invalid",
    fields: { waitOutcome: "invalid" },
    error: /Invalid/,
  },
  {
    name: "wrong-agent",
    fields: { agentId: "foreign-agent" },
    error: /correlation mismatch/,
  },
  {
    name: "wrong-action",
    fields: { action: { ...offeredAction, actionId: "foreign-action" } },
    error: /operation identity mismatch/,
  },
  {
    name: "wrong-operation",
    fields: { operationId: "foreign-operation" },
    error: /operation identity mismatch/,
  },
  {
    name: "wrong-request",
    fields: { requestId: "foreign-request" },
    error: /correlation mismatch/,
  },
];
it.each(invalidWaitResponses)(
  "post-send $name wait failure cancels exactly the original wait",
  async ({ fields, error }) => {
    const f = featureClient(async (request) => ({
      ...payload(request.requestId!),
      waitOutcome: "observed",
      ...fields,
    }));
    await expect(
      f.client.wait("a", "operation", { requestId: "post-send-wait", timeoutMs: 25 }),
    ).rejects.toThrow(error);
    expect(f.sent[0]).toEqual({
      requestId: "post-send-wait",
      message: {
        type: "agent.recovery.wait.request",
        requestId: "post-send-wait",
        agentId: "a",
        actionId: "operation",
        timeoutMs: 25,
      },
      responseType: "agent.recovery.wait.response",
      timeout: 5025,
      signal: undefined,
    });
    expectExactCancel(f.sent);
  },
);
it.each(["send-error", "schema-invalid", "wrong-agent"])(
  "cancel %s never recurses or replaces the original post-send error",
  async (failure) => {
    const original = new Error("original outbound read failure");
    const f = featureClient(
      async (request) => ({
        ...payload(request.requestId!),
        get action() {
          throw original;
        },
      }),
      {
        cancel: async (request) => {
          if (failure === "send-error") throw new Error("cancel send failed");
          if (failure === "schema-invalid") return {};
          return {
            requestId: request.requestId,
            agentId: "foreign-agent",
            waitRequestId: "post-send-wait",
            cancelled: true,
          };
        },
      },
    );
    await expect(f.client.wait("a", "operation", { requestId: "post-send-wait" })).rejects.toBe(
      original,
    );
    expectExactCancel(f.sent);
  },
);
it("send rejection preserves the original error and cancels without inheriting an aborted signal", async () => {
  const original = new Error("original send failure");
  const abort = new AbortController();
  const f = featureClient(
    async () => {
      abort.abort(original);
      throw original;
    },
    {
      cancel: async () => {
        throw new Error("cancel failure");
      },
    },
  );
  await expect(
    f.client.wait("a", "operation", {
      requestId: "post-send-wait",
      signal: abort.signal,
      timeout: 7,
    }),
  ).rejects.toBe(original);
  expect(f.sent[0]!.signal).toBe(abort.signal);
  expect(f.sent[0]!.timeout).toBe(7);
  expect(abort.signal.aborted).toBe(true);
  expectExactCancel(f.sent);
});
it("actual transport bounds post-send cancellation to 1000ms without retry", async () => {
  const f = await connect({ confirmedRecovery: true });
  vi.useFakeTimers();
  const waiting = f.client.waitForAgentRecoveryAction("a", "operation", {
    requestId: "post-send-wait",
  });
  let settled = false;
  const failure = waiting.catch((error: unknown) => {
    settled = true;
    return error;
  });
  f.respond({
    type: "agent.recovery.wait.response",
    payload: payload("post-send-wait", "foreign-operation"),
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(f.sent).toHaveLength(2);
  expect(f.sent[1]).toEqual({
    type: "agent.recovery.wait.cancel.request",
    requestId: expect.any(String),
    agentId: "a",
    actionId: "operation",
    waitRequestId: "post-send-wait",
  });
  await vi.advanceTimersByTimeAsync(999);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await failure).toMatchObject({ message: "Recovery operation identity mismatch" });
  expect(settled).toBe(true);
  expect(f.sent).toHaveLength(2);
});
it.each(["observed", "timed_out", "cancelled", "deleted", undefined])(
  "successful %s wait never cancels",
  async (waitOutcome) => {
    const f = featureClient(async (request) => ({
      requestId: request.requestId,
      agentId: "a",
      action: null,
      ...(waitOutcome ? { waitOutcome } : {}),
    }));
    await expect(f.client.wait("a", "operation", { requestId: "post-send-wait" })).resolves.toEqual(
      {
        ...payload("post-send-wait"),
        ...(waitOutcome ? { waitOutcome } : {}),
      },
    );
    expect(f.sent).toHaveLength(1);
  },
);
it.each(["list", "get", "models", "confirm", "reconcile"] as const)(
  "non-wait %s failures never cancel",
  async (operation) => {
    for (const failure of ["send", "schema", "identity"]) {
      const original = new Error("non-wait send failure");
      const f = featureClient(async (request) => {
        if (failure === "send") throw original;
        if (failure === "schema") return {};
        const common = { requestId: request.requestId, agentId: "foreign-agent" };
        if (operation === "list") return { ...common, actions: [] };
        if (operation === "models") return { ...common, models: [], policy: null };
        return { ...common, action: null };
      });
      const result =
        operation === "list" || operation === "models"
          ? f.client[operation]("a")
          : f.client[operation]("a", "operation");
      if (failure === "send") await expect(result).rejects.toBe(original);
      else await expect(result).rejects.toThrow();
      expect(f.sent).toHaveLength(1);
      expect(f.sent[0]!.message.type).toBe(`agent.recovery.${operation}.request`);
    }
  },
);
it.each(invalidWaitResponses)(
  "disconnected post-send $name wait failure never cancels",
  async ({ fields, error }) => {
    const f = featureClient(async (request) => ({ ...payload(request.requestId!), ...fields }), {
      connected: false,
    });
    await expect(f.client.wait("a", "operation", { requestId: "post-send-wait" })).rejects.toThrow(
      error,
    );
    expect(f.sent).toHaveLength(1);
  },
);
it("disconnected send failure preserves the original error without cancellation", async () => {
  const original = new Error("connection lost");
  const f = featureClient(
    async () => {
      throw original;
    },
    { connected: false },
  );
  await expect(f.client.wait("a", "operation")).rejects.toBe(original);
  expect(f.sent).toHaveLength(1);
});
it("pre-send invalid, unsupported and already-aborted waits emit nothing", async () => {
  const f = featureClient(async () => {
    throw new Error("must not send");
  });
  await expect(f.client.wait("", "operation")).rejects.toThrow();
  await expect(f.client.wait("a", "")).rejects.toThrow();
  await expect(f.client.wait("a", "operation", { requestId: "" })).rejects.toThrow();
  for (const timeout of [0, -1, NaN, Infinity]) {
    await expect(f.client.wait("a", "operation", { timeout })).rejects.toThrow();
  }
  for (const timeoutMs of [-1, 0.5, 30_001, NaN, Infinity]) {
    await expect(f.client.wait("a", "operation", { timeoutMs })).rejects.toThrow();
  }
  const original = new Error("already aborted");
  const abort = new AbortController();
  abort.abort(original);
  await expect(f.client.wait("a", "operation", { signal: abort.signal })).rejects.toBe(original);
  expect(f.sent).toEqual([]);
  const unsupported = featureClient(async () => ({}), { supported: false });
  await expect(unsupported.client.wait("a", "operation")).rejects.toThrow("confirmedRecovery");
  expect(unsupported.sent).toEqual([]);
});
it("actual transport success and disconnect never add a cancellation request", async () => {
  const f = await connect({ confirmedRecovery: true });
  const successful = f.client.waitForAgentRecoveryAction("a", "operation", {
    requestId: "success",
  });
  f.respond({ type: "agent.recovery.wait.response", payload: payload("success") });
  await expect(successful).resolves.toEqual(payload("success"));
  expect(f.sent).toHaveLength(1);
  const disconnected = f.client.waitForAgentRecoveryAction("a", "operation", {
    requestId: "disconnect",
  });
  const failure = expect(disconnected).rejects.toThrow();
  f.disconnect();
  await failure;
  expect(f.sent.map((request) => request.type)).toEqual([
    "agent.recovery.wait.request",
    "agent.recovery.wait.request",
  ]);
});
