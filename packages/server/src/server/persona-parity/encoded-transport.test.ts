import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { expect, test, vi } from "vitest";
import { DaemonClient, type DaemonTransport } from "../../../../client/src/daemon-client.js";
import { SessionInboundMessageSchema } from "@getpaseo/protocol/messages";
import {
  PERSONA_OPERATIONS,
  type PersonaModule,
  type PersonaRequest,
} from "@getpaseo/protocol/persona-rpc";
import { openDaemonDatabase } from "../database/index.js";
import { SessionDelivery } from "../session/owned-subscriptions/index.js";
import { PersonaParityRuntime, personaParitySchemas } from "./runtime.js";

async function clientFixture(
  respond: (request: PersonaRequest, receive: (message: unknown) => void) => void | Promise<void>,
  installed = true,
) {
  let onOpen = () => {};
  let onMessage: Parameters<DaemonTransport["onMessage"]>[0] = () => {};
  let onClose: Parameters<DaemonTransport["onClose"]>[0] = () => {};
  const requests: PersonaRequest[] = [];
  const receive = (message: unknown) => {
    void onMessage(JSON.stringify({ type: "session", message }), false);
  };
  const client = new DaemonClient({
    url: "ws://persona.test",
    clientId: "persona-client",
    reconnect: { enabled: false },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    transportFactory: () => ({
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
      close() {},
      async send(data) {
        if (typeof data !== "string") return;
        const envelope = JSON.parse(data);
        if (envelope.type !== "session") return;
        const request = SessionInboundMessageSchema.parse(envelope.message);
        if (request.type !== "persona.query.request" && request.type !== "persona.mutate.request")
          return;
        expect(Object.keys(envelope.message).sort()).toEqual(["payload", "type"]);
        requests.push(request);
        await respond(request, receive);
      },
    }),
  });
  const connected = client.connect();
  onOpen();
  receive({
    type: "status",
    payload: {
      status: "server_info",
      serverId: "persona-server",
      features: installed ? { personaParity: true } : {},
    },
  });
  await connected;
  return { client, requests, disconnect: () => onClose({ code: 1006 }) };
}

