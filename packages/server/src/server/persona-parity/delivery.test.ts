import { expect, test } from "vitest";
import {
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
} from "@getpaseo/protocol/messages";
import { SessionDelivery } from "../session/owned-subscriptions/index.js";
import { SessionAuthorization } from "../authorization/index.js";
import { isReply } from "../session/owned-subscriptions/replies.js";

test.each(["query", "mutate"] as const)(
  "%s replies require the nested request ID, module, operation and lane",
  async (lane) => {
    const source = {},
      other = {};
    const sent: unknown[] = [];
    const delivery = new SessionDelivery((socket, message) => sent.push({ socket, message }));
    delivery.attach(source, true);
    delivery.attach(other, true);
    const request = SessionInboundMessageSchema.parse({
      type: `persona.${lane}.request`,
      payload: {
        requestId: "same-id",
        module: "inbox",
        operation: "capabilities",
      },
    });
    const response = SessionOutboundMessageSchema.parse({
      type: `persona.${lane}.response`,
      payload: {
        requestId: "same-id",
        module: "inbox",
        operation: "capabilities",
        result: null,
      },
    });
    try {
      await delivery.request(source, request, async () => {
        for (const payload of [
          { requestId: "wrong-id", module: "inbox", operation: "capabilities" },
          {
            requestId: "same-id",
            module: "domains",
            operation: "capabilities",
          },
          { requestId: "same-id", module: "inbox", operation: "list" },
        ]) {
          const wrong = SessionOutboundMessageSchema.parse({
            ...response,
            payload: { ...payload, result: null },
          });
          expect(delivery.permits(source, delivery.authorizeReply(wrong, source))).toBe(false);
          expect(delivery.reply(wrong)).toBe(false);
        }
        const wrongLane = SessionOutboundMessageSchema.parse({
          ...response,
          type: `persona.${lane === "query" ? "mutate" : "query"}.response`,
        });
        expect(delivery.reply(wrongLane)).toBe(false);
        expect(delivery.permits(other, delivery.authorizeReply(response, other))).toBe(false);
        expect(delivery.reply(response)).toBe(true);
      });
      expect(sent).toEqual([{ socket: source, message: response }]);
      expect(delivery.reply(response)).toBe(false);
    } finally {
      await delivery.close();
    }
  },
);

test("conventional, exceptional, status and RPC error replies retain correlation", () => {
  const request = SessionInboundMessageSchema.parse({
    type: "ping",
    requestId: "old-id",
  });
  const pong = SessionOutboundMessageSchema.parse({
    type: "pong",
    payload: { requestId: "old-id", serverReceivedAt: 1, serverSentAt: 2 },
  });
  expect(isReply(request, pong)).toBe(true);
  expect(
    isReply(request, {
      ...pong,
      payload: { ...pong.payload, requestId: "other-id" },
    } as typeof pong),
  ).toBe(false);
  const query = SessionInboundMessageSchema.parse({
    type: "persona.query.request",
    payload: { requestId: "old-id", module: "inbox", operation: "list" },
  });
  expect(
    isReply(
      request,
      SessionOutboundMessageSchema.parse({
        type: "persona.query.response",
        payload: {
          requestId: "old-id",
          module: "inbox",
          operation: "list",
          result: [],
        },
      }),
    ),
  ).toBe(false);
  expect(isReply(query, pong)).toBe(false);
  const restart = SessionInboundMessageSchema.parse({
    type: "restart_server_request",
    requestId: "old-id",
  });
  const status = SessionOutboundMessageSchema.parse({
    type: "status",
    payload: {
      status: "restart_requested",
      requestId: "old-id",
      clientId: "client",
    },
  });
  expect(isReply(restart, status)).toBe(true);
  expect(isReply(request, status)).toBe(false);
  const error = SessionOutboundMessageSchema.parse({
    type: "rpc_error",
    payload: { requestId: "old-id", requestType: "ping", error: "Denied" },
  });
  expect(isReply(request, error)).toBe(true);
  expect(isReply(restart, error)).toBe(false);
});

test("modern source delivery recognizes the exact registered nested persona reply", async () => {
  const source = {},
    other = {};
  const delivery = new SessionDelivery(() => {});
  delivery.attach(source, true);
  delivery.attach(other, true);
  const request = SessionInboundMessageSchema.parse(
    JSON.parse(
      JSON.stringify({
        type: "persona.query.request",
        payload: { requestId: "nested-1", module: "inbox", operation: "list" },
      }),
    ),
  );
  const response = SessionOutboundMessageSchema.parse(
    JSON.parse(
      JSON.stringify({
        type: "persona.query.response",
        payload: {
          requestId: "nested-1",
          module: "inbox",
          operation: "list",
          result: [],
        },
      }),
    ),
  );
  try {
    await delivery.request(source, request, async () => {
      const proven = delivery.authorizeReply(response, source);
      expect(delivery.permits(other, proven)).toBe(false);
      expect(delivery.permits(source, proven)).toBe(true);
    });
    expect(delivery.permits(source, response)).toBe(false);
  } finally {
    await delivery.close();
  }
});

test("shared read/manage authorization respects request scopes and revocation", () => {
  const auth = new SessionAuthorization(["daemon.read"], ["persona.query.*"]);
  expect(auth.allowsInbound({ type: "persona.query.request" })).toBe(true);
  expect(auth.allowsInbound({ type: "persona.mutate.request" })).toBe(false);
  auth.replacePermissions(["daemon.read", "daemon.manage"]);
  expect(auth.allowsInbound({ type: "persona.mutate.request" })).toBe(false);
  auth.replaceScopes(["persona.*"]);
  expect(auth.allowsInbound({ type: "persona.mutate.request" })).toBe(true);
  auth.replaceScopes([]);
  expect(auth.allowsInbound({ type: "persona.query.request" })).toBe(false);
});

test("detached modern sources cannot deliver late Persona replies", async () => {
  const source = {};
  const sent: unknown[] = [];
  const delivery = new SessionDelivery((_socket, message) => sent.push(message));
  delivery.attach(source, true);
  const request = SessionInboundMessageSchema.parse({
    type: "persona.query.request",
    payload: { requestId: "detached", module: "inbox", operation: "list" },
  });
  const response = SessionOutboundMessageSchema.parse({
    type: "persona.query.response",
    payload: { ...("payload" in request ? request.payload : {}), result: [] },
  });
  try {
    await delivery.request(source, request, async () => {
      await delivery.detach(source);
      expect(delivery.requestSignal.aborted).toBe(true);
      expect(delivery.permits(source, delivery.authorizeReply(response, source))).toBe(false);
      expect(delivery.reply(response)).toBe(true);
    });
    expect(sent).toEqual([]);
  } finally {
    await delivery.close();
  }
});

test("Persona wire readers tolerate future fields without changing the documented payload", () => {
  const request = {
    type: "persona.query.request",
    payload: {
      requestId: "future",
      module: "inbox",
      operation: "list",
      future: true,
    },
    future: true,
  };
  expect(SessionInboundMessageSchema.parse(request)).toEqual({
    type: request.type,
    payload: { requestId: "future", module: "inbox", operation: "list" },
  });
  const response = {
    type: "persona.query.response",
    payload: {
      requestId: "future",
      module: "inbox",
      operation: "list",
      result: [{ nested: [null, false] }],
      future: true,
    },
    future: true,
  };
  expect(SessionOutboundMessageSchema.parse(response)).toEqual({
    type: response.type,
    payload: {
      requestId: "future",
      module: "inbox",
      operation: "list",
      result: [{ nested: [null, false] }],
    },
  });
});
