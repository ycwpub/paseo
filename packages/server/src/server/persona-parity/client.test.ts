import { expect, test } from "vitest";
import { DaemonClient, type DaemonTransport } from "../../../../client/src/daemon-client.js";
import { SessionInboundMessageSchema } from "@getpaseo/protocol/messages";
import { PersonaRpcClient } from "../../../../client/src/persona-rpc-client.js";
import { validateWSOutboundMessage } from "@getpaseo/protocol/validation/ws-outbound";

test.each(["query", "mutate"] as const)(
  "generated %s validator accepts nested JSON results",
  (lane) => {
    const envelope = JSON.parse(
      JSON.stringify({
        type: "session",
        message: {
          type: `persona.${lane}.response`,
          payload: {
            requestId: "nested-json",
            module: "inbox",
            operation: "capabilities",
            result: {
              storage: true,
              rows: [{ id: 1, state: null, tags: ["ready", false] }],
            },
          },
        },
      }),
    );
    expect(validateWSOutboundMessage(envelope)).toMatchObject({
      success: true,
      data: envelope,
    });
  },
);

test("client uses the exact nested wire payload and correlates registered replies", async () => {
  let onOpen = () => {};
  let onMessage: Parameters<DaemonTransport["onMessage"]>[0] = () => {};
  const requests: unknown[] = [];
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
    close() {},
    send(data) {
      if (typeof data !== "string") return;
      const envelope = JSON.parse(data);
      if (envelope.type !== "session") return;
      const request = SessionInboundMessageSchema.parse(envelope.message);
      if (request.type !== "persona.query.request" && request.type !== "persona.mutate.request")
        return;
      requests.push(request);
      expect(Object.keys(request).sort()).toEqual(["payload", "type"]);
      onMessage(
        JSON.stringify({
          type: "session",
          message: {
            type: request.type.replace(".request", ".response"),
            payload: {
              requestId: request.payload.requestId,
              module: request.payload.module,
              operation: request.payload.operation,
              result: { storage: true },
            },
          },
        }),
        false,
      );
    },
  };
  const client = new DaemonClient({
    url: "ws://persona.test",
    clientId: "persona-client",
    transportFactory: () => transport,
    reconnect: { enabled: false },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  });
  try {
    const connected = client.connect();
    onOpen();
    onMessage(
      JSON.stringify({
        type: "session",
        message: {
          type: "status",
          payload: {
            status: "server_info",
            serverId: "server-1",
            features: { personaParity: true },
          },
        },
      }),
      false,
    );
    await connected;
    expect(client.supportsPersonaParity()).toBe(true);
    expect(
      await client.personaQuery("personal-tasks", "capabilities", {}, { requestId: "persona-1" }),
    ).toEqual({ storage: true });
    expect(requests).toHaveLength(1);
  } finally {
    await client.close();
  }
});
test("client rejects unavailable capability, wrong lane, mismatched response and remote error", async () => {
  const send = async () => ({
    requestId: "id",
    module: "inbox",
    operation: "list",
    result: [],
  });
  await expect(
    new PersonaRpcClient(send, () => false).query("inbox", "list"),
  ).rejects.toMatchObject({ code: "UNAVAILABLE" });
  await expect(
    new PersonaRpcClient(send, () => true).query("inbox", "merge"),
  ).rejects.toMatchObject({ code: "INVALID_OPERATION" });
  await expect(
    new PersonaRpcClient(send, () => true).query(
      "personal-tasks",
      "listTodos",
      {},
      { requestId: "id" },
    ),
  ).rejects.toThrow("correlation");
  await expect(
    new PersonaRpcClient(
      async () => ({
        requestId: "id",
        module: "inbox",
        operation: "list",
        error: { code: "FORBIDDEN", message: "Denied" },
      }),
      () => true,
    ).query("inbox", "list", {}, { requestId: "id" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
