import { WebSocket, WebSocketServer } from "ws";
import { afterEach, expect, it, vi } from "vitest";
import type { WecomFrame } from "./wecom-protocol.js";
import type { WecomMessage } from "./wecom-messages.js";
import type { WecomTransportOptions } from "./wecom-transport.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of cleanup.splice(0).toReversed()) await stop();
});
async function setup(
  handler: (socket: WebSocket, frame: WecomFrame) => void,
  overrides: Partial<WecomTransportOptions> = {},
) {
  const module = await import("./wecom-transport.js").catch(() => null);
  expect(module, "native transport implementation").not.toBeNull();
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((done) => server.once("listening", done));
  cleanup.push(
    () =>
      new Promise<void>((done) => {
        server.clients.forEach((socket) => socket.terminate());
        server.close(() => done());
      }),
  );
  const address = server.address() as { port: number };
  server.on("connection", (socket) =>
    socket.on("message", (raw) => handler(socket, JSON.parse(raw.toString()))),
  );
  const transport = new module!.WecomTransport({
    botId: "bot",
    secret: "private-secret",
    ackTimeoutMs: 30,
    authTimeoutMs: 100,
    reconnectMs: 5,
    maxReconnects: 1,
    socketFactory: () => new WebSocket(`ws://127.0.0.1:${address.port}`),
    ...overrides,
  });
  cleanup.push(() => transport.stop());
  return transport;
}
const ack = (socket: WebSocket, req_id: string, errcode = 0) =>
  socket.send(JSON.stringify({ headers: { req_id }, errcode }));

it("actively sends official markdown frames and waits for correlated ACK", async () => {
  const frames: WecomFrame[] = [];
  const transport = await setup((socket, frame) => {
    frames.push(frame);
    ack(socket, frame.headers.req_id);
  });
  await transport.start();
  await transport.sendMessage("scheduled-run", "chat-id", "最终结果");
  expect(frames[1]).toEqual({
    cmd: "aibot_send_msg",
    headers: { req_id: "scheduled-run" },
    body: { chatid: "chat-id", msgtype: "markdown", markdown: { content: "最终结果" } },
  });
  await expect(transport.sendMessage("large", "chat-id", "中".repeat(7000))).rejects.toThrow(
    "wecom_message_too_large",
  );
});

it("does not resend active notifications after ACK timeout", async () => {
  const frames: WecomFrame[] = [];
  const transport = await setup((socket, frame) => {
    frames.push(frame);
    if (frame.cmd === "aibot_subscribe") ack(socket, frame.headers.req_id);
  });
  await transport.start();
  await expect(transport.sendMessage("run", "chat", "result")).rejects.toThrow(
    "wecom_delivery_uncertain",
  );
  await expect(transport.sendMessage("run", "chat", "result")).rejects.toThrow(
    "wecom_delivery_uncertain",
  );
  expect(frames.filter((frame) => frame.cmd === "aibot_send_msg")).toHaveLength(1);
});

it("authenticates only correlated explicit success and drops preauth callbacks", async () => {
  const message = vi.fn();
  const transport = await setup(
    (socket, frame) => {
      socket.send(
        JSON.stringify({
          cmd: "aibot_msg_callback",
          headers: { req_id: "before" },
          body: { msgid: "m" },
        }),
      );
      ack(socket, "wrong");
      ack(socket, frame.headers.req_id);
    },
    { onMessage: message },
  );
  await transport.start();
  expect(transport.isConnected).toBe(true);
  expect(message).not.toHaveBeenCalled();
});

it("rejects missing errcode and exposes only sanitized auth failure", async () => {
  const transport = await setup((socket, frame) =>
    socket.send(
      JSON.stringify({
        headers: frame.headers,
        errmsg: "private-secret",
      }),
    ),
  );
  await expect(transport.start()).rejects.toThrow("wecom_authentication_failed");
  expect(transport.isConnected).toBe(false);
});

it("dispatches official callbacks only for its bot and replies with native frames", async () => {
  let socket!: WebSocket;
  const messages: WecomMessage[] = [];
  const frames: WecomFrame[] = [];
  const transport = await setup(
    (peer, frame) => {
      socket = peer;
      frames.push(frame);
      ack(peer, frame.headers.req_id);
    },
    {
      onMessage: (message) => {
        messages.push(message);
      },
    },
  );
  await transport.start();
  const body = {
    aibotid: "bot",
    msgid: "m",
    chattype: "single",
    from: { userid: "owner" },
    msgtype: "text",
    text: { content: "hello" },
  };
  socket.send(JSON.stringify({ cmd: "aibot_msg_callback", headers: { req_id: "reply" }, body }));
  socket.send(
    JSON.stringify({
      cmd: "aibot_msg_callback",
      headers: { req_id: "wrong" },
      body: { ...body, aibotid: "other" },
    }),
  );
  await vi.waitFor(() => expect(messages).toHaveLength(1));
  await transport.reply("reply", "final answer");
  expect(frames[1]).toMatchObject({
    cmd: "aibot_respond_msg",
    headers: { req_id: "reply" },
    body: { msgtype: "stream", stream: { content: "final answer", finish: true } },
  });
});

it("marks timed-out ACK uncertain and never resends or reuses that req_id", async () => {
  const frames: WecomFrame[] = [];
  const transport = await setup((socket, frame) => {
    frames.push(frame);
    if (frame.cmd === "aibot_subscribe") ack(socket, frame.headers.req_id);
  });
  await transport.start();
  await expect(transport.reply("reply", "answer")).rejects.toThrow("wecom_delivery_uncertain");
  await expect(transport.reply("reply", "answer")).rejects.toThrow("wecom_delivery_uncertain");
  expect(frames.filter((frame) => frame.cmd !== "aibot_subscribe")).toHaveLength(1);
});

it("heartbeats with correlated ACKs and terminates on replaced event", async () => {
  let socket!: WebSocket;
  const frames: WecomFrame[] = [];
  const terminal = vi.fn();
  const transport = await setup(
    (peer, frame) => {
      socket = peer;
      frames.push(frame);
      ack(peer, frame.headers.req_id);
    },
    { heartbeatMs: 10, onTerminal: terminal },
  );
  await transport.start();
  await vi.waitFor(() => expect(frames.some((frame) => frame.cmd === "ping")).toBe(true));
  socket.send(
    JSON.stringify({
      cmd: "aibot_event_callback",
      headers: { req_id: "replaced" },
      body: { event: { eventtype: "disconnected_event" } },
    }),
  );
  await vi.waitFor(() => expect(terminal).toHaveBeenCalledWith("wecom_replaced"));
  expect(transport.isConnected).toBe(false);
});

it("bounds reconnects when authenticated sockets close", async () => {
  let connections = 0;
  const terminal = vi.fn();
  const transport = await setup(
    (socket, frame) => {
      if (frame.cmd !== "aibot_subscribe") return;
      connections++;
      ack(socket, frame.headers.req_id);
      setTimeout(() => socket.close(), 5);
    },
    { onTerminal: terminal },
  );
  await transport.start();
  await vi.waitFor(() => expect(terminal).toHaveBeenCalledWith("wecom_reconnect_exhausted"));
  expect(connections).toBe(2);
});
