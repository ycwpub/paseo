import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { WebSocket, WebSocketServer } from "ws";
import { afterEach, expect, it, vi } from "vitest";
import { WecomChannelStore } from "./wecom-channel-store.js";
import type { WecomExecutionPort } from "./wecom-execution-port.js";
import { WecomTransport } from "./wecom-transport.js";
import * as privateFiles from "../../private-files.js";
import {
  ChannelOriginalsAdapter,
  type ChannelOriginalsBinding,
  type ChannelOriginalPermission,
} from "../../persona-parity/channel-originals.js";
import type { InboxDeliveryRequest } from "../../personal-inbox/service.js";

const cleanup: (() => void | Promise<void>)[] = [];
interface TestCard {
  task_id: string;
  button_list: { key: string }[];
}
interface TestFrame {
  cmd: string;
  headers: { req_id: string };
  body: { stream?: { content: string }; template_card?: TestCard };
}
function firstCard(frames: TestFrame[]): TestCard {
  const card = frames.find((frame) => frame.body?.template_card)?.body?.template_card;
  expect(card).toBeDefined();
  return card!;
}
afterEach(async () => {
  for (const stop of cleanup.splice(0).toReversed()) await stop();
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function pauseWrite(matches: (file: string, data: string) => boolean) {
  const entered = deferred<void>();
  const resume = deferred<void>();
  const write = privateFiles.writePrivateFileAtomic;
  let paused = false;
  const spy = vi
    .spyOn(privateFiles, "writePrivateFileAtomic")
    .mockImplementation(async (file, data) => {
      if (!paused && matches(file, data)) {
        paused = true;
        entered.resolve();
        await resume.promise;
      }
      await write(file, data);
    });
  cleanup.push(() => {
    resume.resolve();
    spy.mockRestore();
  });
  return { entered: entered.promise, resume: () => resume.resolve() };
}
async function harness(extra = {}) {
  const module = await import("./wecom-channel-service.js").catch(() => null);
  expect(module, "native channel service implementation").not.toBeNull();
  const home = mkdtempSync(path.join(os.tmpdir(), "paseo-wecom-service-"));
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  const logger = pino({ level: "silent" });
  const store = new WecomChannelStore({ paseoHome: home, logger });
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((done) => server.once("listening", done));
  cleanup.push(
    () =>
      new Promise<void>((done) => {
        server.clients.forEach((peer) => peer.terminate());
        server.close(() => done());
      }),
  );
  const port = (server.address() as { port: number }).port;
  let peer!: WebSocket;
  const frames: TestFrame[] = [];
  let dropReplyAcks = false;
  server.on("connection", (socket) => {
    peer = socket;
    socket.on("message", (raw) => {
      const frame = JSON.parse(raw.toString());
      frames.push(frame);
      if (!dropReplyAcks || frame.cmd === "aibot_subscribe")
        socket.send(JSON.stringify({ headers: frame.headers, errcode: 0 }));
    });
  });
  const execution: WecomExecutionPort = {
    validate: vi.fn(async (options) => options),
    create: vi.fn(async () => "agent-one"),
    exists: vi.fn(async () => true),
    run: vi.fn(async () => "answer"),
    respond: vi.fn(async () => {}),
  };
  const credentials = deferred<{ botId: string; secret: string }>();
  const authorize = vi.fn(async () => ({
    authUrl: "https://work.weixin.qq.com/ai/qc/auth",
    expiresAt: Date.now() + 300000,
    waitForCredentials: () => credentials.promise,
    cancel() {},
  }));
  const transports: WecomTransport[] = [];
  const options = {
    store,
    paseoHome: home,
    logger,
    execution,
    authorize,
    createTransport: (settings: ConstructorParameters<typeof WecomTransport>[0]) => {
      const transport = new WecomTransport(settings);
      transports.push(transport);
      return transport;
    },
    transportOptions: {
      socketFactory: () => new WebSocket(`ws://127.0.0.1:${port}`),
      ackTimeoutMs: 50,
      authTimeoutMs: 100,
    },
    ...extra,
  };
  const service = new module!.WecomChannelService(options);
  cleanup.push(() => service.stop());
  cleanup.push(async () => {
    await Promise.all(transports.map((transport) => transport.stop()));
  });
  function send(
    text: string,
    fields: Record<string, unknown> = {},
    req = `reply-${frames.length}`,
  ) {
    peer.send(
      JSON.stringify({
        cmd: "aibot_msg_callback",
        headers: { req_id: req },
        body: {
          aibotid: "bot",
          msgid: `msg-${req}`,
          chattype: "single",
          from: { userid: "owner" },
          msgtype: "text",
          text: { content: text },
          ...fields,
        },
      }),
    );
  }
  function event(card: TestCard, key: string, fields = {}) {
    peer.send(
      JSON.stringify({
        cmd: "aibot_event_callback",
        headers: { req_id: `event-${frames.length}` },
        body: {
          aibotid: "bot",
          msgid: `event-${frames.length}`,
          chattype: "single",
          from: { userid: "owner" },
          event: { eventtype: "template_card_event", task_id: card.task_id, event_key: key },
          ...fields,
        },
      }),
    );
  }
  async function pair(canManage?: () => boolean) {
    const app = await service.apply({ provider: "codex", name: "Local" }, "principal", canManage);
    await vi.waitFor(() =>
      expect(service.getApplication(app.id, "principal").status).toBe("waiting_scan"),
    );
    credentials.resolve({ botId: "bot", secret: "private-secret" });
    await vi.waitFor(() =>
      expect(service.getApplication(app.id, "principal").status).toBe("needs_pairing"),
    );
    const code = service.getApplication(app.id, "principal").pairingCode!;
    send(code, {}, "pair");
    await vi.waitFor(() =>
      expect(service.getApplication(app.id, "principal").status).toBe("completed"),
    );
    return app;
  }
  return {
    service,
    store,
    execution,
    frames,
    authorize,
    credentials,
    send,
    event,
    home,
    options,
    module: module!,
    pair,
    dropReplyAcks() {
      dropReplyAcks = true;
    },
    closeConnection() {
      peer.close();
    },
    disconnect() {
      peer.send(
        JSON.stringify({
          cmd: "aibot_event_callback",
          headers: { req_id: "disconnect" },
          body: { event: { eventtype: "disconnected_event" } },
        }),
      );
    },
  };
}

async function originalsFixture() {
  const h = await harness({ routeMessage: async () => true });
  await h.pair();
  let live = true;
  let permission: ChannelOriginalPermission | null = null;
  const binding: ChannelOriginalsBinding = {
    ownerId: "principal",
    scopeId: "personal:principal",
    account: "bot",
    credentialRef: "configured-wecom",
    actorId: "owner",
    allows: () => live,
    resolvePermission: vi.fn(async () => permission),
  };
  const port = h.service.createOriginalsPort({ binding, conversationId: "owner" });
  const adapter = new ChannelOriginalsAdapter({ binding, port });
  h.send("unaltered original", {}, "original-callback");
  await vi.waitFor(async () =>
    expect((await adapter.readOriginals({ cursor: null, limit: 10 })).originals).toHaveLength(1),
  );
  const page = await adapter.readOriginals({ cursor: null, limit: 10 });
  const original = page.originals[0]!;
  const source = { kind: "wecom", account: "bot", item: original.id };
  const request = {
    ownerId: binding.ownerId,
    scopeId: binding.scopeId,
    key: "key",
    expectedVersion: original.version,
    expectedRevision: 1,
    actionId: "action",
    permissionRequestId: "original-permission",
    body: "safe reply",
    kind: "reply",
    item: {
      ...original,
      source,
      ownerId: binding.ownerId,
      scopeId: binding.scopeId,
      key: "key",
      version: original.version,
      revision: 1,
    },
  } as InboxDeliveryRequest;
  permission = {
    requestId: request.permissionRequestId,
    actionId: request.actionId,
    ownerId: binding.ownerId,
    scopeId: binding.scopeId,
    account: "bot",
    credentialRef: binding.credentialRef,
    actorId: "owner",
    senderId: "wecom-bot:bot",
    kind: "reply",
    source,
    version: original.version,
    body: request.body,
    approved: true,
    expiresAt: Date.now() + 10000,
  };
  return {
    h,
    adapter,
    binding,
    request,
    page,
    revoke: () => {
      live = false;
    },
    permission: (value: Partial<ChannelOriginalPermission> | null) => {
      permission = value && { ...permission!, ...value };
    },
  };
}

it("reads native WeCom originals and replies on the original authenticated callback with an ACK receipt", async () => {
  const f = await originalsFixture();
  expect(f.page.originals[0]).toMatchObject({
    body: "unaltered original",
    sender: "owner",
    raw: { msgid: "msg-original-callback", text: { content: "unaltered original" } },
  });
  expect((await f.adapter.readOriginals({ cursor: f.page.cursor, limit: 10 })).originals).toEqual(
    [],
  );
  expect(await f.adapter.send(f.request)).toEqual({
    status: "succeeded",
    externalId: "wecom-ack:original-callback",
  });
  expect(f.h.frames.filter((frame) => frame.cmd === "aibot_respond_msg")).toMatchObject([
    { headers: { req_id: "original-callback" }, body: { stream: { content: "safe reply" } } },
  ]);
  f.permission({ kind: "forward", actionId: "forward", destination: "unknown" });
  expect(
    (
      await f.adapter.send({
        ...f.request,
        kind: "forward",
        actionId: "forward",
        destination: "unknown",
      })
    ).status,
  ).toBe("failed");
  const target = new ChannelOriginalsAdapter({
    binding: f.binding,
    port: f.h.service.createOriginalsPort({ binding: f.binding, conversationId: "destination" }),
  });
  f.h.send(
    "destination original",
    { chattype: "group", chatid: "destination" },
    "destination-callback",
  );
  await vi.waitFor(async () =>
    expect((await target.readOriginals({ cursor: null, limit: 10 })).originals).toHaveLength(1),
  );
  f.permission({ kind: "forward", actionId: "forward-valid", destination: "destination" });
  expect(
    await f.adapter.send({
      ...f.request,
      kind: "forward",
      actionId: "forward-valid",
      destination: "destination",
    }),
  ).toEqual({ status: "succeeded", externalId: "wecom-ack:destination-callback" });
  expect(f.h.frames.findLast((frame) => frame.cmd === "aibot_respond_msg")?.headers.req_id).toBe(
    "destination-callback",
  );
});

it("rejects wrong owner, stale permission, disabled and reconnected native WeCom originals without sends", async () => {
  const f = await originalsFixture();
  expect(await f.adapter.authorize({ ...f.request, ownerId: "other" })).toBe(false);
  f.permission(null);
  expect((await f.adapter.send(f.request)).status).toBe("failed");
  f.h.closeConnection();
  await vi.waitFor(() => expect(f.h.service.getStatus().state).toBe("reconnecting"));
  await expect(f.adapter.readOriginals({ cursor: null, limit: 10 })).rejects.toThrow();
  expect(f.h.frames.filter((frame) => frame.cmd === "aibot_respond_msg")).toEqual([]);
  const disabled = await originalsFixture();
  disabled.h.store.configure({ enabled: false });
  await expect(disabled.adapter.readOriginals({ cursor: null, limit: 10 })).rejects.toThrow();
  expect(disabled.h.frames.filter((frame) => frame.cmd === "aibot_respond_msg")).toEqual([]);
});

it("does not resend or positively reconcile a lost native WeCom ACK", async () => {
  const f = await originalsFixture();
  f.h.dropReplyAcks();
  expect((await f.adapter.send(f.request)).status).toBe("unknown");
  expect((await f.adapter.send(f.request)).status).toBe("unknown");
  expect((await f.adapter.send({ ...f.request, actionId: "another" })).status).toBe("unknown");
  expect(f.h.frames.filter((frame) => frame.cmd === "aibot_respond_msg")).toHaveLength(1);
});

it("keeps original permission enforcement inside the native WeCom dispatch wrapper", async () => {
  const f = await originalsFixture();
  const port = f.h.service.createOriginalsPort({ binding: f.binding, conversationId: "owner" });
  const prepared = await port.prepare(f.request);
  f.permission(null);
  await expect(prepared.dispatch(() => {})).rejects.toThrow("permission");
  expect(f.h.frames.filter((frame) => frame.cmd === "aibot_respond_msg")).toEqual([]);
});

it("completes QR -> private identity -> atomic 0600 owner config -> real connection without setup run", async () => {
  const h = await harness();
  const app = await h.pair();
  expect(h.store.getConfig()).toMatchObject({
    botId: "bot",
    enabled: true,
    ownerUserId: "owner",
    allowedUsers: ["owner"],
  });
  expect(h.execution.validate).toHaveBeenCalled();
  expect(h.execution.create).not.toHaveBeenCalled();
  expect(h.execution.run).not.toHaveBeenCalled();
  expect(h.service.getStatus().state).toBe("connected");
  expect(JSON.stringify(h.service.getApplication(app.id, "principal"))).not.toContain(
    "private-secret",
  );
  expect(statSync(h.store.getFilePath()).mode & 0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(h.store.getFilePath(), "utf8")).config.allowedUsers).toEqual([
    "owner",
  ]);
  expect(statSync(path.join(h.home, "channels", "wecom", "runtime.json")).mode & 0o777).toBe(0o600);
  await vi.waitFor(() =>
    expect(readdirSync(path.join(h.home, "channels", "wecom", "drafts"))).toHaveLength(0),
  );
  await expect(h.service.retryApplication(app.id, "principal")).rejects.toThrow(
    "wecom_application_completed",
  );
});

it("pairs only exact fresh single plain text and true callback user, never quoted or attached", async () => {
  const h = await harness();
  const app = await h.service.apply({}, "principal");
  h.credentials.resolve({ botId: "bot", secret: "private-secret" });
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("needs_pairing"),
  );
  const code = h.service.getApplication(app.id, "principal").pairingCode!;
  for (const fields of [
    { chattype: "group", chatid: "group" },
    { quote: {} },
    { attachments: [] },
    { from: { userid: "*" } },
  ]) {
    h.send(code, fields);
  }
  h.send(` ${code}`);
  await new Promise((done) => setTimeout(done, 30));
  expect(h.store.getConfig()).toBeNull();
  h.send(code, { from: { userid: "true-user" } }, "proof");
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("completed"),
  );
  expect(h.store.getConfig()?.allowedUsers).toEqual(["true-user"]);
});

