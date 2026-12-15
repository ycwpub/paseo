import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { DaemonClient, DaemonRpcError, type DaemonTransport } from "./daemon-client.js";
import { DaemonClientCore } from "./daemon-client-core.js";
import { validateWSOutboundMessage } from "@getpaseo/protocol/validation/ws-outbound";
import {
  createPaseoApi,
  type PaseoApi,
  type ArkConnectionOperation,
  type ArkConnectionResult,
} from "./index.js";

const clients: DaemonClient[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  vi.useRealTimers();
});

async function connect() {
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
    close: () => {},
    onMessage: (handler) => {
      receive = handler;
      return () => {};
    },
    onOpen: (handler) => {
      open = handler;
      return () => {};
    },
    onClose: () => () => {},
    onError: () => () => {},
  };
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "ark-test",
    reconnect: { enabled: false },
    transportFactory: () => transport,
  });
  clients.push(client);
  const ready = client.connect();
  open();
  const respond = (message: unknown) => receive(JSON.stringify({ type: "session", message }));
  respond({
    type: "status",
    payload: { status: "server_info", serverId: "ark-host", hostname: null, version: null },
  });
  await ready;
  sent.length = 0;
  return { client, sent, respond };
}

const result = { connections: {}, providerIds: [], saved: false };
const response = (requestId: string, value: unknown = result, error: string | null = null) => ({
  type: "ark_connection_response",
  payload: { requestId, result: value, error },
});

