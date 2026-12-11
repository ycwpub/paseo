import { afterEach, expect, test, vi } from "vitest";
import { DaemonClient, type DaemonTransport } from "./daemon-client.js";
import { openWecomOnboarding } from "../../app/src/screens/settings/channels/wecom-onboarding-model.js";

const clients: DaemonClient[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  vi.useRealTimers();
});

async function connect(supported = true) {
  const sent: Record<string, unknown>[] = [];
  let receive!: (data: unknown) => void;
  let open!: () => void;
  const transport: DaemonTransport = {
    send(data) {
      if (typeof data !== "string") return;
      const frame = JSON.parse(data);
      if (frame.type === "ping") receive(JSON.stringify({ type: "pong" }));
      if (frame.type === "session") sent.push(frame.message);
    },
    close() {},
    onMessage(fn) {
      receive = fn;
      return () => {};
    },
    onOpen(fn) {
      open = fn;
      return () => {};
    },
    onClose: () => () => {},
    onError: () => () => {},
  };
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "wecom-test",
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
      features: supported ? { wecomBotApplication: true } : {},
    },
  });
  await ready;
  sent.length = 0;
  return { client, sent, respond };
}

const application = {
  id: "task",
  status: "needs_pairing",
  qrUrl: null,
  expiresAt: 1000,
  pairingCode: "complete-code",
  botId: "bot",
  ownerUserId: null,
  saved: false,
  retryable: true,
  message: "配对",
  error: null,
};

test("actual DaemonClient sends flat apply options and correlates secret-free responses", async () => {
  const f = await connect();
  const pending = f.client.applyWecomBot({
    name: "local",
    projectId: "p",
    provider: "codex",
    existing: true,
  });
  expect(f.sent).toEqual([
    {
      type: "channel.wecom.apply_bot.request",
      requestId: expect.any(String),
      name: "local",
      projectId: "p",
      provider: "codex",
      existing: true,
    },
  ]);
  f.respond({
    type: "channel.wecom.apply_bot.response",
    payload: { requestId: "wrong", application, error: null },
  });
  f.respond({
    type: "channel.wecom.apply_bot.response",
    payload: {
      requestId: f.sent[0].requestId,
      application: { ...application, secret: "private" },
      error: null,
    },
  });
  await expect(pending).resolves.toEqual({
    requestId: f.sent[0].requestId,
    application,
    error: null,
  });
});

test.each([
  "getWecomBotApplication",
  "cancelWecomBotApplication",
  "retryWecomBotApplication",
] as const)("actual %s preserves caller request identity and nullable errors", async (method) => {
  const f = await connect();
  const action = {
    getWecomBotApplication: "get_bot_application",
    cancelWecomBotApplication: "cancel_bot_application",
    retryWecomBotApplication: "retry_bot_application",
  }[method];
  const pending = f.client[method]({ applicationId: "task", requestId: "exact" });
  expect(f.sent).toEqual([
    { type: `channel.wecom.${action}.request`, requestId: "exact", applicationId: "task" },
  ]);
  f.respond({
    type: `channel.wecom.${action}.response`,
    payload: { requestId: "exact", application: null, error: "stopped" },
  });
  await expect(pending).resolves.toEqual({
    requestId: "exact",
    application: null,
    error: "stopped",
  });
});

test("get status uses native request handling and rejects RPC failures", async () => {
  const f = await connect();
  const pending = f.client.getWecomStatus({ requestId: "status" });
  expect(f.sent).toEqual([{ type: "channel.wecom.get_status.request", requestId: "status" }]);
  f.respond({
    type: "rpc_error",
    payload: {
      requestId: "status",
      requestType: "channel.wecom.get_status.request",
      code: "handler_error",
      error: "unavailable",
    },
  });
  await expect(pending).rejects.toThrow("unavailable");
});

test("capability and structural checks fail before sending; existing config RPC stays available", async () => {
  const old = await connect(false);
  await expect(old.client.applyWecomBot()).rejects.toThrow("wecomBotApplication");
  expect(old.sent).toEqual([]);
  const config = old.client.getWecomConfig({ requestId: "old" });
  old.respond({
    type: "channel.wecom.get_config.response",
    payload: {
      requestId: "old",
      config: { botId: "", hasSecret: false, enabled: false },
      error: null,
    },
  });
  await expect(config).resolves.toMatchObject({ error: null });
  const f = await connect();
  await expect(f.client.getWecomBotApplication({ applicationId: "" })).rejects.toThrow();
  expect(f.sent).toEqual([]);
});

function nativeModel(client: DaemonClient) {
  const model = openWecomOnboarding({
    client,
    config: { botId: "bot", hasSecret: true, enabled: false, provider: "codex", cwd: "/tmp" },
  });
  return model;
}

test.each([false, true])(
  "native timeout still observes late apply; closed=%s controls cancellation",
  async (closed) => {
    const f = await connect();
    vi.useFakeTimers();
    const model = nativeModel(f.client);
    const pending = model.start();
    const requestId = f.sent[0].requestId;
    await vi.advanceTimersByTimeAsync(10_000);
    await pending;
    expect(model.getState().error).toBeTruthy();
    if (closed) model.close();
    f.respond({
      type: "channel.wecom.apply_bot.response",
      payload: { requestId: "unrelated", application, error: null },
    });
    expect(f.sent).toHaveLength(1);
    f.respond({
      type: "channel.wecom.apply_bot.response",
      payload: { requestId, application, error: null },
    });
    await vi.advanceTimersByTimeAsync(0);
    if (closed) {
      expect(f.sent[1]).toMatchObject({
        type: "channel.wecom.cancel_bot_application.request",
        applicationId: "task",
      });
      expect(model.getState().application).toBeNull();
      f.respond({
        type: "channel.wecom.cancel_bot_application.response",
        payload: { requestId: f.sent[1].requestId, application: null, error: null },
      });
    } else {
      expect(model.getState().application?.id).toBe("task");
      expect(f.sent).toHaveLength(1);
      model.continueLater();
    }
  },
);

test("native late observer expires after its bounded recovery window", async () => {
  const f = await connect();
  vi.useFakeTimers();
  const model = nativeModel(f.client);
  const pending = model.start();
  await vi.advanceTimersByTimeAsync(70_001);
  await pending;
  model.close();
  f.respond({
    type: "channel.wecom.apply_bot.response",
    payload: { requestId: f.sent[0].requestId, application, error: null },
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(f.sent).toHaveLength(1);
});