it("validates provider before QR and sanitizes provider failures", async () => {
  const h = await harness();
  vi.mocked(h.execution.validate).mockRejectedValue(new Error("private-secret"));
  const app = await h.service.apply({}, "principal");
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("failed"),
  );
  expect(h.authorize).not.toHaveBeenCalled();
  expect(h.service.getApplication(app.id, "principal").error).toBe("wecom_application_failed");
});

it("cancellation and authority revocation gate late credentials without saving or starting", async () => {
  for (const revoke of [false, true]) {
    const h = await harness();
    let live = true;
    const app = await h.service.apply({}, "principal", () => live);
    await vi.waitFor(() => expect(h.authorize).toHaveBeenCalledOnce());
    expect(() => h.service.getApplication(app.id, "attacker")).toThrow(
      "wecom_application_not_found",
    );
    await expect(h.service.cancelApplication(app.id, "attacker")).rejects.toThrow(
      "wecom_application_not_found",
    );
    if (revoke) live = false;
    else await h.service.cancelApplication(app.id, "principal");
    h.credentials.resolve({ botId: "bot", secret: "private-secret" });
    await vi.waitFor(() =>
      expect(h.service.getApplication(app.id, "principal").status).toBe("cancelled"),
    );
    expect(h.store.getConfig()).toBeNull();
    expect(h.frames).toHaveLength(0);
  }
});

