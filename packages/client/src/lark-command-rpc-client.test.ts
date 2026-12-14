import { createRequire } from "node:module";
import { expect, expectTypeOf, test, vi } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { LarkCommandRpcClient } from "./lark-command-rpc-client.js";
import { DaemonResourceRpcClient } from "./daemon-resource-rpc-client.js";
import type { DaemonClient, DaemonTransport } from "./daemon-client.js";
import type { FeatureRpcRequest } from "./daemon-resource-rpc-client.js";

// Load the real strict client natively to avoid transforming its generated validator.
const require = createRequire(import.meta.url);
const {
  DaemonClient: BuiltDaemonClient,
}: typeof import("./daemon-client.js") = require("../dist/daemon-client.js");

const config = {
  name: "Alert",
  description: "Investigate",
  botId: "bot",
  command: "c1",
  enabled: true,
  target: { kind: "workspace" as const, cwd: "/repo", workspaceId: null, projectId: "project" },
  prompt: "Read only",
};

test.each([
  { type: "user", accountId: "account" },
  { type: "bot", botId: "bot" },
] as const)("forwards $type identity filters for configs and executions", async (identity) => {
  const send = vi.fn<FeatureRpcRequest>(async () => ({
    requestId: "req",
    configs: [],
    executions: [],
    error: null,
  }));
  const client = new LarkCommandRpcClient(send);
  const options = { requestId: "req", signal: new AbortController().signal, identity };
  await client.list(options);
  await client.listExecutions({ ...options, configId: "config" });
  expect(send.mock.calls).toEqual([
    [
      {
        requestId: options.requestId,
        signal: options.signal,
        message: { type: "channel.lark.command.list.request", identity },
        responseType: "channel.lark.command.list.response",
      },
    ],
    [
      {
        requestId: options.requestId,
        signal: options.signal,
        message: {
          type: "channel.lark.command.execution.list.request",
          configId: "config",
          identity,
        },
        responseType: "channel.lark.command.execution.list.response",
      },
    ],
  ]);
});

test("creates and updates user commands without botId while preserving optional settings", async () => {
  const settings = {
    identity: { type: "user" as const, accountId: "account" },
    targetMode: "inherit" as const,
    replyMode: "quote" as const,
    replyMentionSender: false,
    voiceMessageEnabled: true,
    answerEvaluationEnabled: false,
    autoArchiveAgent: true,
    autoDeleteAgent: false,
    autoArchiveDays: 0,
  };
  const userConfig = {
    name: config.name,
    description: config.description,
    command: config.command,
    enabled: config.enabled,
    target: config.target,
    prompt: config.prompt,
    ...settings,
  };
  const stored = { ...userConfig, id: "config", createdAt: "now", updatedAt: "now" };
  const payload = { requestId: "req", config: stored, configs: [stored], error: null };
  const send = vi.fn<FeatureRpcRequest>(async () => payload);
  const client = new LarkCommandRpcClient(send);
  const options = { requestId: "req", signal: new AbortController().signal };
  expect(await client.create(userConfig, options)).toEqual(payload);
  expect(await client.update("config", settings, options)).toEqual(payload);
  expect(send.mock.calls).toEqual([
    [
      {
        ...options,
        message: { type: "channel.lark.command.create.request", config: userConfig },
        responseType: "channel.lark.command.create.response",
      },
    ],
    [
      {
        ...options,
        message: { type: "channel.lark.command.update.request", id: "config", config: settings },
        responseType: "channel.lark.command.update.response",
      },
    ],
  ]);
});

test("keeps default list options free of optional filters", async () => {
  const send = vi.fn<FeatureRpcRequest>(async () => ({
    requestId: "req",
    configs: [],
    executions: [],
    error: null,
  }));
  const client = new LarkCommandRpcClient(send);
  await client.list();
  await client.listExecutions();
  expect(send.mock.calls).toEqual(
    ["list", "execution.list"].map((operation) => [
      {
        requestId: undefined,
        signal: undefined,
        message: { type: `channel.lark.command.${operation}.request` },
        responseType: `channel.lark.command.${operation}.response`,
      },
    ]),
  );
});

