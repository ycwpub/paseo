import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as lark from "@larksuiteoapi/node-sdk";
import pino from "pino";
import { afterEach, expect, it, vi } from "vitest";
import { LarkChannelService } from "./lark-channel-service.js";
import { LarkChannelStore } from "./lark-channel-store.js";
import { OfficialLarkChannelClientAdapter } from "./lark-client-adapter.js";
import {
  ChannelOriginalsAdapter,
  type ChannelOriginalsBinding,
  type ChannelOriginalPermission,
} from "../../persona-parity/channel-originals.js";
import { createOriginalsConnector } from "../../connector-runtime/originals-connector.js";
import { openDaemonDatabase, type DaemonDatabase } from "../../database/index.js";
import { PersonalInboxService } from "../../personal-inbox/service.js";
import { personalInboxSchema } from "../../personal-inbox/schema.js";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).toReversed()) await close();
  vi.restoreAllMocks();
});

async function fixture() {
  const home = mkdtempSync(path.join(tmpdir(), "paseo-lark-originals-"));
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  const logger = pino({ level: "silent" });
  const store = await LarkChannelStore.open({ paseoHome: home, logger });
  const bot = await store.configure({
    name: "Existing",
    appId: "app",
    appSecret: "existing-secret",
  });
  await store.setEnabled(bot.id, true);
  let raw = {
    message_id: "om_original",
    chat_id: "oc_original",
    msg_type: "text",
    create_time: "100",
    update_time: "100",
    body: { content: JSON.stringify({ text: "original, not a bot summary" }) },
    sender: { id_type: "open_id", id: "ou_sender" },
    thread_id: "omt_original",
  };
  let loseAck = false;
  // Keep the real channel, adapter and SDK transport. Only the SDK network boundary is mocked.
  const network = vi.spyOn(lark.Client.prototype, "request").mockImplementation(async (input) => {
    const request = input as { method: string; url: string };
    if (request.method === "GET") return { code: 0, data: { items: [raw] } } as never;
    if (loseAck) throw new Error("network ACK lost");
    return { code: 0, data: { message_id: "om_sent" } } as never;
  });
  let actorId = "ou_owner";
  let live = true;
  let permission: ChannelOriginalPermission | null = null;
  const scopes = "im:message:readonly im:message.group_msg:get_as_user";
  const oauth = {
    getStatus: vi.fn(() => ({ appId: "app", authorized: true, openId: actorId, scope: scopes })),
    getValidUserAccessToken: vi.fn(async () => "existing-user-token"),
  };
  const service = new LarkChannelService({
    paseoHome: home,
    store,
    adapter: new OfficialLarkChannelClientAdapter({ logger }),
    agentManager: { subscribe: vi.fn(() => () => {}) },
    agentStorage: {},
    agentMessages: { sendDirect: vi.fn() },
    createAgent: vi.fn(),
    assistantStore: {},
    teamStore: {},
    logger,
    host: { emitStatusChanged: vi.fn() },
    userOAuthService: oauth,
  } as unknown as ConstructorParameters<typeof LarkChannelService>[0]);
  const binding: ChannelOriginalsBinding = {
    ownerId: "owner",
    scopeId: "personal:owner",
    account: "app",
    credentialRef: "configured-lark",
    actorId: "ou_owner",
    allows: () => live,
    resolvePermission: vi.fn(async () => permission),
  };
  const port = service.createOriginalsPort({
    binding,
    botId: bot.id,
    chatId: "oc_original",
    chatType: "group",
  });
  let adapter = new ChannelOriginalsAdapter({ binding, port });
  const context = { ownerId: binding.ownerId, scopeId: binding.scopeId };
  let database: DaemonDatabase;
  const open = () => {
    database = openDaemonDatabase({
      path: path.join(home, "inbox.db"),
      modules: [personalInboxSchema],
      logger,
    });
    return new PersonalInboxService({ database, now: () => 100, deliveryAdapter: adapter });
  };
  let inbox = open();
  cleanup.push(() => database.close());
  const connector = createOriginalsConnector({
    id: "lark-originals",
    kind: "lark",
    account: "app",
    port: adapter,
  });
  const page = await connector.readPage({ cursor: null, limit: 10 });
  await inbox.ingestBatch({
    ...context,
    kind: "lark",
    account: "app",
    expectedCursor: null,
    ...page,
  });
  const item = inbox.list(context)[0]!;
  const send = {
    ...context,
    key: item.key,
    expectedVersion: item.version,
    expectedRevision: item.revision,
    actionId: "action",
    permissionRequestId: "original-permission",
    body: "authorized answer",
  };
  permission = {
    ...context,
    requestId: send.permissionRequestId,
    actionId: send.actionId,
    account: binding.account,
    credentialRef: binding.credentialRef,
    actorId: binding.actorId,
    senderId: "lark-bot:app",
    kind: "reply",
    source: item.source,
    version: item.version,
    body: send.body,
    approved: true,
    expiresAt: Date.now() + 10000,
  };
  return {
    service,
    store,
    bot,
    binding,
    port,
    adapter,
    inbox,
    send,
    item,
    page,
    network,
    oauth,
    actor: (value: string) => {
      actorId = value;
    },
    revoke: () => {
      live = false;
    },
    loseAck: () => {
      loseAck = true;
    },
    raw: () => raw,
    change: (value: Record<string, unknown>) => {
      raw = { ...raw, ...value };
    },
    sql: (statement: string) => database.write((sql) => sql.exec(statement)),
    permission: (value: Partial<ChannelOriginalPermission> | null) => {
      permission = value && { ...permission!, ...value };
    },
    reopen: () => {
      database.close();
      adapter = new ChannelOriginalsAdapter({ binding, port });
      inbox = open();
      return inbox;
    },
  };
}