it("restores a 24h private draft for the same actor and retries the same bot, never QR again", async () => {
  const h = await harness();
  const app = await h.service.apply({}, "principal");
  h.credentials.resolve({ botId: "bot", secret: "private-secret" });
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("needs_pairing"),
  );
  const files = readdirSync(path.join(h.home, "channels", "wecom", "drafts"));
  const draft = path.join(h.home, "channels", "wecom", "drafts", files[0]!);
  expect(statSync(draft).mode & 0o777).toBe(0o600);
  expect(readFileSync(draft, "utf8")).toContain("private-secret");
  await h.service.stop();
  const restored = new h.module.WecomChannelService(h.options);
  cleanup.push(() => restored.stop());
  await restored.initialize();
  expect(() => restored.getApplication(app.id, "attacker")).toThrow();
  expect(restored.getApplication(app.id, "principal")).toMatchObject({
    status: "failed",
    retryable: true,
    botId: "bot",
    pairingCode: null,
  });
  expect(await restored.apply({}, "principal", () => true)).toMatchObject({
    id: app.id,
    status: "starting",
    error: null,
  });
  await vi.waitFor(() =>
    expect(restored.getApplication(app.id, "principal").status).toBe("needs_pairing"),
  );
  h.send(restored.getApplication(app.id, "principal").pairingCode!, {}, "retry-proof");
  await vi.waitFor(() =>
    expect(restored.getApplication(app.id, "principal").status).toBe("completed"),
  );
  expect(h.authorize).toHaveBeenCalledOnce();
});

it("rejects overwrite and bound repair; only explicit existing=true may pair unowned config", async () => {
  const h = await harness();
  h.store.configure({ botId: "bot", secret: "private-secret" });
  await expect(h.service.apply({}, "principal")).rejects.toThrow("wecom_bot_already_configured");
  const app = await h.service.apply({ existing: true }, "principal");
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("needs_pairing"),
  );
  h.send(h.service.getApplication(app.id, "principal").pairingCode!, {}, "existing-proof");
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("completed"),
  );
  expect(h.authorize).not.toHaveBeenCalled();
  await expect(h.service.apply({ existing: true }, "principal")).rejects.toThrow(
    "wecom_bot_already_owned",
  );
});

it("persists user/chat Agent binding and durable msgid claims across service recreation", async () => {
  const h = await harness();
  await h.pair();
  h.send("hello", {}, "task");
  await vi.waitFor(() => expect(h.execution.run).toHaveBeenCalledOnce());
  await vi.waitFor(() =>
    expect(h.frames.some((frame) => frame.body?.stream?.content === "answer")).toBe(true),
  );
  h.send("hello", {}, "task");
  await new Promise((done) => setTimeout(done, 20));
  expect(h.execution.run).toHaveBeenCalledOnce();
  await h.service.stop();
  const restored = new h.module.WecomChannelService(h.options);
  cleanup.push(() => restored.stop());
  await restored.initialize();
  h.send("hello", {}, "task");
  h.send("next", {}, "next-task");
  await vi.waitFor(() => expect(h.execution.run).toHaveBeenCalledTimes(2));
  expect(h.execution.create).toHaveBeenCalledOnce();
});