describe("manageArkConnection", () => {
  it("correlates independent gateway actions and validates the generated response", async () => {
    const f = await connect();
    const first = f.client.requestModelGateway({
      type: "install",
      port: 4600,
      providerIds: ["ark-test"],
    });
    const second = f.client.requestModelGateway({ type: "status" });
    const installed = {
      stage: "python",
      port: 4600,
      providerIds: ["ark-test"],
      running: false,
      supported: true,
      directory: "/independent",
    };
    const reply = (index: number, value: unknown) => ({
      type: "model_gateway.manage.response",
      payload: { requestId: f.sent[index]!.requestId, result: value, error: null },
    });
    expect(f.sent[0]).toMatchObject({
      type: "model_gateway.manage.request",
      action: { type: "install", port: 4600 },
    });
    expect(
      validateWSOutboundMessage({ type: "session", message: reply(0, installed) }).success,
    ).toBe(true);
    expect(
      validateWSOutboundMessage({
        type: "session",
        message: reply(0, { ...installed, stage: "unknown" }),
      }).success,
    ).toBe(false);
    f.respond(reply(1, { ...installed, stage: "ready" }));
    f.respond(reply(0, installed));
    await expect(first).resolves.toMatchObject({ result: installed, error: null });
    await expect(second).resolves.toMatchObject({ result: { stage: "ready" }, error: null });
  });

  it.each(["test", "save"] as const)(
    "allows %s verification to take longer than the normal RPC deadline",
    async (action) => {
      const f = await connect();
      vi.useFakeTimers();
      const pending = f.client.manageArkConnection(
        { action, connection: { endpoint: "ep-test", api_key: "ARK_API_KEY", agents: ["codex"] } },
        "ark-slow",
      );
      let settled = false;
      void pending.then(
        () => {
          settled = true;
          return settled;
        },
        () => {
          settled = true;
          return settled;
        },
      );
      await vi.advanceTimersByTimeAsync(90_000);
      expect(settled).toBe(false);
      f.respond(response("ark-slow"));
      await expect(pending).resolves.toEqual(result);
    },
  );

  it("bounds verification requests to 120 seconds", async () => {
    const f = await connect();
    vi.useFakeTimers();
    const pending = f.client.manageArkConnection(
      { action: "test", connectionId: "ark-test" },
      "ark-deadline",
    );
    let failure: unknown;
    void pending.catch((error: unknown) => {
      failure = error;
    });
    await vi.advanceTimersByTimeAsync(119_999);
    expect(failure).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).rejects.toMatchObject({
      code: "DAEMON_REQUEST_TIMEOUT",
      message: "No response to ark_connection_request after 120000ms",
    });
  });

  it("validates saved connection identity and typed diagnostics with the generated wire validator", () => {
    const saved = {
      id: "ark-test",
      endpoint: "ep-test",
      api_key: "ARK_API_KEY",
      agents: ["codex"],
      base_url: "https://ark-cn-beijing.bytedance.net/api/v3",
      wire_api: "responses",
      addTerminal: false,
    };
    const diagnostic = {
      credential: { envVar: "ARK_API_KEY", status: "available" },
      agents: [{ agent: "codex", status: "available" }],
      model: { model: "doubao", source: "response" },
      warnings: [],
      verified: true,
    };
    const valid = { ...result, connections: { "ark-test": saved }, diagnostic };
    const validate = (value: unknown) =>
      validateWSOutboundMessage({ type: "session", message: response("ark-validated", value) });
    expect(validate(valid).success).toBe(true);
    expect(validate({ ...valid, connections: null }).success).toBe(false);
    expect(validate({ ...valid, connections: { "ark-test": null } }).success).toBe(false);
    expect(validate({ ...valid, connections: { "ark-other": saved } }).success).toBe(false);
    expect(
      validate({
        ...valid,
        diagnostic: { ...diagnostic, credential: { envVar: "ARK_API_KEY", status: "invalid" } },
      }).success,
    ).toBe(false);
    expect(
      validate({ ...valid, connections: { "ark-test": { ...saved, api_key: "sk-secret" } } })
        .success,
    ).toBe(false);
  });

  it("exposes the typed operation on core, inherited runtime client and public API", () => {
    expectTypeOf<DaemonClientCore["manageArkConnection"]>().toEqualTypeOf<
      DaemonClient["manageArkConnection"]
    >();
    expectTypeOf<PaseoApi["manageArkConnection"]>().toEqualTypeOf<
      (operation: ArkConnectionOperation, requestId?: string) => Promise<ArkConnectionResult>
    >();
    expect(typeof DaemonClientCore.prototype.manageArkConnection).toBe("function");
  });

  it("normalizes drafts before transmission and returns the result", async () => {
    const f = await connect();
    const pending = f.client.manageArkConnection(
      {
        action: "check",
        connection: { endpoint: "ep-test", api_key: "ARK_API_KEY", agents: ["codex"] },
      },
      "ark-exact",
    );
    expect(f.sent).toEqual([
      {
        type: "ark_connection_request",
        requestId: "ark-exact",
        operation: {
          action: "check",
          connection: {
            endpoint: "ep-test",
            api_key: "ARK_API_KEY",
            agents: ["codex"],
            base_url: "https://ark-cn-beijing.bytedance.net/api/v3",
            wire_api: "responses",
            addTerminal: false,
          },
        },
      },
    ]);
    f.respond(response("ark-exact"));
    await expect(pending).resolves.toEqual(result);
  });

  it("supports the public API and generates a request id", async () => {
    const f = await connect();
    const api = createPaseoApi(f.client);
    try {
      const pending = api.manageArkConnection({ action: "remove", connectionId: "ark-test" });
      expect(f.sent[0]?.requestId).toEqual(expect.any(String));
      f.respond(response(f.sent[0]!.requestId as string));
      await expect(pending).resolves.toEqual(result);
    } finally {
      await api.dispose();
    }
  });

  it("rejects invalid actions and literal credentials without sending", async () => {
    const f = await connect();
    await expect(f.client.manageArkConnection({ action: "save" })).rejects.toThrow();
    await expect(
      f.client.manageArkConnection({
        action: "check",
        connection: { endpoint: "ep-test", api_key: "sk-secret", agents: ["codex"] },
      }),
    ).rejects.toThrow();
    expect(f.sent).toEqual([]);
  });

  it("correlates concurrent requests and ignores unrelated responses", async () => {
    const f = await connect();
    const first = f.client.manageArkConnection(
      { action: "check", connectionId: "ark-test" },
      "ark-first",
    );
    const second = f.client.manageArkConnection(
      { action: "test", connectionId: "ark-test" },
      "ark-second",
    );
    f.respond(response("unrelated"));
    f.respond(response("ark-second", { ...result, saved: true }));
    f.respond(response("ark-first"));
    await expect(first).resolves.toEqual(result);
    await expect(second).resolves.toEqual({ ...result, saved: true });
  });

  it("rejects application errors", async () => {
    const f = await connect();
    const pending = f.client.manageArkConnection(
      { action: "remove", connectionId: "ark-test" },
      "ark-error",
    );
    f.respond(response("ark-error", null, "Connection not found"));
    await expect(pending).rejects.toThrow("Connection not found");
  });

  it("rejects an empty successful result", async () => {
    const f = await connect();
    const pending = f.client.manageArkConnection(
      { action: "check", connectionId: "ark-test" },
      "ark-empty",
    );
    f.respond(response("ark-empty", null));
    await expect(pending).rejects.toThrow("Ark connection response did not include a result");
  });

  it("preserves generic RPC errors from older or failing daemons", async () => {
    const f = await connect();
    const pending = f.client.manageArkConnection(
      { action: "check", connectionId: "ark-test" },
      "ark-rpc-error",
    );
    f.respond({
      type: "rpc_error",
      payload: {
        requestId: "ark-rpc-error",
        requestType: "ark_connection_request",
        code: "handler_error",
        error: "Unsupported request",
      },
    });
    await expect(pending).rejects.toBeInstanceOf(DaemonRpcError);
  });
});