test("forwards all paired command requests with request IDs and abort signals", async () => {
  const send = vi.fn<FeatureRpcRequest>(async () => ({
    requestId: "req",
    configs: [],
    config: null,
    deleted: false,
    executions: [],
    pausedExecutionIds: [],
    deletedExecutionIds: [],
    error: null,
  }));
  const client = new LarkCommandRpcClient(send);
  const signal = new AbortController().signal;
  const options = { requestId: "req", signal };
  await client.list({ ...options, botId: "bot" });
  await client.create(config, options);
  await client.update("config", { enabled: false }, options);
  await client.delete("config", options);
  await client.listExecutions({ ...options, configId: "config", botId: "bot" });
  await client.pauseExecutions(["execution"], { ...options, configId: "config" });
  await client.deleteExecutions(["execution"], { ...options, configId: "config" });
  const inputs = [
    ["list", { botId: "bot" }],
    ["create", { config }],
    ["update", { id: "config", config: { enabled: false } }],
    ["delete", { id: "config" }],
    ["execution.list", { configId: "config", botId: "bot" }],
    ["execution.pause", { configId: "config", executionIds: ["execution"] }],
    ["execution.delete", { configId: "config", executionIds: ["execution"] }],
  ] as const;
  expect(send.mock.calls).toEqual(
    inputs.map(([operation, fields]) => [
      {
        ...options,
        message: { type: `channel.lark.command.${operation}.request`, ...fields },
        responseType: `channel.lark.command.${operation}.response`,
      },
    ]),
  );
});

test("preserves error payloads and propagates disconnect and abort failures", async () => {
  const send = vi.fn<FeatureRpcRequest>(async () => ({
    requestId: "req",
    configs: [],
    config: null,
    error: "duplicate_command",
  }));
  const client = new LarkCommandRpcClient(send);
  expect(await client.create(config)).toEqual({
    requestId: "req",
    configs: [],
    config: null,
    error: "duplicate_command",
  });
  send.mockRejectedValueOnce(new Error("disconnected"));
  await expect(client.list()).rejects.toThrow("disconnected");
  send.mockRejectedValueOnce(new DOMException("Aborted", "AbortError"));
  await expect(client.list({ signal: AbortSignal.abort() })).rejects.toMatchObject({
    name: "AbortError",
  });
});

test("exposes the command resource through both daemon clients", async () => {
  const send = vi.fn<FeatureRpcRequest>(async () => ({
    requestId: "req",
    configs: [],
    error: null,
  }));
  await new DaemonResourceRpcClient(send).listLarkCommands({ requestId: "req" });
  expect(send).toHaveBeenCalledWith({
    requestId: "req",
    signal: undefined,
    message: { type: "channel.lark.command.list.request" },
    responseType: "channel.lark.command.list.response",
  });
  type Methods =
    | "listLarkCommands"
    | "createLarkCommand"
    | "updateLarkCommand"
    | "deleteLarkCommand"
    | "listLarkCommandExecutions"
    | "pauseLarkCommandExecutions"
    | "deleteLarkCommandExecutions";
  expectTypeOf<Pick<DaemonClient, Methods>>().toEqualTypeOf<
    Pick<DaemonResourceRpcClient, Methods>
  >();
  for (const method of [
    "listLarkCommands",
    "createLarkCommand",
    "updateLarkCommand",
    "deleteLarkCommand",
    "listLarkCommandExecutions",
    "pauseLarkCommandExecutions",
    "deleteLarkCommandExecutions",
  ])
    expect(Reflect.get(BuiltDaemonClient.prototype, method)).toBeTypeOf("function");
});

async function connectCommandClient(
  options: { autoReply?: boolean; blockSend?: boolean; reconnect?: boolean } = {},
) {
  const requests: Array<{ type: string; requestId: string }> = [];
  let onOpen = () => {};
  let onMessage: Parameters<DaemonTransport["onMessage"]>[0] = () => {};
  let onClose: Parameters<DaemonTransport["onClose"]>[0] = () => {};
  let releaseSend = () => {};
  const blockedSend = new Promise<void>((resolve) => {
    releaseSend = resolve;
  });
  const reply = (requestId: string) =>
    onMessage(
      JSON.stringify({
        type: "session",
        message: {
          type: "channel.lark.command.create.response",
          payload: { requestId, configs: [], config: null, error: null },
        },
      }),
      false,
    );
  const transport: DaemonTransport = {
    onOpen(handler) {
      onOpen = handler;
      return () => {};
    },
    onMessage(handler) {
      onMessage = handler;
      return () => {};
    },
    onClose(handler) {
      onClose = handler;
      return () => {};
    },
    onError: () => () => {},
    close: () => {},
    send(data) {
      if (typeof data !== "string") return;
      const envelope = JSON.parse(data);
      if (
        envelope.type !== "session" ||
        envelope.message.type !== "channel.lark.command.create.request"
      )
        return;
      requests.push(envelope.message);
      if (options.autoReply) void reply(envelope.message.requestId);
      if (options.blockSend) return blockedSend;
    },
  };
  const client = new BuiltDaemonClient({
    url: "ws://command.test",
    clientId: "command-client",
    transportFactory: () => transport,
    reconnect: { enabled: options.reconnect ?? false, baseDelayMs: 60_000 },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  });
  const connection = client.connect();
  onOpen();
  await onMessage(
    JSON.stringify({
      type: "session",
      message: { type: "status", payload: { status: "server_info", serverId: "command-server" } },
    }),
    false,
  );
  await connection;
  return { client, requests, reply, releaseSend, disconnect: () => onClose() };
}