it.each(["x".repeat(20481), "中".repeat(6830)])(
  "delivers an explicit size-limit response for oversized UTF-8 answers",
  async (answer) => {
    const h = await harness();
    await h.pair();
    vi.mocked(h.execution.run).mockResolvedValue(answer);
    h.send("large answer", {}, "large-answer");
    await vi.waitFor(() =>
      expect(
        h.frames.some((frame) => frame.body?.stream?.content.includes("回答超过企业微信")),
      ).toBe(true),
    );
    h.send("large answer", {}, "large-answer");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.execution.run).toHaveBeenCalledOnce();
    expect(h.frames.filter((frame) => frame.body?.stream)).toHaveLength(1);
    const state = JSON.parse(
      readFileSync(path.join(h.home, "channels", "wecom", "runtime.json"), "utf8"),
    );
    expect(state.messages['["bot","msg-large-answer"]'].state).toBe("completed");
  },
);

it("rejects unauthorized messages without Agent creation and rechecks revoked allowlist", async () => {
  const h = await harness();
  await h.pair();
  h.send("hello", { from: { userid: "attacker" } }, "unauthorized");
  await vi.waitFor(() =>
    expect(h.frames.some((frame) => frame.body?.stream?.content === "WeCom access denied.")).toBe(
      true,
    ),
  );
  expect(h.execution.create).not.toHaveBeenCalled();
  await h.service.configure({ allowedUsers: [] });
  h.send("hello", {}, "revoked");
  await new Promise((done) => setTimeout(done, 20));
  expect(h.execution.run).not.toHaveBeenCalled();
});

it("serializes first lane creation without double-creating and aborts owned turn on stop", async () => {
  const h = await harness();
  await h.pair();
  const create = deferred<string>();
  vi.mocked(h.execution.create).mockReturnValue(create.promise);
  const turn = deferred<string>();
  let signal!: AbortSignal;
  vi.mocked(h.execution.run).mockImplementation(async (_agent, _text, _permission, abort) => {
    signal = abort;
    return turn.promise;
  });
  h.send("first", {}, "first");
  h.send("second", {}, "second");
  await vi.waitFor(() => expect(h.execution.create).toHaveBeenCalledOnce());
  create.resolve("agent-one");
  await vi.waitFor(() => expect(h.execution.run).toHaveBeenCalledOnce());
  await h.service.stop();
  expect(signal.aborted).toBe(true);
  turn.resolve("late");
  expect(h.execution.run).toHaveBeenCalledOnce();
  expect(h.frames.some((frame) => frame.body?.stream?.content === "late")).toBe(false);
});

it("uses native permission cards bound to user/bot/chat/request and one-use callbacks, no autoapproval", async () => {
  const h = await harness();
  await h.pair();
  const turn = deferred<string>();
  vi.mocked(h.execution.run).mockImplementation(async (_agent, _text, permission) => {
    await permission({ id: "request-one", description: "Write a file" });
    return turn.promise;
  });
  h.send("task", {}, "permission-task");
  await vi.waitFor(() => expect(h.frames.some((frame) => frame.body?.template_card)).toBe(true));
  const card = firstCard(h.frames);
  const allow = card.button_list[0]!.key;
  expect(h.execution.respond).not.toHaveBeenCalled();
  h.event(card, allow, { from: { userid: "attacker" } });
  h.event(card, allow, { chattype: "group", chatid: "other-chat" });
  await new Promise((done) => setTimeout(done, 20));
  expect(h.execution.respond).not.toHaveBeenCalled();
  h.event(card, allow);
  await vi.waitFor(() =>
    expect(h.execution.respond).toHaveBeenCalledWith("agent-one", "request-one", "allow"),
  );
  h.event(card, allow);
  await new Promise((done) => setTimeout(done, 20));
  expect(h.execution.respond).toHaveBeenCalledOnce();
  expect(h.frames.some((frame) => frame.cmd === "aibot_respond_update_msg")).toBe(true);
  turn.resolve("done");
});

it("revocation while waiting for proof cancels without granting the callback user", async () => {
  const h = await harness();
  let authorized = true;
  const app = await h.service.apply({}, "principal", () => authorized);
  h.credentials.resolve({ botId: "bot", secret: "private-secret" });
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("needs_pairing"),
  );
  const code = h.service.getApplication(app.id, "principal").pairingCode!;
  authorized = false;
  h.send(code, {}, "revoked-proof");
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("cancelled"),
  );
  expect(h.store.getConfig()).toBeNull();
});

it("expires a private draft after 24h and removes credentials on disk", async () => {
  let now = Date.now();
  const h = await harness({ now: () => now });
  const app = await h.service.apply({}, "principal");
  h.credentials.resolve({ botId: "bot", secret: "private-secret" });
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("needs_pairing"),
  );
  now += 86400001;
  expect(h.service.getApplication(app.id, "principal")).toMatchObject({
    status: "expired",
    retryable: false,
    pairingCode: null,
  });
  await vi.waitFor(() =>
    expect(readdirSync(path.join(h.home, "channels", "wecom", "drafts"))).toHaveLength(0),
  );
  await expect(h.service.retryApplication(app.id, "principal")).rejects.toThrow(
    "wecom_application_not_retryable",
  );
});

it("timeout retry pairs the same bot without asking for a second QR", async () => {
  const h = await harness({ pairingTimeoutMs: 30 });
  const app = await h.service.apply({}, "principal");
  h.credentials.resolve({ botId: "bot", secret: "private-secret" });
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("failed"),
  );
  expect(h.service.getApplication(app.id, "principal").error).toBe("wecom_pairing_timeout");
  await h.service.retryApplication(app.id, "principal");
  await vi.waitFor(
    () => expect(h.service.getApplication(app.id, "principal").status).toBe("needs_pairing"),
    { interval: 1 },
  );
  h.send(h.service.getApplication(app.id, "principal").pairingCode!, {}, "timeout-retry");
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("completed"),
  );
  expect(h.authorize).toHaveBeenCalledOnce();
});

