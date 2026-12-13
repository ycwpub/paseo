import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import pino from "pino";
import * as lark from "@larksuiteoapi/node-sdk";
import { expect, test, vi } from "vitest";
import { LarkChannelStore } from "../channels/lark/lark-channel-store.js";
import { LarkChannelService } from "../channels/lark/lark-channel-service.js";
import { OfficialLarkChannelClientAdapter } from "../channels/lark/lark-client-adapter.js";
import { openDaemonDatabase } from "../database/index.js";
import { PersonaParityRuntime, personaParitySchemas } from "./runtime.js";
import { daemonChannelBindings } from "./daemon-channels.js";

test("the runtime binds the real original Lark store and SDK without wire credentials", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "persona-lark-runtime-")),
    logger = pino({ level: "silent" });
  const store = await LarkChannelStore.open({ paseoHome: root, logger });
  const bot = await store.configure({
    name: "Original",
    appId: "app",
    appSecret: "trusted fixture credential",
  });
  await store.setEnabled(bot.id, true);
  let withdrawn = false;
  const network = vi.spyOn(lark.Client.prototype, "request").mockImplementation(
    async () =>
      ({
        code: 0,
        data: {
          items: [
            {
              message_id: "om_native",
              chat_id: "oc_native",
              msg_type: "text",
              create_time: "100",
              update_time: withdrawn ? "200" : "100",
              deleted: withdrawn,
              body: { content: JSON.stringify({ text: "native original" }) },
              sender: { id_type: "open_id", id: "ou_sender" },
              thread_id: "omt_native",
            },
          ],
        },
      }) as never,
  );
  const service = new LarkChannelService({
    paseoHome: root,
    store,
    logger,
    adapter: new OfficialLarkChannelClientAdapter({ logger }),
    agentManager: { subscribe: () => () => {} },
    agentStorage: {},
    agentMessages: { sendDirect: vi.fn() },
    createAgent: vi.fn(),
    assistantStore: {},
    teamStore: {},
    host: { emitStatusChanged: vi.fn() },
    userOAuthService: {
      getStatus: () => ({
        appId: "app",
        authorized: true,
        openId: "ou_owner",
        scope: "im:message:readonly im:message.group_msg:get_as_user",
      }),
      getValidUserAccessToken: async () => "original fixture oauth",
    },
  } as never);
  const database = openDaemonDatabase({
    path: path.join(root, "daemon.db"),
    modules: personaParitySchemas,
    logger,
  });
  const bindings = daemonChannelBindings({
    routes: [
      {
        kind: "lark",
        connectorId: "lark",
        account: "app",
        credentialRef: "configured",
        actorId: "ou_owner",
        botId: bot.id,
        chatId: "oc_native",
        chatType: "group",
      },
    ],
    allows: () => true,
    resolvePermission: async () => null,
    lark: () => service,
    wecom: () => undefined,
  });
  const runtime = new PersonaParityRuntime({
    root,
    database,
    connectorFactories: bindings.factories,
    inboxDelivery: bindings.delivery,
  });
  const call = (operation: string, input: Record<string, unknown>, mutate = true) =>
    runtime.dispatch(
      {
        type: mutate ? "persona.mutate.request" : "persona.query.request",
        payload: { requestId: "lark", module: "connector-runtime", operation, input },
      },
      { principalId: "owner", allows: () => true },
    );
  try {
    expect(
      (
        await call("configure", {
          connectorId: "lark",
          account: "app",
          credentialRef: "configured",
          kind: "lark",
          settings: {},
          enabled: true,
        })
      ).payload.error,
    ).toBeUndefined();
    expect((await call("sync", { connectorId: "lark", limit: 10 })).payload.error).toBeUndefined();
    const item = runtime.inbox.list({ ownerId: "owner", scopeId: "personal:owner" })[0]!;
    expect(item).toMatchObject({
      body: "native original",
      provenance: { sender: "ou_sender", threadId: "omt_native" },
    });
    expect((await call("discover", {}, false)).payload.result).toMatchObject([
      { capabilities: ["read"] },
    ]);
    expect(
      (await call("query", { connectorId: "lark", operation: "actions", args: {} }, false)).payload
        .error?.code,
    ).toBe("INVALID_INPUT");
    expect(
      (
        await call("configure", {
          connectorId: "forged",
          account: "app",
          credentialRef: "configured",
          kind: "lark",
          settings: { token: "wire credential" },
          enabled: true,
        })
      ).payload.error,
    ).toBeDefined();
    withdrawn = true;
    // Restart the read from the retained original source; updates retain the same identity.
    const source = runtime.sources.list({ ownerId: "owner", scopeId: "personal:owner" })[0]!;
    const adapter = await bindings.factories.lark!(source);
    const page = await adapter.readPage({ cursor: null, limit: 10 });
    expect(page.events[0]).toMatchObject({
      body: "Message withdrawn",
      provenance: { deleted: true },
    });
    await store.setEnabled(bot.id, false);
    await expect(adapter.readPage({ cursor: null, limit: 10 })).rejects.toThrow(/authority/);
  } finally {
    await runtime.close();
    database.close();
    network.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});