test("real DaemonClient rejects pre-aborted command create without sending", async () => {
  const { client, requests } = await connectCommandClient({ autoReply: true });
  try {
    await expect(
      client.createLarkCommand(config, { signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(requests).toEqual([]);
  } finally {
    await client.close();
  }
});

test.each([false, true])(
  "real DaemonClient aborts in-flight command create (blocked send: %s)",
  async (blockSend) => {
    const { client, requests, reply, releaseSend } = await connectCommandClient({ blockSend });
    const controller = new AbortController();
    const removeListener = vi.spyOn(controller.signal, "removeEventListener");
    try {
      const pending = client.createLarkCommand(config, {
        requestId: "aborted",
        signal: controller.signal,
      });
      const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
      expect(requests.map((request) => request.requestId)).toEqual(["aborted"]);
      controller.abort();
      await reply("aborted");
      await rejected;
      expect(removeListener).toHaveBeenCalledWith("abort", expect.any(Function));
      // A late response must not affect a subsequent request on the same connection.
      const next = client.createLarkCommand(config, { requestId: "next" });
      await reply("aborted");
      await reply("next");
      expect(await next).toMatchObject({ requestId: "next", error: null });
    } finally {
      releaseSend();
      await client.close();
    }
  },
);

test("real DaemonClient releases abort listener after a successful command response", async () => {
  const { client } = await connectCommandClient({ autoReply: true });
  const controller = new AbortController();
  const removeListener = vi.spyOn(controller.signal, "removeEventListener");
  try {
    expect(
      await client.createLarkCommand(config, { requestId: "success", signal: controller.signal }),
    ).toMatchObject({ requestId: "success", error: null });
    expect(removeListener).toHaveBeenCalledWith("abort", expect.any(Function));
    controller.abort();
    expect(client.isConnected).toBe(true);
  } finally {
    await client.close();
  }
});

test("real DaemonClient aborts command create while waiting for reconnection without sending", async () => {
  const { client, requests, disconnect } = await connectCommandClient({ reconnect: true });
  const controller = new AbortController();
  const removeListener = vi.spyOn(controller.signal, "removeEventListener");
  try {
    disconnect();
    const pending = client.createLarkCommand(config, { signal: controller.signal });
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await client.close();
    await rejected;
    expect(requests).toEqual([]);
    expect(removeListener).toHaveBeenCalledWith("abort", expect.any(Function));
  } finally {
    await client.close();
  }
});

async function approvalCommandClient(reconnect = false) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("Missing server address");
  const requests: string[] = [];
  const socketReady = new Promise<WebSocket>((resolve) => {
    server.on("connection", (socket) => {
      socket.on("message", (data) => {
        const frame = JSON.parse(data.toString());
        if (frame.type === "ping") socket.send(JSON.stringify({ type: "pong" }));
        if (
          frame.type !== "session" ||
          frame.message.type !== "channel.lark.command.create.request"
        )
          return;
        requests.push(frame.message.requestId);
        socket.send(
          JSON.stringify({
            type: "session",
            message: {
              type: "channel.lark.command.create.response",
              payload: {
                requestId: frame.message.requestId,
                configs: [],
                config: null,
                error: null,
              },
            },
          }),
        );
      });
      resolve(socket);
    });
  });
  const client = new BuiltDaemonClient({
    url: `ws://127.0.0.1:${address.port}`,
    clientId: "approval-command-client",
    reconnect: { enabled: reconnect, baseDelayMs: 60_000 },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  });
  const connection = client.connect().catch((error: unknown) => error);
  const socket = await socketReady;
  expect(client.getConnectionState().status).toBe("connecting");
  return {
    client,
    socket,
    requests,
    async awaitApproval() {
      socket.send(
        JSON.stringify({ type: "connection.approval_required", message: "Approval required" }),
      );
      await vi.waitFor(() => expect(client.getConnectionState().status).toBe("awaiting_approval"));
      expect(await connection).toMatchObject({ message: "Approval required" });
    },
    async accept() {
      socket.send(
        JSON.stringify({
          type: "session",
          message: {
            type: "status",
            payload: { status: "server_info", serverId: "approval-server" },
          },
        }),
      );
      await vi.waitFor(() => expect(client.getConnectionState().status).toBe("connected"));
    },
    async close() {
      await client.close();
      await connection;
      for (const peer of server.clients) peer.terminate();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    },
  };
}

test.each(["connecting", "awaiting_approval"] as const)(
  "real WebSocket approval succeeds for a command started while %s",
  async (start) => {
    const h = await approvalCommandClient();
    const controller = new AbortController();
    const removeListener = vi.spyOn(controller.signal, "removeEventListener");
    try {
      if (start === "awaiting_approval") await h.awaitApproval();
      const pending = h.client.createLarkCommand(config, {
        requestId: "approval",
        signal: controller.signal,
      });
      const settled = vi.fn();
      void pending.then(settled, settled);
      if (start === "connecting") await h.awaitApproval();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(settled).not.toHaveBeenCalled();
      expect(h.requests).toEqual([]);
      await h.accept();
      expect(await pending).toMatchObject({ requestId: "approval", error: null });
      expect(removeListener).toHaveBeenCalledWith("abort", expect.any(Function));
      controller.abort();
      expect(await h.client.createLarkCommand(config, { requestId: "next" })).toMatchObject({
        requestId: "next",
        error: null,
      });
      expect(h.requests).toEqual(["approval", "next"]);
    } finally {
      await h.close();
    }
  },
);

test.each(["connecting", "awaiting_approval"] as const)(
  "real WebSocket approval wait is cancellable for a command started while %s",
  async (start) => {
    const h = await approvalCommandClient();
    const controller = new AbortController();
    const removeListener = vi.spyOn(controller.signal, "removeEventListener");
    try {
      if (start === "awaiting_approval") await h.awaitApproval();
      const cancelled = h.client.createLarkCommand(config, {
        requestId: "cancelled",
        signal: controller.signal,
      });
      const rejected = expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
      if (start === "connecting") await h.awaitApproval();
      controller.abort();
      await rejected;
      expect(removeListener).toHaveBeenCalledWith("abort", expect.any(Function));
      expect(h.requests).toEqual([]);
      const queued = h.client.createLarkCommand(config, { requestId: "queued" });
      await h.accept();
      expect(await queued).toMatchObject({ requestId: "queued", error: null });
      expect(await h.client.createLarkCommand(config, { requestId: "next" })).toMatchObject({
        requestId: "next",
        error: null,
      });
      expect(h.requests).toEqual(["queued", "next"]);
    } finally {
      await h.close();
    }
  },
);

test("real WebSocket approval wait rejects a pre-aborted command without sending", async () => {
  const h = await approvalCommandClient();
  try {
    await h.awaitApproval();
    await expect(
      h.client.createLarkCommand(config, { requestId: "cancelled", signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ name: "AbortError" });
    await h.accept();
    expect(await h.client.createLarkCommand(config, { requestId: "next" })).toMatchObject({
      requestId: "next",
      error: null,
    });
    expect(h.requests).toEqual(["next"]);
  } finally {
    await h.close();
  }
});

test.each(["close", "hello rejection", "dispose"] as const)(
  "real WebSocket approval wait rejects on terminal %s",
  async (terminal) => {
    const h = await approvalCommandClient(terminal === "hello rejection");
    const controller = new AbortController();
    const removeListener = vi.spyOn(controller.signal, "removeEventListener");
    try {
      const before = h.client.createLarkCommand(config, {
        requestId: "before",
        signal: controller.signal,
      });
      const settled = vi.fn();
      void before.then(settled, settled);
      await h.awaitApproval();
      const during = h.client.createLarkCommand(config, { requestId: "during" });
      void during.then(settled, settled);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(settled).not.toHaveBeenCalled();
      expect(h.requests).toEqual([]);
      if (terminal === "dispose") {
        await h.client.close();
      } else {
        if (terminal === "hello rejection")
          h.socket.send(JSON.stringify({ type: "hello.rejected", reason: "incorrect_password" }));
        h.socket.close(4003, "Approval denied");
      }
      await expect(before).rejects.toMatchObject({ code: "DAEMON_CONNECTION_LOST" });
      await expect(during).rejects.toMatchObject({ code: "DAEMON_CONNECTION_LOST" });
      expect(h.client.getConnectionState().status).toBe(
        terminal === "dispose" ? "disposed" : "disconnected",
      );
      expect(h.client.getConnectionState()).not.toHaveProperty("nextRetryAt");
      expect(removeListener).toHaveBeenCalledWith("abort", expect.any(Function));
      expect(h.requests).toEqual([]);
    } finally {
      await h.close();
    }
  },
);

test("does not transmit a cancelled connecting command create when the real WebSocket opens", async () => {
  let acceptConnection = () => {};
  let handshakeStarted = () => {};
  const handshake = new Promise<void>((resolve) => {
    handshakeStarted = resolve;
  });
  const server = new WebSocketServer({
    host: "127.0.0.1",
    port: 0,
    verifyClient: (_info, accept) => {
      acceptConnection = () => accept(true);
      handshakeStarted();
    },
  });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("Missing server address");
  const requests: string[] = [];
  server.on("connection", (socket) => {
    socket.on("message", (data) => {
      const frame = JSON.parse(data.toString());
      if (frame.type === "ping") socket.send(JSON.stringify({ type: "pong" }));
      if (frame.type !== "session" || frame.message.type !== "channel.lark.command.create.request")
        return;
      requests.push(frame.message.requestId);
      socket.send(
        JSON.stringify({
          type: "session",
          message: {
            type: "channel.lark.command.create.response",
            payload: { requestId: frame.message.requestId, configs: [], config: null, error: null },
          },
        }),
      );
    });
    socket.send(
      JSON.stringify({
        type: "session",
        message: { type: "status", payload: { status: "server_info", serverId: "socket-server" } },
      }),
    );
  });
  const client = new BuiltDaemonClient({
    url: `ws://127.0.0.1:${address.port}`,
    clientId: "connecting-command-client",
    reconnect: { enabled: false },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  });
  const connection = client.connect();
  try {
    await handshake;
    expect(client.getConnectionState().status).toBe("connecting");
    const controller = new AbortController();
    const removeListener = vi.spyOn(controller.signal, "removeEventListener");
    const cancelled = client.createLarkCommand(config, {
      requestId: "cancelled",
      signal: controller.signal,
    });
    const rejected = expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await rejected;
    expect(requests).toEqual([]);
    expect(removeListener).toHaveBeenCalledWith("abort", expect.any(Function));

    const queued = client.createLarkCommand(config, { requestId: "queued" });
    acceptConnection();
    await connection;
    expect(await queued).toMatchObject({ requestId: "queued", error: null });
    expect(requests).toEqual(["queued"]);
    expect(await client.createLarkCommand(config, { requestId: "next" })).toMatchObject({
      requestId: "next",
      error: null,
    });
    expect(requests).toEqual(["queued", "next"]);
  } finally {
    await client.close();
    await connection.catch(() => undefined);
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }
});

test.each(["pre-aborted", "in-flight"] as const)(
  "honors %s command create over a loopback WebSocket",
  async (mode) => {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("Missing server address");
    const requests: string[] = [];
    const reply = (requestId: string) => {
      for (const socket of server.clients)
        socket.send(
          JSON.stringify({
            type: "session",
            message: {
              type: "channel.lark.command.create.response",
              payload: { requestId, configs: [], config: null, error: null },
            },
          }),
        );
    };
    server.on("connection", (socket) => {
      socket.on("message", (data) => {
        const frame = JSON.parse(data.toString());
        if (frame.type === "ping") socket.send(JSON.stringify({ type: "pong" }));
        if (
          frame.type !== "session" ||
          frame.message.type !== "channel.lark.command.create.request"
        )
          return;
        requests.push(frame.message.requestId);
        if (mode === "pre-aborted" || frame.message.requestId === "next")
          reply(frame.message.requestId);
      });
      socket.send(
        JSON.stringify({
          type: "session",
          message: {
            type: "status",
            payload: { status: "server_info", serverId: "socket-server" },
          },
        }),
      );
    });
    const client = new BuiltDaemonClient({
      url: `ws://127.0.0.1:${address.port}`,
      clientId: "socket-command-client",
      reconnect: { enabled: false },
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    });
    try {
      await client.connect();
      const controller = new AbortController();
      if (mode === "pre-aborted") controller.abort();
      const pending = client.createLarkCommand(config, {
        requestId: "aborted",
        signal: controller.signal,
      });
      const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
      if (mode === "in-flight") {
        await vi.waitFor(() => expect(requests).toEqual(["aborted"]));
        controller.abort();
      }
      await rejected;
      if (mode === "in-flight") reply("aborted");
      expect(await client.createLarkCommand(config, { requestId: "next" })).toMatchObject({
        requestId: "next",
        error: null,
      });
      expect(requests).toEqual(mode === "pre-aborted" ? ["next"] : ["aborted", "next"]);
    } finally {
      await client.close();
      for (const socket of server.clients) socket.terminate();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    }
  },
);