it("reads real SDK original payloads with current user OAuth and sends replies as the existing bot", async () => {
  const f = await fixture();
  expect(f.item).toMatchObject({
    body: "original, not a bot summary",
    raw: f.raw(),
    provenance: { sender: "ou_sender", threadId: "omt_original" },
  });
  expect(f.oauth.getValidUserAccessToken).toHaveBeenCalledWith("app", [
    "im:message:readonly",
    "im:message.group_msg:get_as_user",
  ]);
  expect(f.network.mock.calls[0]?.[1]).toEqual(lark.withUserAccessToken("existing-user-token"));
  const result = await f.inbox.reply(f.send);
  expect(result).toMatchObject({ status: "succeeded", externalId: "om_sent" });
  const posts = f.network.mock.calls.filter(
    ([input]) => (input as { method: string }).method === "POST",
  );
  expect(posts).toHaveLength(1);
  expect(posts[0]?.[0]).toMatchObject({
    url: "/open-apis/im/v1/messages/om_original/reply",
    data: { content: JSON.stringify({ text: f.send.body }), reply_in_thread: true },
  });
  expect(posts[0]?.[1]).toBeUndefined();
  expect(await f.inbox.reply(f.send)).toEqual(result);
  expect(await f.adapter.reconcile({ operation: result, source: f.item.source })).toEqual({
    status: "succeeded",
    externalId: "om_sent",
  });
  f.permission({ kind: "forward", actionId: "forward", destination: "oc_target" });
  expect(
    (await f.inbox.forward({ ...f.send, actionId: "forward", destination: "oc_target" })).status,
  ).toBe("succeeded");
  expect(f.network.mock.calls.at(-1)?.[0]).toMatchObject({
    url: "/open-apis/im/v1/messages",
    data: { receive_id: "oc_target" },
  });
});

it("rejects stale original content and wrong original permissions with no SDK writes", async () => {
  const f = await fixture();
  await expect(f.inbox.reply({ ...f.send, ownerId: "wrong" })).rejects.toThrow();
  f.permission({ requestId: "inbox-local-approval" });
  await expect(f.inbox.reply(f.send)).rejects.toThrow("Original source permission");
  f.permission({ requestId: f.send.permissionRequestId });
  f.change({ update_time: "200", body: { content: JSON.stringify({ text: "edited upstream" }) } });
  expect((await f.inbox.reply(f.send)).status).toBe("failed");
  expect(
    f.network.mock.calls.filter(([input]) => (input as { method: string }).method === "POST"),
  ).toEqual([]);
});