it("retains saved identity on readiness failure and retries only connection, not pairing or QR", async () => {
  const h = await harness();
  vi.mocked(h.execution.validate)
    .mockResolvedValueOnce({})
    .mockRejectedValueOnce(new Error("provider not ready"));
  const app = await h.service.apply({}, "principal");
  h.credentials.resolve({ botId: "bot", secret: "private-secret" });
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("needs_pairing"),
  );
  h.send(h.service.getApplication(app.id, "principal").pairingCode!, {}, "readiness-proof");
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("failed"),
  );
  expect(h.service.getApplication(app.id, "principal").saved).toBe(true);
  await h.service.retryApplication(app.id, "principal");
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("completed"),
  );
  expect(h.store.getConfig()?.allowedUsers).toEqual(["owner"]);
  expect(h.authorize).toHaveBeenCalledOnce();
});

it("reapplying resumes the same actor's failed draft with existing credentials", async () => {
  const h = await harness({ pairingTimeoutMs: 200 });
  const app = await h.service.apply({}, "principal");
  h.credentials.resolve({ botId: "bot", secret: "private-secret" });
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("failed"),
  );
  await expect(h.service.apply({}, "other-principal")).rejects.toThrow(
    "wecom_application_resume_required",
  );
  expect(await h.service.apply({}, "principal")).toMatchObject({
    id: app.id,
    status: "starting",
    error: null,
    retryable: false,
    message: "正在续办原申请并检查配置",
  });
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("needs_pairing"),
  );
  expect(h.authorize).toHaveBeenCalledOnce();
  h.send(h.service.getApplication(app.id, "principal").pairingCode!, {}, "reapply-proof");
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("completed"),
  );
  expect(h.store.getConfig()?.botId).toBe("bot");
});

it("reapplying after local validation failure starts QR for the same durable application", async () => {
  const h = await harness();
  vi.mocked(h.execution.validate).mockRejectedValueOnce(
    new Error("wecom_project_directory_missing"),
  );
  const input = { name: "Original", provider: "codex" as const };
  const app = await h.service.apply(input, "principal");
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("failed"),
  );
  expect(h.authorize).not.toHaveBeenCalled();
  const resumed = await h.service.apply({ name: "Changed" }, "principal");
  expect(resumed).toMatchObject({ id: app.id, status: "starting", error: null });
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("waiting_scan"),
  );
  expect(h.execution.validate).toHaveBeenLastCalledWith(input);
  expect(h.authorize).toHaveBeenCalledOnce();
  const directory = path.join(h.home, "channels", "wecom", "drafts");
  expect(readdirSync(directory)).toEqual([`${app.id}.json`]);
  expect(JSON.parse(readFileSync(path.join(directory, `${app.id}.json`), "utf8"))).toMatchObject({
    generation: 2,
    input,
    snapshot: { id: app.id, status: "waiting_scan" },
  });
});

it("reapplying an active draft preserves its generation and QR; cancelled drafts stay cancelled", async () => {
  const h = await harness();
  const app = await h.service.apply({}, "principal");
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("waiting_scan"),
  );
  const active = h.service.getApplication(app.id, "principal");
  expect(await h.service.apply({}, "principal")).toEqual(active);
  expect(h.authorize).toHaveBeenCalledOnce();
  const file = path.join(h.home, "channels", "wecom", "drafts", `${app.id}.json`);
  expect(JSON.parse(readFileSync(file, "utf8")).generation).toBe(1);
  await h.service.cancelApplication(app.id, "principal");
  expect(h.service.getApplication(app.id, "principal").status).toBe("cancelled");
  expect(readdirSync(path.dirname(file))).toEqual([]);
  await h.service.stop();
  const restored = new h.module.WecomChannelService(h.options);
  cleanup.push(() => restored.stop());
  const fresh = await restored.apply({}, "principal");
  expect(fresh.id).not.toBe(app.id);
});

it("local validation failure exposes a useful fixed message before requesting QR", async () => {
  const h = await harness();
  vi.mocked(h.execution.validate).mockRejectedValue(new Error("wecom_project_directory_missing"));
  const app = await h.service.apply({}, "principal");
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("failed"),
  );
  expect(h.service.getApplication(app.id, "principal")).toMatchObject({
    error: "wecom_project_directory_missing",
    message: "工作目录不存在或不是目录，请检查所选 Project",
    retryable: true,
  });
  expect(h.authorize).not.toHaveBeenCalled();
});

it("does not restart the same saved connection while a draft owns its retry", async () => {
  const h = await harness();
  vi.mocked(h.execution.validate)
    .mockResolvedValueOnce({})
    .mockRejectedValueOnce(new Error("not ready"));
  const app = await h.service.apply({}, "principal");
  h.credentials.resolve({ botId: "bot", secret: "private-secret" });
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("needs_pairing"),
  );
  h.send(h.service.getApplication(app.id, "principal").pairingCode!, {}, "saved-proof");
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("failed"),
  );
  await h.service.stop();
  const restored = new h.module.WecomChannelService(h.options);
  cleanup.push(() => restored.stop());
  await restored.initialize();
  await restored.retryApplication(app.id, "principal");
  await vi.waitFor(() =>
    expect(restored.getApplication(app.id, "principal").status).toBe("completed"),
  );
  expect(h.frames.filter((frame) => frame.cmd === "aibot_subscribe")).toHaveLength(2);
});

it("actively aborts the owned turn when a native permission card expires, with no approval", async () => {
  const h = await harness({ permissionTimeoutMs: 30 });
  await h.pair();
  let signal!: AbortSignal;
  const turn = deferred<string>();
  vi.mocked(h.execution.run).mockImplementation(async (_agent, _text, permission, abort) => {
    signal = abort;
    await permission({ id: "expires", description: "Write" });
    return turn.promise;
  });
  h.send("task", {}, "expires-task");
  await vi.waitFor(() => expect(signal?.aborted).toBe(true));
  expect(h.execution.respond).not.toHaveBeenCalled();
  const card = firstCard(h.frames);
  h.event(card, card.button_list[0]!.key);
  await new Promise((done) => setTimeout(done, 20));
  expect(h.execution.respond).not.toHaveBeenCalled();
  turn.resolve("must not deliver");
  expect(h.frames.some((frame) => frame.body?.stream?.content === "must not deliver")).toBe(false);
});

