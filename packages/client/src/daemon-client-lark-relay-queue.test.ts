import { describe, expect, test } from "vitest";
import { DaemonClient, type DaemonTransport } from "./daemon-client.js";
import type { MutateLarkRelayQueueInput, MutateLarkRelayQueueResponse } from "./index.js";
import { SessionInboundMessageSchema } from "@getpaseo/protocol/messages";

describe("DaemonClient Lark relay queue", () => {
  test("exposes a typed queue mutation and correlates its response through the transport", async () => {
    const requests: MutateLarkRelayQueueInput[] = [];
    const response: MutateLarkRelayQueueResponse = {
      requestId: "queue-request",
      error: "The queue item was already consumed",
    };
    let onOpen = () => {};
    let onMessage: Parameters<DaemonTransport["onMessage"]>[0] = () => {};
    const transport: DaemonTransport = {
      onOpen(handler) {
        onOpen = handler;
        return () => {};
      },
      onMessage(handler) {
        onMessage = handler;
        return () => {};
      },
      onClose: () => () => {},
      onError: () => () => {},
      close: () => {},
      send(data) {
        if (typeof data !== "string") return;
        const envelope = JSON.parse(data);
        if (envelope.type !== "session") return;
        const request = SessionInboundMessageSchema.parse(envelope.message);
        if (request.type !== "channel.lark.queue.mutate.request") return;
        requests.push({
          requestId: request.requestId,
          agentId: request.agentId,
          action: request.action,
        });
        onMessage(
          JSON.stringify({
            type: "session",
            message: { type: "channel.lark.queue.mutate.response", payload: response },
          }),
          false,
        );
      },
    };
    const client = new DaemonClient({
      url: "ws://queue.test",
      clientId: "queue-client",
      transportFactory: () => transport,
      reconnect: { enabled: false },
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    });

    try {
      expect(typeof client.mutateLarkRelayQueue).toBe("function");
      const connection = client.connect();
      onOpen();
      onMessage(
        JSON.stringify({
          type: "session",
          message: {
            type: "status",
            payload: { status: "server_info", serverId: "server-1" },
          },
        }),
        false,
      );
      await connection;

      const input: MutateLarkRelayQueueInput = {
        requestId: "queue-request",
        agentId: "agent-1",
        action: { type: "remove", botId: "bot-1", messageId: "message-1" },
      };
      expect(await client.mutateLarkRelayQueue(input)).toEqual(response);
      expect(requests).toEqual([input]);
    } finally {
      await client.close();
    }
  });
});