it("rejects changed OAuth actors, missing scopes, and disabled current accounts before reading", async () => {
  const f = await fixture();
  const reads = f.network.mock.calls.length;
  f.actor("ou_other");
  await expect(f.adapter.readOriginals({ cursor: null, limit: 10 })).rejects.toThrow("authority");
  f.actor("ou_owner");
  f.oauth.getStatus.mockReturnValue({
    appId: "app",
    authorized: true,
    openId: "ou_owner",
    scope: "im:message:readonly",
  });
  await expect(f.adapter.readOriginals({ cursor: null, limit: 10 })).rejects.toThrow("authority");
  expect(f.network.mock.calls).toHaveLength(reads);
  f.oauth.getStatus.mockReturnValue({
    appId: "app",
    authorized: true,
    openId: "ou_owner",
    scope: "im:message:readonly im:message.group_msg:get_as_user",
  });
  await f.store.setEnabled(f.bot.id, false);
  await expect(f.adapter.readOriginals({ cursor: null, limit: 10 })).rejects.toThrow("authority");
  expect(f.network.mock.calls).toHaveLength(reads);
});

it("keeps lost SDK ACKs unknown and never resends after actual Inbox SQLite reopen", async () => {
  const f = await fixture();
  f.loseAck();
  const result = await f.inbox.reply(f.send);
  expect(result.status).toBe("unknown");
  const reopened = f.reopen();
  expect(await reopened.reply(f.send)).toEqual(result);
  f.permission({ actionId: "new-action", requestId: "new-original-permission" });
  await expect(
    reopened.reply({
      ...f.send,
      actionId: "new-action",
      permissionRequestId: "new-original-permission",
    }),
  ).rejects.toThrow("unknown");
  f.permission({ actionId: f.send.actionId, requestId: f.send.permissionRequestId });
  expect((await reopened.reconcileDelivery(f.send)).status).toBe("unknown");
  expect(
    f.network.mock.calls.filter(([input]) => (input as { method: string }).method === "POST"),
  ).toHaveLength(1);
});

it("does not let a trusted wrapper bypass the same original permission with an empty dispatch guard", async () => {
  const f = await fixture();
  const prepared = await f.port.prepare({ ...f.send, kind: "reply", item: f.item });
  f.permission(null);
  await expect(prepared.dispatch(() => {})).rejects.toThrow("permission");
  expect(
    f.network.mock.calls.filter(([input]) => (input as { method: string }).method === "POST"),
  ).toEqual([]);
});

it("reconciles a real SDK receipt after Inbox persistence failure without another send", async () => {
  const f = await fixture();
  f.sql(
    "CREATE TRIGGER fail_receipt BEFORE UPDATE ON personal_inbox_external_operations WHEN json_extract(NEW.data,'$.status')='succeeded' BEGIN SELECT RAISE(ABORT,'disk failure'); END;",
  );
  await expect(f.inbox.reply(f.send)).rejects.toThrow("disk failure");
  expect(f.inbox.getOperation(f.send)?.status).toBe("claimed");
  f.sql("DROP TRIGGER fail_receipt");
  expect(await f.inbox.reconcileDelivery(f.send)).toMatchObject({
    status: "succeeded",
    externalId: "om_sent",
  });
  expect(
    f.network.mock.calls.filter(([input]) => (input as { method: string }).method === "POST"),
  ).toHaveLength(1);
});

it("retains original attachment metadata and withdrawals rather than rendered summaries", async () => {
  const f = await fixture();
  f.change({
    msg_type: "image",
    update_time: "200",
    body: { content: JSON.stringify({ image_key: "img_original" }) },
  });
  const page = await f.adapter.readOriginals({ cursor: f.page.cursor, limit: 10 });
  expect(page.originals[0]?.attachments).toMatchObject([
    { id: "img_original", sourceRef: "img_original" },
  ]);
  f.change({ deleted: true, update_time: "300" });
  const connector = createOriginalsConnector({
    id: "original",
    kind: "lark",
    account: "app",
    port: f.adapter,
  });
  const withdrawn = await connector.readPage({ cursor: page.cursor, limit: 10 });
  expect(withdrawn.events[0]).toMatchObject({
    body: "Message withdrawn",
    attachments: [],
    provenance: { deleted: true },
    raw: { deleted: true },
  });
});
