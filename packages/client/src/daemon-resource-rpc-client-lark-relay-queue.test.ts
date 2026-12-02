import { describe, expect, test } from "vitest";
import { DaemonResourceRpcClient, type FeatureRpcRequest } from "./daemon-resource-rpc-client.js";
import type { MutateLarkRelayQueueInput } from "./index.js";

describe("DaemonResourceRpcClient Lark relay queue", () => {
  test("queue mutations allow the complete 90s steer plus 60s startup dispatch with RPC margin", async () => {
    const calls: Parameters<FeatureRpcRequest>[0][] = [];
    const client = new DaemonResourceRpcClient(async (request) => {
      calls.push(request);
      return {};
    });
    await client.mutateLarkRelayQueue({
      agentId: "agent",
      action: { type: "steer", botId: "bot", messageId: "B" },
    });
    expect(calls[0].timeout).toBe(180_000);
  });
  test("forwards the nested action through a correlated resource RPC and returns the reservation", async () => {
    const calls: Parameters<FeatureRpcRequest>[0][] = [];
    const response = {
      requestId: "request-1",
      status: null,
      error: null,
      editToken: "edit-1",
      expiresAt: "2026-12-02T08:01:00.000Z",
    };
    const client = new DaemonResourceRpcClient(async (request) => {
      calls.push(request);
      return response;
    });
    const input = {
      requestId: "request-1",
      agentId: "agent-1",
      action: { type: "edit" as const, botId: "bot-1", messageId: "message-1" },
    };

    expect(typeof client.mutateLarkRelayQueue).toBe("function");
    expect(await client.mutateLarkRelayQueue(input)).toBe(response);
    expect(calls).toEqual([
      {
        requestId: "request-1",
        message: {
          type: "channel.lark.queue.mutate.request",
          agentId: "agent-1",
          action: input.action,
        },
        responseType: "channel.lark.queue.mutate.response",
        timeout: 180_000,
      },
    ]);
  });

  test.each<MutateLarkRelayQueueInput["action"]>([
    { type: "save", botId: "bot-1", messageId: "message-1", token: "edit-1", text: "  Revised\n" },
    { type: "cancel", botId: "bot-1", messageId: "message-1", token: "edit-1" },
    { type: "renew", botId: "bot-1", messageId: "message-1", token: "edit-1" },
    { type: "remove", botId: "bot-1", messageId: "message-1" },
    { type: "reorder", order: [{ botId: "bot-2", messageId: "message-1" }] },
    { type: "steer", botId: "bot-1", messageId: "message-1" },
  ])(
    "preserves the $type action and lets the resource RPC assign the request id",
    async (action) => {
      const calls: Parameters<FeatureRpcRequest>[0][] = [];
      const response = { requestId: "generated-1", error: "Queue item unavailable" };
      const client = new DaemonResourceRpcClient(async (request) => {
        calls.push(request);
        return response;
      });
      expect(await client.mutateLarkRelayQueue({ agentId: "agent-1", action })).toBe(response);
      expect(calls).toEqual([
        {
          requestId: undefined,
          message: { type: "channel.lark.queue.mutate.request", agentId: "agent-1", action },
          responseType: "channel.lark.queue.mutate.response",
          timeout: 180_000,
        },
      ]);
    },
  );

  test("propagates resource transport failures without changing queue state", async () => {
    const error = new Error("Disconnected");
    const client = new DaemonResourceRpcClient(async () => {
      throw error;
    });
    await expect(
      client.mutateLarkRelayQueue({
        agentId: "agent-1",
        action: { type: "remove", botId: "bot-1", messageId: "message-1" },
      }),
    ).rejects.toBe(error);
  });
});
