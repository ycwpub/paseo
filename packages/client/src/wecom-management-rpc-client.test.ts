import { expect, test, vi } from "vitest";
import { DaemonClient, type DaemonTransport } from "./daemon-client.js";

test("public management API gates capability before sending", async () => {
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "test",
    reconnect: { enabled: false },
  });
  await expect(client.manageWecomChannel({ action: "list" })).rejects.toThrow(
    "wecomChannelManagement",
  );
  await client.close();
});

async function connected() {
  let receive!: (data: unknown) => void;
  let open!: () => void;
  const sent: Array<{ requestId: string; type: string; operation: unknown }> = [];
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
    clientId: "test",
    reconnect: { enabled: false },
    transportFactory: () => transport,
  });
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
      features: { wecomChannelManagement: true },
    },
  });
  await ready;
  sent.length = 0;
  return { client, respond, sent };
}

test("actual client correlates the management response and validates the returned snapshot", async () => {
  const { client, respond, sent } = await connected();
  try {
    const pending = client.manageWecomChannel({ action: "list" });
    expect(sent[0]).toEqual({
      type: "channel.wecom.manage.request",
      requestId: expect.any(String),
      operation: { action: "list" },
    });
    respond({
      type: "channel.wecom.manage.response",
      payload: {
        requestId: "wrong",
        error: null,
        bots: [],
        tasks: [],
        logs: [],
        application: null,
      },
    });
    respond({
      type: "channel.wecom.manage.response",
      payload: {
        requestId: sent[0]!.requestId,
        error: null,
        bots: [],
        tasks: [],
        logs: [],
        application: null,
        secret: "stripped",
      },
    });
    expect(await pending).toEqual({
      requestId: sent[0]!.requestId,
      error: null,
      bots: [],
      tasks: [],
      logs: [],
      application: null,
    });
    await expect(
      client.manageWecomChannel({ action: "saveBot", config: { allowedUsers: ["*"] } }),
    ).rejects.toThrow();
    expect(sent).toHaveLength(1);
  } finally {
    await client.close();
  }
});

const application = {
  id: "late",
  status: "needs_pairing",
  qrUrl: null,
  expiresAt: 1000,
  pairingCode: "code",
  botId: "bot",
  ownerUserId: null,
  saved: false,
  retryable: true,
  message: "pair",
  error: null,
};
test.each([false, true])(
  "late managed apply is correlated once and closed=%s can cancel it",
  async (closed) => {
    const { client, respond, sent } = await connected();
    vi.useFakeTimers();
    try {
      const late = vi.fn((receipt) => {
        if (closed)
          void client.manageWecomChannel({
            action: "application",
            applicationId: receipt.id,
            command: "cancel",
          });
      });
      const pending = client.manageWecomChannel({ action: "apply", options: {} }, late);
      const rejected = expect(pending).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(10_000);
      await rejected;
      respond({
        type: "channel.wecom.manage.response",
        payload: { requestId: "wrong", error: null, bots: [], tasks: [], logs: [], application },
      });
      expect(late).not.toHaveBeenCalled();
      const payload = {
        requestId: sent[0]!.requestId,
        error: null,
        bots: [],
        tasks: [],
        logs: [],
        application,
      };
      respond({ type: "channel.wecom.manage.response", payload });
      respond({ type: "channel.wecom.manage.response", payload });
      await vi.advanceTimersByTimeAsync(0);
      expect(late).toHaveBeenCalledOnce();
      expect(late).toHaveBeenCalledWith(application);
      if (closed) {
        expect(sent[1]!.operation).toEqual({
          action: "application",
          applicationId: "late",
          command: "cancel",
        });
        respond({
          type: "channel.wecom.manage.response",
          payload: {
            ...payload,
            requestId: sent[1]!.requestId,
            application: { ...application, status: "cancelled" },
          },
        });
      } else expect(sent).toHaveLength(1);
    } finally {
      await client.close();
      vi.useRealTimers();
    }
  },
);

test("late managed apply listener expires and never adopts a later receipt", async () => {
  const { client, respond, sent } = await connected();
  vi.useFakeTimers();
  try {
    const late = vi.fn();
    const rejected = expect(
      client.manageWecomChannel({ action: "apply", options: {} }, late),
    ).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(70_001);
    await rejected;
    respond({
      type: "channel.wecom.manage.response",
      payload: {
        requestId: sent[0]!.requestId,
        error: null,
        bots: [],
        tasks: [],
        logs: [],
        application,
      },
    });
    expect(late).not.toHaveBeenCalled();
  } finally {
    await client.close();
    vi.useRealTimers();
  }
});
