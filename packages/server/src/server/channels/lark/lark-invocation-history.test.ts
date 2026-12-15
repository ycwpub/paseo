import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  LarkInvocationContextStore,
  readLarkInvocationContext,
  type LarkInvocationInput,
} from "./lark-invocation-context.js";
import { LarkInvocationHistoryReader } from "./lark-invocation-history.js";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "lark-history-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

async function context(overrides: Partial<LarkInvocationInput> = {}) {
  const store = await LarkInvocationContextStore.open(home);
  return await store.bind(
    await store.create({
      receivingBotId: "bot-substitute",
      receivingAppId: "cli_substitute",
      historyBotId: "bot-original",
      historyAppId: "cli_original",
      userId: "ou_user",
      chatId: "oc_chat",
      threadId: "omt_topic",
      rootMessageId: "om_root",
      messageId: "om_current",
      quotedMessageId: "om_quote",
      beforeTime: 2000,
      ...overrides,
    }),
    "agent-one",
    home,
  );
}

function message(id = "om_answer", overrides = {}) {
  return {
    message_id: id,
    chat_id: "oc_chat",
    thread_id: "omt_topic",
    root_id: "om_root",
    create_time: "1000",
    sender: { sender_type: "app" },
    message_type: "file",
    body: { content: JSON.stringify({ file_key: "file_key_1", file_name: "report.pdf" }) },
    ...overrides,
  };
}

function transport() {
  return {
    list: vi.fn(async () => ({ items: [message()], nextToken: "older" })),
    get: vi.fn(async (id: string) => message(id)),
    resource: vi.fn(async () => Readable.from([Buffer.from("pdf-content")])),
  };
}

test("invocation binding rejects another agent and expired IDs", async () => {
  const record = await context();
  await expect(
    readLarkInvocationContext({
      paseoHome: home,
      invocationId: record.invocationId,
      agentId: "another-agent",
    }),
  ).rejects.toThrow("does not belong");
  await expect(
    readLarkInvocationContext({
      paseoHome: home,
      invocationId: record.invocationId,
      agentId: "agent-one",
      now: record.expiresAt,
    }),
  ).rejects.toThrow("expired");
});

test("bounded index retains bots and rejects cross-invocation cursors", async () => {
  const record = await context();
  const api = transport();
  const reader = new LarkInvocationHistoryReader(record, api);
  const index = await reader.index({ limit: 30 });
  expect(index.messages[0]?.messageId).toBe("om_answer");
  expect(index.messages[0]?.senderType).toBe("app");
  expect(api.list).toHaveBeenCalledWith(expect.objectContaining({ limit: 30, beforeTime: 2000 }));
  expect(index.nextCursor).toBeTruthy();
  const otherReader = new LarkInvocationHistoryReader(await context(), api);
  await expect(otherReader.index({ cursor: index.nextCursor! })).rejects.toThrow("cursor");
  await expect(reader.index({ limit: 101 })).rejects.toThrow();
});

test("full quote includes both card representations and attachment download validates its key", async () => {
  const api = transport();
  const reader = new LarkInvocationHistoryReader(await context(), api);
  const quote = await reader.quote();
  expect(quote.messageId).toBe("om_quote");
  expect(quote.representations).toHaveLength(2);
  expect(quote.attachments).toEqual([{ key: "file_key_1", type: "file", name: "report.pdf" }]);
  expect(api.get).toHaveBeenCalledWith("om_quote", true);
  await expect(reader.attachment("om_quote", "forged_key")).rejects.toThrow("not in");
  expect(api.resource).not.toHaveBeenCalled();
  const resource = await reader.attachment("om_quote", "file_key_1");
  expect(resource.bytes.toString()).toBe("pdf-content");
});

test("full message reads deny another chat/topic, and report transport errors without secrets", async () => {
  const api = transport();
  const reader = new LarkInvocationHistoryReader(await context(), api);
  api.get.mockResolvedValue(message("om_elsewhere", { chat_id: "oc_other" }));
  await expect(reader.message("om_elsewhere")).rejects.toThrow("outside");
  api.get.mockResolvedValue(
    message("om_elsewhere", { thread_id: "omt_other", root_id: "om_other" }),
  );
  await expect(reader.message("om_elsewhere")).rejects.toThrow("outside");
  api.get.mockRejectedValue(new Error("Authorization: Bearer secret"));
  await expect(reader.message("om_answer")).rejects.toThrow("message_unavailable");
});

test("resource streams stop at the byte limit", async () => {
  const api = transport();
  api.resource.mockResolvedValue(Readable.from([Buffer.alloc(20 * 1024 * 1024 + 1)]));
  const reader = new LarkInvocationHistoryReader(await context(), api);
  await expect(reader.attachment("om_answer", "file_key_1")).rejects.toThrow("size limit");
});

test("a root-only topic never includes another topic or unidentifiable messages", async () => {
  const record = await context({ threadId: null });
  const api = transport();
  api.list.mockResolvedValue({
    items: [
      message("om_answer", { thread_id: null }),
      message("om_root", { thread_id: null, root_id: null }),
      message("om_current", { thread_id: null, root_id: null }),
      message("om_other", { thread_id: "omt_other", root_id: "om_other_root" }),
      message("om_unknown", { thread_id: null, root_id: null }),
    ],
    nextToken: "older",
  });
  const reader = new LarkInvocationHistoryReader(record, api);
  const index = await reader.index();
  expect(index.messages.map((item) => item.messageId)).toEqual([
    "om_answer",
    "om_root",
    "om_current",
  ]);
  expect(index.warnings).toContain("messages_outside_scope_or_size_limit_omitted");
  api.get.mockResolvedValue(message("om_other", { root_id: "om_other_root" }));
  await expect(reader.message("om_other")).rejects.toThrow("outside");
  api.get.mockResolvedValue(message("om_quote", { root_id: null, thread_id: null }));
  expect((await reader.quote()).messageId).toBe("om_quote");
});