test("encoded modern delivery and public wrappers round-trip real storage and errors", async () => {
  const root = mkdtempSync(join(tmpdir(), "persona-transport-"));
  const database = openDaemonDatabase({
    path: join(root, "paseo.db"),
    modules: personaParitySchemas,
    logger: pino({ level: "silent" }),
  });
  const runtime = new PersonaParityRuntime({ database, root });
  const source = {},
    other = {};
  let receive: (message: unknown) => void = () => {};
  const delivery = new SessionDelivery((socket, message) => {
    expect(socket).toBe(source);
    expect(delivery.permits(other, message)).toBe(false);
    receive(message);
  });
  delivery.attach(source, true);
  delivery.attach(other, true);
  const fixture = await clientFixture(async (request, listener) => {
    receive = listener;
    await delivery.request(source, request, async () => {
      const response = await runtime.dispatch(request, {
        principalId: "transport-owner",
        allows: () => !delivery.requestSignal.aborted,
      });
      const proven = delivery.authorizeReply(response, source);
      expect(delivery.permits(source, proven)).toBe(true);
      expect(delivery.permits(other, proven)).toBe(false);
      expect(delivery.reply(response)).toBe(true);
    });
  });
  try {
    for (const module of Object.keys(PERSONA_OPERATIONS) as PersonaModule[]) {
      expect(
        await fixture.client.personaQuery(module, "capabilities", undefined, {
          requestId: module,
        }),
      ).toMatchObject({ storage: true, nativeBridge: false });
    }
    const todo = await fixture.client.personaMutate(
      "personal-tasks",
      "createTodo",
      { title: "Encoded transport task" },
      { requestId: "create", timeout: 1000 },
    );
    expect(todo).toMatchObject({
      title: "Encoded transport task",
      ownerId: "transport-owner",
    });
    expect(await fixture.client.personaQuery("personal-tasks", "listTodos")).toEqual([todo]);
    await expect(
      fixture.client.personaMutate("extension-compatibility", "start", {}),
    ).rejects.toMatchObject({ code: "UNAVAILABLE" });
    await expect(
      fixture.client.personaQuery("inbox", "list", { ownerId: "intruder" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(fixture.requests[0].payload).not.toHaveProperty("input");
    expect(
      fixture.requests.find((request) => request.payload.requestId === "create"),
    ).toMatchObject({
      type: "persona.mutate.request",
      payload: {
        module: "personal-tasks",
        operation: "createTodo",
        input: { title: "Encoded transport task" },
      },
    });
  } finally {
    await fixture.client.close();
    await delivery.close();
    await runtime.close();
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test.each(["module", "operation"] as const)(
  "public wrapper rejects mismatched %s",
  async (field) => {
    const fixture = await clientFixture((request, receive) =>
      receive({
        type: request.type.replace(/\.request$/, ".response"),
        payload: { ...request.payload, [field]: "wrong", result: [] },
      }),
    );
    try {
      await expect(
        fixture.client.personaQuery("inbox", "list", undefined, {
          requestId: "correlated",
        }),
      ).rejects.toThrow("correlation");
    } finally {
      await fixture.client.close();
    }
  },
);

test("public mutation wrapper returns JSON null and keeps the documented payload", async () => {
  const fixture = await clientFixture((request, receive) =>
    receive({
      type: "persona.mutate.response",
      payload: {
        requestId: request.payload.requestId,
        module: request.payload.module,
        operation: request.payload.operation,
        result: null,
      },
    }),
  );
  try {
    expect(
      await fixture.client.personaMutate(
        "inbox",
        "createFolder",
        { name: "Saved" },
        { requestId: "mutation" },
      ),
    ).toBeNull();
    expect(fixture.requests).toEqual([
      {
        type: "persona.mutate.request",
        payload: {
          requestId: "mutation",
          module: "inbox",
          operation: "createFolder",
          input: { name: "Saved" },
        },
      },
    ]);
  } finally {
    await fixture.client.close();
  }
});

test("public wrappers reject capability and wrong-lane requests before sending", async () => {
  const fixture = await clientFixture(() => {}, false);
  try {
    expect(fixture.client.supportsPersonaParity()).toBe(false);
    await expect(fixture.client.personaQuery("inbox", "list")).rejects.toMatchObject({
      code: "UNAVAILABLE",
    });
    await expect(fixture.client.personaMutate("inbox", "createFolder")).rejects.toMatchObject({
      code: "UNAVAILABLE",
    });
    expect(fixture.requests).toEqual([]);
  } finally {
    await fixture.client.close();
  }
  const installed = await clientFixture(() => {});
  try {
    await expect(installed.client.personaQuery("inbox", "merge")).rejects.toMatchObject({
      code: "INVALID_OPERATION",
    });
    await expect(installed.client.personaMutate("inbox", "list")).rejects.toMatchObject({
      code: "INVALID_OPERATION",
    });
    expect(installed.requests).toEqual([]);
  } finally {
    await installed.client.close();
  }
});

test.each(["requestId", "lane"] as const)(
  "wrong %s cannot resolve a pending public request",
  async (field) => {
    const fixture = await clientFixture((request, receive) =>
      receive({
        type: field === "lane" ? "persona.mutate.response" : "persona.query.response",
        payload: {
          ...request.payload,
          requestId: field === "requestId" ? "other" : request.payload.requestId,
          result: [],
        },
      }),
    );
    vi.useFakeTimers();
    try {
      const pending = fixture.client.personaQuery("inbox", "list", undefined, {
        requestId: "pending",
        timeout: 50,
      });
      const rejected = expect(pending).rejects.toThrow(
        "No response to persona.query.request after 50ms",
      );
      await vi.advanceTimersByTimeAsync(51);
      await rejected;
    } finally {
      await fixture.client.close();
      vi.useRealTimers();
    }
  },
);

test("disconnect rejects a pending nested Persona request", async () => {
  const fixture = await clientFixture(() => {});
  try {
    const pending = fixture.client.personaQuery("inbox", "list", undefined, {
      requestId: "disconnect",
    });
    const rejected = expect(pending).rejects.toThrow(/connection|transport/i);
    await vi.waitFor(() => expect(fixture.requests).toHaveLength(1));
    fixture.disconnect();
    await rejected;
  } finally {
    await fixture.client.close();
  }
});

test("generated validation failures reject the matching request", async () => {
  const fixture = await clientFixture((request, receive) =>
    receive({
      type: "persona.query.response",
      payload: { ...request.payload, error: { code: 123, message: "Invalid" } },
    }),
  );
  try {
    await expect(
      fixture.client.personaQuery("inbox", "list", undefined, {
        requestId: "malformed",
      }),
    ).rejects.toThrow("validation");
  } finally {
    await fixture.client.close();
  }
});