it("revalidates execution selection immediately before first Agent creation", async () => {
  const h = await harness();
  await h.pair();
  vi.mocked(h.execution.validate).mockRejectedValue(new Error("project archived"));
  h.send("task", {}, "invalid-project");
  await vi.waitFor(() =>
    expect(h.frames.some((frame) => frame.body?.stream?.content === "WeCom task failed.")).toBe(
      true,
    ),
  );
  expect(h.execution.create).not.toHaveBeenCalled();
  expect(h.execution.run).not.toHaveBeenCalled();
});

it("recovers an atomic config commit whose draft update was interrupted without pairing again", async () => {
  const h = await harness();
  const configure = h.store.configure.bind(h.store);
  let planned: unknown;
  vi.spyOn(h.store, "configure").mockImplementationOnce((input) => {
    const draftFile = path.join(
      h.home,
      "channels",
      "wecom",
      "drafts",
      readdirSync(path.join(h.home, "channels", "wecom", "drafts"))[0]!,
    );
    const receipt = JSON.parse(readFileSync(draftFile, "utf8"));
    planned = receipt.plannedConfig;
    configure(input);
    throw new Error("wecom_simulated_crash_after_commit");
  });
  const app = await h.service.apply({}, "principal");
  h.credentials.resolve({ botId: "bot", secret: "private-secret" });
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("needs_pairing"),
  );
  h.send(h.service.getApplication(app.id, "principal").pairingCode!, {}, "crash-proof");
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("failed"),
  );
  expect(planned, "commit intent is durable before granting access").toBeTypeOf("string");
  expect(h.store.getConfig()?.allowedUsers).toEqual(["owner"]);
  await h.service.stop();
  const restored = new h.module.WecomChannelService(h.options);
  cleanup.push(() => restored.stop());
  await restored.initialize();
  expect(restored.getApplication(app.id, "principal").saved).toBe(true);
  await restored.retryApplication(app.id, "principal");
  await vi.waitFor(() =>
    expect(restored.getApplication(app.id, "principal").status).toBe("completed"),
  );
  expect(h.authorize).toHaveBeenCalledOnce();
});

it("rejects recovered stale permission cards without responding to any Agent request", async () => {
  const h = await harness();
  await h.pair();
  const turn = deferred<string>();
  vi.mocked(h.execution.run).mockImplementation(async (_agent, _text, permission) => {
    await permission({ id: "stale-request", description: "Write" });
    return turn.promise;
  });
  h.send("task", {}, "stale-task");
  await vi.waitFor(() => expect(h.frames.some((frame) => frame.body?.template_card)).toBe(true));
  const card = firstCard(h.frames);
  await h.service.stop();
  const restored = new h.module.WecomChannelService(h.options);
  cleanup.push(() => restored.stop());
  await restored.initialize();
  h.event(card, card.button_list[0]!.key);
  await new Promise((done) => setTimeout(done, 20));
  expect(h.execution.respond).not.toHaveBeenCalled();
  turn.resolve("late");
});

it("fails pairing immediately on native replacement rather than waiting for challenge expiry", async () => {
  const h = await harness();
  const app = await h.service.apply({}, "principal");
  h.credentials.resolve({ botId: "bot", secret: "private-secret" });
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("needs_pairing"),
  );
  h.disconnect();
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("failed"),
  );
  expect(h.service.getApplication(app.id, "principal").error).toBe("wecom_replaced");
  expect(h.store.getConfig()).toBeNull();
});

it("cancels a live management task on revocation even without a new callback", async () => {
  const h = await harness();
  let authorized = true;
  const app = await h.service.apply({}, "principal", () => authorized);
  await vi.waitFor(() => expect(h.authorize).toHaveBeenCalledOnce());
  authorized = false;
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("cancelled"),
  );
  expect(h.store.getConfig()).toBeNull();
});

it("persists uncertain delivery and does not rerun or proactively resend after missing ACK", async () => {
  const h = await harness();
  await h.pair();
  h.dropReplyAcks();
  h.send("task", {}, "uncertain-task");
  const stateFile = path.join(h.home, "channels", "wecom", "runtime.json");
  await vi.waitFor(() => {
    const state = JSON.parse(readFileSync(stateFile, "utf8"));
    expect(Object.values(state.messages)).toContainEqual(
      expect.objectContaining({ state: "uncertain" }),
    );
  });
  h.send("task", {}, "uncertain-task");
  await new Promise((done) => setTimeout(done, 20));
  expect(h.execution.run).toHaveBeenCalledOnce();
  expect(h.frames.filter((frame) => frame.body?.stream?.content === "answer")).toHaveLength(1);
  expect(h.frames.some((frame) => frame.cmd === "aibot_send_msg")).toBe(false);
  expect(h.service.getStatus().error).toBe("wecom_delivery_uncertain");
});

it("review 2: revocation aborts an owned turn paused before actual provider dispatch", async () => {
  const h = await harness();
  await h.pair();
  const load = deferred<void>();
  let signal!: AbortSignal;
  const dispatched = vi.fn();
  vi.mocked(h.execution.run).mockImplementation(async (_agent, _text, _permission, abort) => {
    signal = abort;
    await load.promise;
    if (abort.aborted) throw new Error("aborted before dispatch");
    dispatched();
    return "answer";
  });
  h.send("pending", {}, "pending-dispatch");
  await vi.waitFor(() => expect(signal).toBeDefined());
  await h.service.configure({ allowedUsers: [] });
  expect(signal.aborted).toBe(true);
  await h.service.configure({ allowedUsers: ["owner"] });
  load.resolve();
  await new Promise((done) => setTimeout(done, 20));
  expect(dispatched).not.toHaveBeenCalled();
});

it("review 3: concurrent initialization and initialization while reconnecting own one transport", async () => {
  const h = await harness();
  h.store.configure({
    botId: "bot",
    secret: "private-secret",
    enabled: true,
    ownerUserId: "owner",
    allowedUsers: ["owner"],
    verifiedAt: 1,
  });
  const validation = deferred<Record<string, never>>();
  vi.mocked(h.execution.validate).mockReturnValue(validation.promise);
  const first = h.service.initialize();
  const second = h.service.initialize();
  await vi.waitFor(() => expect(h.execution.validate).toHaveBeenCalled());
  expect(h.execution.validate).toHaveBeenCalledOnce();
  validation.resolve({});
  await Promise.all([first, second]);
  expect(h.frames.filter((frame) => frame.cmd === "aibot_subscribe")).toHaveLength(1);
  h.closeConnection();
  await vi.waitFor(() => expect(h.service.getStatus().state).toBe("reconnecting"));
  await h.service.initialize();
  expect(h.frames.filter((frame) => frame.cmd === "aibot_subscribe")).toHaveLength(1);
});