test("relay history uses the original immutable question anchor, not the generated delivery ID", async () => {
  const historyAnchor = {
    messageId: "om_original",
    beforeTime: 2000,
    threadId: null,
    rootMessageId: "om_root",
    parentMessageId: "om_quote",
    quotedMessageId: "om_quote",
  };
  const record = await context({
    ...historyAnchor,
    messageId: "om_generated_delivery",
    historyAnchor,
  });
  const api = transport();
  api.list.mockResolvedValue({
    items: [
      message("om_original", { thread_id: null, root_id: null }),
      message("om_generated_delivery", { thread_id: null, root_id: null }),
      message("om_other", { thread_id: "omt_other", root_id: "om_other_root" }),
    ],
    nextToken: "older",
  });
  const reader = new LarkInvocationHistoryReader(record, api);
  expect((await reader.index()).messages.map((item) => item.messageId)).toEqual(["om_original"]);
  api.get.mockResolvedValue(message("om_original", { thread_id: null, root_id: null }));
  expect((await reader.message("om_original")).messageId).toBe("om_original");
  expect(record.messageId).toBe("om_generated_delivery");
  expect(Object.isFrozen(record.historyAnchor)).toBe(true);
});

test("legitimate null-thread and null-root context retains explicit chat scope", async () => {
  const record = await context({ threadId: null, rootMessageId: null, quotedMessageId: null });
  expect(record).toMatchObject({ historyScope: "chat" });
  const index = await new LarkInvocationHistoryReader(record, transport()).index();
  expect(index.messages.map((item) => item.messageId)).toEqual(["om_answer"]);
});

test("a known parent with unresolved topic identity is a visible failure, not chat scope", async () => {
  const record = await context({
    threadId: null,
    rootMessageId: null,
    quotedMessageId: "om_parent",
    parentMessageId: "om_parent",
  });
  const api = transport();
  const reader = new LarkInvocationHistoryReader(record, api);
  await expect(reader.index()).rejects.toThrow("history_scope_unresolved");
  await expect(reader.message("om_answer")).rejects.toThrow("history_scope_unresolved");
  expect(api.list).not.toHaveBeenCalled();
  expect(api.get).not.toHaveBeenCalled();
});

test("spoofing the owning agent ID without its launch credential is rejected", async () => {
  const record = await context();
  await expect(
    readLarkInvocationContext({
      paseoHome: home,
      invocationId: record.invocationId,
      agentId: "agent-one",
    }),
  ).rejects.toThrow("identity credential");
});

test("group selection reads another topic and later messages without changing the source", async () => {
  const record = await context();
  const api = transport();
  api.list.mockResolvedValue({
    items: [message("om_b", { thread_id: "topic_b", root_id: "root_b", create_time: "3000" })],
    nextToken: "more",
  });
  api.get.mockResolvedValue(
    message("om_b", { thread_id: "topic_b", root_id: "root_b", create_time: "3000" }),
  );
  const reader = new LarkInvocationHistoryReader(record, api, { scope: "group", endTime: 4000 });
  expect((await reader.index()).messages.map((m) => m.messageId)).toEqual(["om_b"]);
  expect((await reader.attachment("om_b", "file_key_1")).bytes.toString()).toBe("pdf-content");
  expect(record.threadId).toBe("omt_topic");
  expect(api.list).toHaveBeenCalledWith(
    expect.objectContaining({ threadId: null, beforeTime: 4000 }),
  );
});

test("explicit topic selection enforces that topic, source chat and selected time", async () => {
  const api = transport();
  api.list.mockResolvedValue({
    items: [
      message("ok", { thread_id: "topic_b", root_id: "root_b", create_time: "3000" }),
      message("early", { thread_id: "topic_b", create_time: "1000" }),
      message("a"),
      message("foreign", { chat_id: "other", thread_id: "topic_b" }),
    ],
    nextToken: null,
  });
  const reader = new LarkInvocationHistoryReader(await context(), api, {
    scope: "topic",
    threadId: "topic_b",
    startTime: 2500,
    endTime: 3500,
  });
  expect((await reader.index()).messages.map((m) => m.messageId)).toEqual(["ok"]);
  api.get.mockResolvedValue(message("foreign", { chat_id: "other", thread_id: "topic_b" }));
  await expect(reader.message("foreign")).rejects.toThrow("outside");
});

test("cursors freeze query time and cannot be moved across scope, thread or time", async () => {
  const record = await context();
  const api = transport();
  const first = await new LarkInvocationHistoryReader(record, api, { scope: "group" }).index();
  const next = new LarkInvocationHistoryReader(record, api, { scope: "group" });
  await next.index({ cursor: first.nextCursor! });
  const calls = api.list.mock.calls as unknown as [{ beforeTime: number }][];
  expect(calls[1][0].beforeTime).toBe(calls[0][0].beforeTime);
  for (const selection of [
    { scope: "topic", threadId: "topic_b" },
    { scope: "group", startTime: 2500 },
  ]) {
    await expect(
      new LarkInvocationHistoryReader(
        record,
        api,
        selection as { scope: "group" | "topic"; threadId?: string; startTime?: number },
      ).index({ cursor: first.nextCursor! }),
    ).rejects.toThrow("cursor");
  }
});

test("unresolved source topic can explicitly query the same group", async () => {
  const record = await context({ threadId: null, rootMessageId: null, parentMessageId: "unknown" });
  expect(
    (
      await new LarkInvocationHistoryReader(record, transport(), {
        scope: "group",
        endTime: 4000,
      }).index()
    ).messages,
  ).toHaveLength(1);
});
