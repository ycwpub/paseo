import { afterEach, expect, it } from "vitest";
import { DaemonClient, type DaemonTransport } from "./daemon-client.js";

const clients: DaemonClient[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
});
const config = {
  destination: { channel: "wecom" as const, botId: "b", chatId: "c" },
  condition: "always" as const,
  content: "result" as const,
};
async function connect(supported: boolean, targetsSupported = true) {
  const sent: Array<Record<string, unknown>> = [];
  let receive: (data: unknown) => void = () => {};
  let open: () => void = () => {};
  const transport: DaemonTransport = {
    send(data) {
      if (typeof data !== "string") return;
      const frame = JSON.parse(data);
      if (frame.type === "ping") receive(JSON.stringify({ type: "pong" }));
      if (frame.type === "session") sent.push(frame.message);
    },
    close: () => {},
    onMessage(handler) {
      receive = handler;
      return () => {};
    },
    onOpen(handler) {
      open = handler;
      return () => {};
    },
    onClose: () => () => {},
    onError: () => () => {},
  };
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "notification",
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
      features: {
        scheduleResultNotifications: supported,
        scheduleNotificationTargets: targetsSupported,
      },
    },
  });
  await ready;
  sent.length = 0;
  return { client, sent, respond };
}
it("gates notification requests before writing to an old host", async () => {
  const { client, sent } = await connect(false);
  await expect(
    client.previewScheduleNotification({
      config,
      context: { taskName: "task", result: "ok", status: "succeeded", error: "" },
    }),
  ).rejects.toThrow("更新主机");
  await expect(
    client.scheduleCreate({
      prompt: "echo ok",
      target: { type: "bash", config: { cwd: "/tmp" } },
      cadence: { type: "every", everyMs: 60000 },
      resultNotification: config,
    }),
  ).rejects.toThrow("更新主机");
  expect(sent).toEqual([]);
});
it("gates multi-target and mention configs on hosts without the target capability", async () => {
  const { client, sent } = await connect(true, false);
  const targetConfig = {
    ...config,
    destination: {
      channel: "lark" as const,
      identity: { type: "user" as const, accountId: "a" },
      chatId: "123",
      chatType: "group" as const,
      mentions: [{ id: "42", name: "张三" }],
    },
  };
  await expect(
    client.scheduleCreate({
      prompt: "echo ok",
      target: { type: "bash", config: { cwd: "/tmp" } },
      cadence: { type: "every", everyMs: 60000 },
      resultNotification: targetConfig,
    }),
  ).rejects.toThrow("多通知方");
  expect(sent).toEqual([]);
  const legacy = await connect(true, true);
  const pending = legacy.client.previewScheduleNotification({
    config: targetConfig,
    context: { taskName: "task", result: "ok", status: "succeeded", error: "" },
  });
  expect(legacy.sent[0]).toMatchObject({
    type: "schedule.notification.preview.request",
    config: targetConfig,
  });
  legacy.respond({
    type: "schedule.notification.preview.response",
    payload: {
      requestId: legacy.sent[0]!.requestId,
      evaluation: {
        shouldNotify: true,
        text: "ok",
        reason: null,
        match: "",
        captures: [],
        groups: {},
      },
      error: null,
    },
  });
  await expect(pending).resolves.toMatchObject({ shouldNotify: true });
});
it("correlates preview results and surfaces rule errors", async () => {
  const { client, sent, respond } = await connect(true);
  const input = {
    config,
    context: { taskName: "task", result: "ok", status: "succeeded" as const, error: "" },
  };
  const pending = client.previewScheduleNotification(input);
  expect(sent[0]).toMatchObject({ type: "schedule.notification.preview.request", ...input });
  const evaluation = {
    shouldNotify: true,
    text: "ok",
    reason: null,
    match: "",
    captures: [],
    groups: {},
  };
  respond({
    type: "schedule.notification.preview.response",
    payload: { requestId: sent[0]!.requestId, evaluation, error: null },
  });
  await expect(pending).resolves.toEqual(evaluation);
  const failed = client.previewScheduleNotification(input);
  respond({
    type: "schedule.notification.preview.response",
    payload: { requestId: sent[1]!.requestId, evaluation: null, error: "正则表达式无效" },
  });
  await expect(failed).rejects.toThrow("正则表达式无效");
});
it("preserves explicit disable and omitted notification on update", async () => {
  const { client, sent, respond } = await connect(true);
  for (const notification of [null, undefined]) {
    const pending = client.scheduleUpdate({ id: "s", resultNotification: notification });
    const request = sent.at(-1)!;
    if (notification === null) expect(request).toHaveProperty("resultNotification", null);
    else expect(request).not.toHaveProperty("resultNotification");
    respond({
      type: "schedule/update/response",
      payload: { requestId: request.requestId, schedule: null, error: "fixture rejection" },
    });
    await expect(pending).resolves.toMatchObject({ error: "fixture rejection" });
  }
});