it("review 4: pairing msgid is consumed durably and never enters Agent history after reload", async () => {
  const h = await harness();
  const app = await h.service.apply({}, "principal");
  h.credentials.resolve({ botId: "bot", secret: "private-secret" });
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("needs_pairing"),
  );
  const code = h.service.getApplication(app.id, "principal").pairingCode!;
  h.send(code, {}, "identity-only");
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("completed"),
  );
  h.send(code, {}, "identity-only");
  await new Promise((done) => setTimeout(done, 20));
  expect(h.execution.create).not.toHaveBeenCalled();
  const raw = readFileSync(path.join(h.home, "channels", "wecom", "runtime.json"), "utf8");
  expect(raw).toContain('"state":"pairing"');
  expect(raw).not.toContain(code);
  await h.service.stop();
  const restored = new h.module.WecomChannelService(h.options);
  cleanup.push(() => restored.stop());
  await restored.initialize();
  h.send(code, {}, "identity-only");
  await new Promise((done) => setTimeout(done, 20));
  expect(h.execution.create).not.toHaveBeenCalled();
  expect(h.execution.run).not.toHaveBeenCalled();
});

it("review 5: saved-but-not-ready exposes failed channel status and retries the same bot", async () => {
  const h = await harness();
  vi.mocked(h.execution.validate)
    .mockResolvedValueOnce({})
    .mockRejectedValueOnce(new Error("not ready"));
  const app = await h.service.apply({}, "principal");
  h.credentials.resolve({ botId: "bot", secret: "private-secret" });
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("needs_pairing"),
  );
  h.send(h.service.getApplication(app.id, "principal").pairingCode!, {}, "status-proof");
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("failed"),
  );
  expect(h.service.getApplication(app.id, "principal")).toMatchObject({
    saved: true,
    botId: "bot",
    retryable: true,
  });
  expect(h.service.getStatus()).toMatchObject({
    state: "failed",
    botId: "bot",
    error: "wecom_application_failed",
  });
  await h.service.retryApplication(app.id, "principal");
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("completed"),
  );
  expect(h.service.getStatus().state).toBe("connected");
  expect(h.authorize).toHaveBeenCalledOnce();
});

it("configure: rejects revoked management after awaited cancellation before saving", async () => {
  const h = await harness();
  const app = await h.service.apply({}, "principal");
  await vi.waitFor(() => expect(h.authorize).toHaveBeenCalledOnce());
  const cancelled = deferred<void>();
  const resume = deferred<void>();
  const cancel = h.service.cancelApplication.bind(h.service);
  vi.spyOn(h.service, "cancelApplication").mockImplementation(async (id, actor) => {
    const result = await cancel(id, actor);
    cancelled.resolve();
    await resume.promise;
    return result;
  });
  let authorized = true;
  const configuring = h.service.configure(
    { botId: "other", secret: "private-secret", enabled: false },
    () => authorized,
  );
  const rejected = expect(configuring).rejects.toThrow("wecom_management_required");
  await cancelled.promise;
  authorized = false;
  resume.resolve();
  await rejected;
  expect(h.service.getApplication(app.id, "principal").status).toBe("cancelled");
  expect(h.store.getConfig()).toBeNull();
  await expect(h.service.configure({ enabled: false }, () => false)).rejects.toThrow(
    "wecom_management_required",
  );
});

it("refresh: waiting_scan retries the same application and rejects late old QR credentials", async () => {
  const h = await harness();
  const refreshed = deferred<{ botId: string; secret: string }>();
  const cancelOld = vi.fn();
  vi.mocked(h.authorize)
    .mockResolvedValueOnce({
      authUrl: "https://work.weixin.qq.com/ai/qc/old",
      expiresAt: Date.now() + 300000,
      waitForCredentials: () => h.credentials.promise,
      cancel: cancelOld,
    })
    .mockResolvedValueOnce({
      authUrl: "https://work.weixin.qq.com/ai/qc/new",
      expiresAt: Date.now() + 300000,
      waitForCredentials: () => refreshed.promise,
      cancel() {},
    });
  const app = await h.service.apply({}, "principal");
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").qrUrl).toBe(
      "https://work.weixin.qq.com/ai/qc/old",
    ),
  );
  const retry = await h.service.retryApplication(app.id, "principal");
  expect(retry.id).toBe(app.id);
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").qrUrl).toBe(
      "https://work.weixin.qq.com/ai/qc/new",
    ),
  );
  expect(cancelOld).toHaveBeenCalledOnce();
  h.credentials.resolve({ botId: "old-bot", secret: "old-secret" });
  await new Promise((done) => setTimeout(done, 20));
  expect(h.service.getApplication(app.id, "principal")).toMatchObject({
    status: "waiting_scan",
    botId: null,
    saved: false,
  });
  expect(h.frames).toHaveLength(0);
  refreshed.resolve({ botId: "bot", secret: "private-secret" });
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("needs_pairing"),
  );
  h.send(h.service.getApplication(app.id, "principal").pairingCode!, {}, "refreshed-proof");
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("completed"),
  );
  expect(h.authorize).toHaveBeenCalledTimes(2);
  expect(h.store.getConfig()?.botId).toBe("bot");
});

it("async storage: pairing claim is durable before granting and revocation during its write denies proof", async () => {
  const h = await harness();
  let authorized = true;
  const app = await h.service.apply({}, "principal", () => authorized);
  h.credentials.resolve({ botId: "bot", secret: "private-secret" });
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("needs_pairing"),
  );
  const pause = pauseWrite(
    (file, data) => file.endsWith("runtime.json") && data.includes('"pairing"'),
  );
  const code = h.service.getApplication(app.id, "principal").pairingCode!;
  h.send(code, {}, "paused-proof");
  await pause.entered;
  expect(h.store.getConfig()).toBeNull();
  h.send(code, {}, "paused-proof");
  authorized = false;
  pause.resume();
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("cancelled"),
  );
  expect(h.store.getConfig()).toBeNull();
  expect(h.execution.create).not.toHaveBeenCalled();
  const runtime = JSON.parse(
    readFileSync(path.join(h.home, "channels", "wecom", "runtime.json"), "utf8"),
  );
  expect(runtime.messages[JSON.stringify(["bot", "msg-paused-proof"])].state).toBe("pairing");
});

it("async storage: live authority is checked after staging the config intent before grant", async () => {
  const h = await harness();
  let authorized = true;
  const app = await h.service.apply({}, "principal", () => authorized);
  h.credentials.resolve({ botId: "bot", secret: "private-secret" });
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("needs_pairing"),
  );
  const pause = pauseWrite((_file, data) => Boolean(JSON.parse(data).plannedConfig));
  h.send(h.service.getApplication(app.id, "principal").pairingCode!, {}, "intent-proof");
  await pause.entered;
  expect(h.store.getConfig()).toBeNull();
  authorized = false;
  pause.resume();
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("cancelled"),
  );
  expect(h.store.getConfig()).toBeNull();
  await vi.waitFor(() =>
    expect(readdirSync(path.join(h.home, "channels", "wecom", "drafts"))).toHaveLength(0),
  );
});

it("async storage: queues a lane and dedupes messages while the first durable claim is pending", async () => {
  const h = await harness();
  await h.pair();
  const pause = pauseWrite(
    (file, data) => file.endsWith("runtime.json") && data.includes('"claimed"'),
  );
  const turn = deferred<string>();
  vi.mocked(h.execution.run).mockReturnValue(turn.promise);
  h.send("first", {}, "paused-first");
  await pause.entered;
  h.send("duplicate", {}, "paused-first");
  h.send("second", {}, "paused-second");
  expect(h.execution.create).not.toHaveBeenCalled();
  pause.resume();
  await vi.waitFor(() => expect(h.execution.run).toHaveBeenCalledOnce());
  expect(h.execution.create).toHaveBeenCalledOnce();
  turn.resolve("done");
  await vi.waitFor(() => expect(h.execution.run).toHaveBeenCalledTimes(2));
  expect(vi.mocked(h.execution.run).mock.calls.map((call) => call[1])).toEqual(["first", "second"]);
  expect(h.execution.create).toHaveBeenCalledOnce();
  expect(
    h.frames.some((frame) => frame.body?.stream?.content === "WeCom conversation is busy."),
  ).toBe(false);
});

it("async storage: consumes permission decisions before responding and rechecks revocation after persistence", async () => {
  const h = await harness();
  await h.pair();
  const turn = deferred<string>();
  vi.mocked(h.execution.run).mockImplementation(async (_agent, _text, permission) => {
    await permission({ id: "pending-approval", description: "Write" });
    return turn.promise;
  });
  h.send("task", {}, "pending-approval-task");
  await vi.waitFor(() => expect(h.frames.some((frame) => frame.body?.template_card)).toBe(true));
  const card = firstCard(h.frames);
  const pause = pauseWrite(
    (file, data) => file.endsWith("runtime.json") && data.includes('"used":true'),
  );
  h.event(card, card.button_list[0]!.key);
  await pause.entered;
  expect(h.execution.respond).not.toHaveBeenCalled();
  h.event(card, card.button_list[0]!.key);
  await h.service.configure({ allowedUsers: [] });
  pause.resume();
  await vi.waitFor(() => {
    const runtime = JSON.parse(
      readFileSync(path.join(h.home, "channels", "wecom", "runtime.json"), "utf8"),
    );
    expect(runtime.permissions[card.task_id].used).toBe(true);
  });
  expect(h.execution.respond).not.toHaveBeenCalled();
  turn.resolve("not delivered");
});

it("saved retry retains its promoted transport when an older initializer resumes validation", async () => {
  const h = await harness();
  vi.mocked(h.execution.validate)
    .mockResolvedValueOnce({})
    .mockRejectedValueOnce(new Error("not ready"));
  const app = await h.service.apply({}, "principal");
  h.credentials.resolve({ botId: "bot", secret: "private-secret" });
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("needs_pairing"),
  );
  h.send(h.service.getApplication(app.id, "principal").pairingCode!, {}, "race-proof");
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("failed"),
  );
  await h.service.stop();
  const restored = new h.module.WecomChannelService(h.options);
  cleanup.push(() => restored.stop());
  const held = deferred<Record<string, never>>();
  vi.mocked(h.execution.validate).mockReturnValueOnce(held.promise);
  const initializing = restored.initialize();
  await vi.waitFor(() => expect(h.execution.validate).toHaveBeenCalledTimes(3));
  await restored.retryApplication(app.id, "principal");
  await vi.waitFor(() =>
    expect(restored.getApplication(app.id, "principal").status).toBe("completed"),
  );
  held.resolve({});
  await initializing;
  expect(h.frames.filter((frame) => frame.cmd === "aibot_subscribe")).toHaveLength(2);
  h.send("still owned", {}, "owned-after-initialize");
  await vi.waitFor(() => expect(h.execution.run).toHaveBeenCalledOnce());
  expect(restored.getStatus().state).toBe("connected");
});

it("async storage: revocation during retry staging cancels the new generation without reconnecting", async () => {
  const h = await harness({ pairingTimeoutMs: 20 });
  const app = await h.service.apply({}, "principal");
  h.credentials.resolve({ botId: "bot", secret: "private-secret" });
  await vi.waitFor(() =>
    expect(h.service.getApplication(app.id, "principal").status).toBe("failed"),
  );
  const pause = pauseWrite((_file, data) => {
    const receipt = JSON.parse(data);
    return receipt.generation === 2 && receipt.snapshot?.status === "starting";
  });
  let authorized = true;
  const retry = h.service.retryApplication(app.id, "principal", () => authorized);
  const rejected = expect(retry).rejects.toThrow("wecom_management_revoked");
  await pause.entered;
  authorized = false;
  pause.resume();
  await rejected;
  expect(h.service.getApplication(app.id, "principal").status).toBe("cancelled");
  expect(h.store.getConfig()).toBeNull();
  expect(h.frames.filter((frame) => frame.cmd === "aibot_subscribe")).toHaveLength(1);
  expect(readdirSync(path.join(h.home, "channels", "wecom", "drafts"))).toHaveLength(0);
});
