import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { LarkUserAccount } from "@getpaseo/protocol/channel/lark/user-identity";
import type { LarkProtocolClientLike } from "../user-session/protocol/client.js";
import type {
  LarkChatInfo,
  LarkChatterInfo,
  LarkIncomingMessage,
} from "../user-session/protocol/proto.js";
import { LarkUserRuntime } from "../user-session/runtime.js";
import { LarkUserStore } from "../user-session/store.js";
import type { PersonalSendInput } from "./schemas.js";
import { createPersonalToolHost } from "./runtime.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
  vi.restoreAllMocks();
});

async function setup() {
  const home = await mkdtemp(path.join(os.tmpdir(), "personal-tool-host-"));
  const store = new LarkUserStore(home);
  cleanup.push(async () => rm(home, { recursive: true, force: true }));
  await store.initialize();
  const account = await store.connect({
    account: { userId: "1", name: "Owner", email: "owner@example.test" },
    credentials: {
      region: "feishu",
      userId: "1",
      cookies: { session: "private-session" },
      savedAt: 1,
      appKey: "private-key",
      csrfToken: "private-csrf",
      deviceId: "d",
      webAppId: "1",
    },
  });
  const chat: LarkChatInfo = {
    id: "10",
    name: "Group",
    type: 2,
    chatMode: 1,
    userCount: 2,
    memberCount: 2,
    lastMessagePosition: 1,
    avatarUrl: "",
  };
  const chats = new Map([[chat.id, chat]]);
  const chatters = new Map<string, LarkChatterInfo>();
  const source: LarkIncomingMessage = {
    messageId: "20",
    chatId: "10",
    fromId: "2",
    type: 4,
    chatType: 2,
    content: "Source",
    createTime: 1,
    position: 1,
    cid: "",
    atUserIds: [],
    atMe: false,
    rootId: "",
    parentId: "",
    threadId: "",
    raw: { status: 1 },
  };
  const lookup = vi.fn(async () => ({ chats, chatters }));
  const messagesByIds = vi.fn(async () => [source]);
  const sendText = vi.fn(async (_input: Parameters<LarkProtocolClientLike["sendText"]>[0]) => ({
    messageId: "99",
  }));
  const client: LarkProtocolClientLike = {
    start: vi.fn(),
    stop: vi.fn(),
    reconnect: vi.fn(),
    sendText,
    lookup,
    messagesByIds,
  };
  let currentClient = client;
  const createClient = vi.fn(() => currentClient);
  const runtime = new LarkUserRuntime({
    store,
    createClient,
    run: async () => {
      throw new Error("No agents in host tests");
    },
  });
  cleanup.push(async () => {
    await runtime.stop();
    await runtime.drain();
  });
  await runtime.start();
  await store.setStatus(account.id, account.version, "connected");
  const host = createPersonalToolHost({ runtime, store });
  const input: PersonalSendInput = {
    accountId: account.id,
    accountVersion: account.version,
    chatId: "10",
    text: "Hello",
    requestId: "caller-request",
  };
  return {
    store,
    runtime,
    account,
    chat,
    chats,
    chatters,
    source,
    client,
    lookup,
    messagesByIds,
    sendText,
    createClient,
    host,
    input,
    replaceClient: async () => {
      currentClient = { ...client, sendText: vi.fn(async () => ({ messageId: "100" })) };
      await runtime.stop();
      await runtime.start();
    },
  };
}

it.each<LarkUserAccount["state"]>(["idle", "connecting", "connected", "reconnecting", "expired"])(
  "projects account state %s with connection availability and no private fields",
  async (state) => {
    const s = await setup();
    await s.store.setStatus(s.account.id, s.account.version, state, "private-session");
    expect(await s.host.accounts()).toEqual([
      {
        id: s.account.id,
        name: "Owner",
        version: s.account.version,
        state,
        connected: state !== "expired",
      },
    ]);
    expect(s.createClient).toHaveBeenCalledTimes(1);
    expect(s.sendText).not.toHaveBeenCalled();
  },
);

it("projects a logged-out account without reconnecting", async () => {
  const s = await setup();
  await s.store.disconnect(s.account.id);
  expect(await s.host.accounts()).toEqual([
    {
      id: s.account.id,
      name: "Owner",
      version: s.account.version + 1,
      state: "disconnected",
      connected: false,
    },
  ]);
  expect(s.createClient).toHaveBeenCalledTimes(1);
});

it.each([undefined, "Group"])(
  "returns version-bearing runtime chats for query %s",
  async (query) => {
    const s = await setup();
    const result = { chats: [], chatQuery: { complete: true, missingTimeCount: 0 } };
    const read = vi.spyOn(s.runtime, "chats").mockResolvedValue(result);
    expect(await s.host.chats(s.account.id, s.account.version, query)).toEqual({
      accountId: s.account.id,
      accountVersion: s.account.version,
      chats: result,
    });
    expect(read).toHaveBeenCalledWith(s.account.id, query === undefined ? {} : { query });
    expect(s.sendText).not.toHaveBeenCalled();
  },
);

it("returns version-bearing contacts without changing search queries", async () => {
  const s = await setup();
  const result = [{ id: "2", name: "User", email: "user@example.test" }];
  const read = vi.spyOn(s.runtime, "searchUsers").mockResolvedValue(result);
  expect(await s.host.contacts(s.account.id, s.account.version, [" User ", "User"])).toEqual({
    accountId: s.account.id,
    accountVersion: s.account.version,
    contacts: result,
  });
  expect(read).toHaveBeenCalledWith(s.account.id, [" User ", "User"]);
  expect(s.sendText).not.toHaveBeenCalled();
});

it("prepares an existing chat without sending and delivers with the protocol request ID", async () => {
  const s = await setup();
  const prepared = await s.host.prepare(s.input);
  expect(s.lookup).toHaveBeenCalledWith(["10"], []);
  expect(s.messagesByIds).not.toHaveBeenCalled();
  expect(s.sendText).not.toHaveBeenCalled();
  expect(() => prepared.recheck()).not.toThrow();
  expect(await prepared.deliver("12345")).toEqual({ messageId: "99" });
  expect(s.sendText).toHaveBeenCalledExactlyOnceWith({
    chatId: "10",
    text: "Hello",
    requestId: "12345",
  });
  expect(s.createClient).toHaveBeenCalledTimes(1);
});

it("keeps the prepared account, chat and text independent of subsequent input changes", async () => {
  const s = await setup();
  const prepared = await s.host.prepare(s.input);
  Object.assign(s.input, {
    accountId: "other",
    accountVersion: 999,
    chatId: "11",
    text: "Changed",
  });
  prepared.recheck();
  await prepared.deliver("123");
  expect(s.sendText).toHaveBeenCalledExactlyOnceWith({
    chatId: "10",
    text: "Hello",
    requestId: "123",
  });
});

it.each(["account", "version", "expired", "logout"])(
  "rejects unavailable %s before any send lookup",
  async (kind) => {
    const s = await setup();
    if (kind === "account") s.input.accountId = "missing";
    if (kind === "version") s.input.accountVersion += 1;
    if (kind === "expired") await s.store.setStatus(s.account.id, s.account.version, "expired");
    if (kind === "logout") await s.store.disconnect(s.account.id);
    await expect(s.host.prepare(s.input)).rejects.toThrow();
    expect(s.lookup).not.toHaveBeenCalled();
    expect(s.sendText).not.toHaveBeenCalled();
  },
);

it.each(["missing capability", "missing chat", "wrong chat"])(
  "rejects %s rather than creating a conversation",
  async (kind) => {
    const s = await setup();
    if (kind === "missing capability") s.client.lookup = undefined;
    if (kind === "missing chat") s.chats.clear();
    if (kind === "wrong chat") s.chat.id = "11";
    await expect(s.host.prepare(s.input)).rejects.toThrow();
    expect(s.sendText).not.toHaveBeenCalled();
    expect(s.createClient).toHaveBeenCalledTimes(1);
  },
);

it.each(["logout", "expired", "replacement"])(
  "rejects %s at recheck and delivery",
  async (kind) => {
    const s = await setup();
    const prepared = await s.host.prepare(s.input);
    if (kind === "logout") await s.store.disconnect(s.account.id);
    if (kind === "expired") await s.store.setStatus(s.account.id, s.account.version, "expired");
    if (kind === "replacement") await s.replaceClient();
    expect(() => prepared.recheck()).toThrow();
    await expect(prepared.deliver("123")).rejects.toThrow();
    expect(s.sendText).not.toHaveBeenCalled();
  },
);

it.each(["chats", "contacts"])(
  "rejects a wrong account version before reading %s",
  async (method) => {
    const s = await setup();
    const chats = vi.spyOn(s.runtime, "chats");
    const contacts = vi.spyOn(s.runtime, "searchUsers");
    const read =
      method === "chats"
        ? s.host.chats(s.account.id, s.account.version + 1)
        : s.host.contacts(s.account.id, s.account.version + 1, ["User"]);
    await expect(read).rejects.toThrow();
    expect(chats).not.toHaveBeenCalled();
    expect(contacts).not.toHaveBeenCalled();
  },
);

it.each(["chats", "contacts"])("rechecks the client after reading %s", async (method) => {
  const s = await setup();
  vi.spyOn(s.runtime, "chats").mockImplementation(async () => {
    await s.replaceClient();
    return { chats: [], chatQuery: { complete: true, missingTimeCount: 0 } };
  });
  vi.spyOn(s.runtime, "searchUsers").mockImplementation(async () => {
    await s.replaceClient();
    return [];
  });
  const read =
    method === "chats"
      ? s.host.chats(s.account.id, s.account.version)
      : s.host.contacts(s.account.id, s.account.version, ["User"]);
  await expect(read).rejects.toThrow("connection changed");
  expect(s.sendText).not.toHaveBeenCalled();
});

it.each(["chats", "contacts"])("rechecks the account version after reading %s", async (method) => {
  const s = await setup();
  vi.spyOn(s.runtime, "chats").mockImplementation(async () => {
    await s.store.disconnect(s.account.id);
    return { chats: [], chatQuery: { complete: true, missingTimeCount: 0 } };
  });
  vi.spyOn(s.runtime, "searchUsers").mockImplementation(async () => {
    await s.store.disconnect(s.account.id);
    return [];
  });
  const read =
    method === "chats"
      ? s.host.chats(s.account.id, s.account.version)
      : s.host.contacts(s.account.id, s.account.version, ["User"]);
  await expect(read).rejects.toThrow();
  expect(s.sendText).not.toHaveBeenCalled();
});

it("rejects a connection change during chat lookup", async () => {
  const s = await setup();
  s.lookup.mockImplementation(async () => {
    await s.replaceClient();
    return { chats: s.chats, chatters: s.chatters };
  });
  await expect(s.host.prepare(s.input)).rejects.toThrow("connection changed");
  expect(s.sendText).not.toHaveBeenCalled();
});

it.each([
  {
    name: "ordinary quote",
    chatType: 2,
    chatMode: 1,
    rootId: "",
    threadId: "",
    target: { rootId: "20", quote: true, threadChat: false },
  },
  {
    name: "main-chat quote with an earlier root",
    chatType: 2,
    chatMode: 1,
    rootId: "15",
    threadId: "20",
    target: { rootId: "20", quote: true, threadChat: false },
  },
  {
    name: "ordinary group thread",
    chatType: 2,
    chatMode: 1,
    rootId: "15",
    threadId: "12",
    target: { rootId: "15", quote: false, threadChat: false },
  },
  {
    name: "ordinary thread without root",
    chatType: 2,
    chatMode: 1,
    rootId: "",
    threadId: "12",
    target: { rootId: "12", quote: false, threadChat: false },
  },
  {
    name: "topic group",
    chatType: 3,
    chatMode: 1,
    rootId: "15",
    threadId: "12",
    target: { rootId: "15", quote: false, threadChat: true },
  },
  {
    name: "topic group root",
    chatType: 3,
    chatMode: 1,
    rootId: "",
    threadId: "",
    target: { rootId: "20", quote: false, threadChat: true },
  },
  {
    name: "chat mode 2",
    chatType: 2,
    chatMode: 2,
    rootId: "",
    threadId: "12",
    target: { rootId: "12", quote: false, threadChat: true },
  },
  {
    name: "chat mode 3",
    chatType: 2,
    chatMode: 3,
    rootId: "15",
    threadId: "12",
    target: { rootId: "15", quote: false, threadChat: true },
  },
])(
  "preserves $name through the authoritative reply target",
  async ({ chatType, chatMode, rootId, threadId, target }) => {
    const s = await setup();
    Object.assign(s.chat, { type: chatType, chatMode });
    Object.assign(s.source, { chatType, rootId, threadId });
    const prepared = await s.host.prepare({ ...s.input, messageId: "20" });
    expect(s.messagesByIds).toHaveBeenCalledExactlyOnceWith(["20"]);
    expect(s.sendText).not.toHaveBeenCalled();
    await prepared.deliver("123");
    expect(s.sendText).toHaveBeenCalledExactlyOnceWith({
      chatId: "10",
      text: "Hello",
      requestId: "123",
      ...target,
    });
  },
);

it("preserves a source message's topic-group type even without a directory topic hint", async () => {
  const s = await setup();
  Object.assign(s.source, { chatType: 3, rootId: "15", threadId: "12" });
  const prepared = await s.host.prepare({ ...s.input, messageId: "20" });
  await prepared.deliver("123");
  expect(s.sendText).toHaveBeenCalledExactlyOnceWith({
    chatId: "10",
    text: "Hello",
    requestId: "123",
    rootId: "15",
    quote: false,
    threadChat: true,
  });
});

it("quotes a private source message without group-topic lookup", async () => {
  const s = await setup();
  s.chat.type = 1;
  s.source.chatType = 1;
  const prepared = await s.host.prepare({ ...s.input, messageId: "20" });
  await prepared.deliver("123");
  expect(s.lookup).toHaveBeenCalledTimes(1);
  expect(s.sendText).toHaveBeenCalledExactlyOnceWith({
    chatId: "10",
    text: "Hello",
    requestId: "123",
    rootId: "20",
    quote: true,
    threadChat: false,
  });
});

it.each([
  "unsupported",
  "missing",
  "wrong ID",
  "wrong chat",
  "deleted status",
  "deleted flag",
  "duplicate",
])("refuses an invalid reply source: %s", async (kind) => {
  const s = await setup();
  if (kind === "unsupported") s.client.messagesByIds = undefined;
  if (kind === "missing") s.messagesByIds.mockResolvedValue([]);
  if (kind === "wrong ID") s.source.messageId = "21";
  if (kind === "wrong chat") s.source.chatId = "11";
  if (kind === "deleted status") s.source.raw.status = 2;
  if (kind === "deleted flag") s.source.raw.deleted = true;
  if (kind === "duplicate") s.messagesByIds.mockResolvedValue([s.source, { ...s.source }]);
  await expect(s.host.prepare({ ...s.input, messageId: "20" })).rejects.toThrow();
  expect(s.sendText).not.toHaveBeenCalled();
});

it.each([
  { type: 3, chatMode: 1 },
  { type: 2, chatMode: 2 },
  { type: 2, chatMode: 3 },
])("refuses ambiguous plain sends to topic groups ($type/$chatMode)", async (topic) => {
  const s = await setup();
  Object.assign(s.chat, topic);
  await expect(s.host.prepare(s.input)).rejects.toThrow("topic");
  expect(s.sendText).not.toHaveBeenCalled();
});

it("allows a plain send to an existing private chat", async () => {
  const s = await setup();
  s.chat.type = 1;
  const prepared = await s.host.prepare(s.input);
  await prepared.deliver("123");
  expect(s.sendText).toHaveBeenCalledExactlyOnceWith({
    chatId: "10",
    text: "Hello",
    requestId: "123",
  });
});

it("rechecks after fetching a reply source", async () => {
  const s = await setup();
  s.messagesByIds.mockImplementation(async () => {
    await s.store.setStatus(s.account.id, s.account.version, "expired");
    return [s.source];
  });
  await expect(s.host.prepare({ ...s.input, messageId: "20" })).rejects.toThrow();
  expect(s.lookup).toHaveBeenCalledTimes(1);
  expect(s.sendText).not.toHaveBeenCalled();
});

it("rechecks after reply-target topic lookup", async () => {
  const s = await setup();
  s.lookup.mockImplementationOnce(async () => ({ chats: s.chats, chatters: s.chatters }));
  s.lookup.mockImplementationOnce(async () => {
    await s.replaceClient();
    return { chats: s.chats, chatters: s.chatters };
  });
  await expect(s.host.prepare({ ...s.input, messageId: "20" })).rejects.toThrow(
    "connection changed",
  );
  expect(s.sendText).not.toHaveBeenCalled();
});

it("verifies distinct mention users while preserving display names, order and offsets", async () => {
  const s = await setup();
  const userId = "9007199254740993";
  s.chatters.set(userId, { id: userId, name: "Directory name", avatarUrl: "", email: "", type: 1 });
  const mentions = [
    { userId, content: "Alias", offset: 0 },
    { userId, content: "Alias", offset: 11 },
  ];
  const prepared = await s.host.prepare({ ...s.input, text: "@Alias and @Alias", mentions });
  expect(s.lookup).toHaveBeenCalledExactlyOnceWith(["10"], [userId]);
  expect(s.sendText).not.toHaveBeenCalled();
  await prepared.deliver("123");
  expect(s.sendText).toHaveBeenCalledExactlyOnceWith({
    chatId: "10",
    text: "@Alias and @Alias",
    mentions,
    requestId: "123",
  });
});

it.each([
  { name: "absent token in send", text: "Hello", offset: undefined, messageId: undefined },
  { name: "absent token in reply", text: "Hello", offset: undefined, messageId: "20" },
  { name: "shifted offset in send", text: "@Alias", offset: 1, messageId: undefined },
  { name: "shifted offset in reply", text: "@Alias", offset: 1, messageId: "20" },
  { name: "out-of-bounds offset in send", text: "@Alias", offset: 100, messageId: undefined },
  { name: "out-of-bounds offset in reply", text: "@Alias", offset: 100, messageId: "20" },
])(
  "rejects invalid mention encoding during prepare: $name",
  async ({ text, offset, messageId }) => {
    const s = await setup();
    s.chatters.set("2", { id: "2", name: "User", avatarUrl: "", email: "", type: 1 });
    await expect(
      s.host.prepare({
        ...s.input,
        text,
        messageId,
        mentions: [{ userId: "2", content: "Alias", ...(offset === undefined ? {} : { offset }) }],
      }),
    ).rejects.toThrow(/@/u);
    expect(s.sendText).not.toHaveBeenCalled();
  },
);

it.each([false, true])(
  "resolves mention users when lookup metadata is incomplete (%s)",
  async (missingType) => {
    const s = await setup();
    if (missingType) s.chatters.set("2", { id: "2", name: "User", avatarUrl: "", email: "" });
    const resolveUsers = vi.fn(async () => [
      { id: "2", name: "User", avatarUrl: "", email: "", type: 1 },
    ]);
    s.client.resolveUsers = resolveUsers;
    const mentions = [{ userId: "2", content: "Alias" }];
    const prepared = await s.host.prepare({ ...s.input, text: "@Alias", mentions });
    expect(resolveUsers).toHaveBeenCalledExactlyOnceWith(["2"]);
    await prepared.deliver("123");
    expect(s.sendText).toHaveBeenCalledExactlyOnceWith({
      chatId: "10",
      text: "@Alias",
      mentions,
      requestId: "123",
    });
  },
);

it.each(["missing", "wrong ID", "bot", "unknown type"])(
  "refuses a mention that is not a confirmed user (%s)",
  async (kind) => {
    const s = await setup();
    let type: LarkChatterInfo["type"] = 1;
    if (kind === "bot") type = 2;
    if (kind === "unknown type") type = undefined;
    if (kind !== "missing")
      s.chatters.set("2", {
        id: kind === "wrong ID" ? "3" : "2",
        name: "User",
        avatarUrl: "",
        email: "",
        type,
      });
    await expect(
      s.host.prepare({ ...s.input, text: "@Alias", mentions: [{ userId: "2", content: "Alias" }] }),
    ).rejects.toThrow();
    expect(s.sendText).not.toHaveBeenCalled();
  },
);

it("does not accept a known bot even if fallback metadata claims it is a user", async () => {
  const s = await setup();
  s.chatters.set("2", { id: "2", name: "Bot", avatarUrl: "", email: "", type: 2 });
  const resolveUsers = vi.fn(async () => [
    { id: "2", name: "User", avatarUrl: "", email: "", type: 1 },
  ]);
  s.client.resolveUsers = resolveUsers;
  await expect(
    s.host.prepare({ ...s.input, text: "@Alias", mentions: [{ userId: "2", content: "Alias" }] }),
  ).rejects.toThrow();
  expect(resolveUsers).not.toHaveBeenCalled();
  expect(s.sendText).not.toHaveBeenCalled();
});

it.each([
  { users: [] },
  { users: [{ id: "3", name: "Other", avatarUrl: "", email: "", type: 1 }] },
  { users: [{ id: "2", name: "Bot", avatarUrl: "", email: "", type: 2 }] },
  { users: [{ id: "2", name: "Unknown", avatarUrl: "", email: "" }] },
])("refuses incomplete or non-user fallback results $users", async ({ users }) => {
  const s = await setup();
  s.client.resolveUsers = vi.fn(async () => users);
  await expect(
    s.host.prepare({ ...s.input, text: "@Alias", mentions: [{ userId: "2", content: "Alias" }] }),
  ).rejects.toThrow("mention");
  expect(s.sendText).not.toHaveBeenCalled();
});

it("freezes mention names and offsets before asynchronous preparation", async () => {
  const s = await setup();
  s.chatters.set("2", { id: "2", name: "User", avatarUrl: "", email: "", type: 1 });
  const mentions = [{ userId: "2", content: "Alias", offset: 0 }];
  const pending = s.host.prepare({ ...s.input, text: "@Alias", mentions });
  Object.assign(mentions[0], { userId: "3", content: "Changed", offset: 10 });
  const prepared = await pending;
  await prepared.deliver("123");
  expect(s.sendText).toHaveBeenCalledExactlyOnceWith({
    chatId: "10",
    text: "@Alias",
    mentions: [{ userId: "2", content: "Alias", offset: 0 }],
    requestId: "123",
  });
});

it("combines verified mentions with the original topic reply target", async () => {
  const s = await setup();
  s.chat.type = 3;
  Object.assign(s.source, { rootId: "15", threadId: "12" });
  s.chatters.set("2", { id: "2", name: "User", avatarUrl: "", email: "", type: 1 });
  const mentions = [{ userId: "2", content: "Alias", offset: 0 }];
  const prepared = await s.host.prepare({ ...s.input, messageId: "20", text: "@Alias", mentions });
  await prepared.deliver("123");
  expect(s.sendText).toHaveBeenCalledExactlyOnceWith({
    chatId: "10",
    text: "@Alias",
    mentions,
    requestId: "123",
    rootId: "15",
    quote: false,
    threadChat: true,
  });
});

it("rechecks after resolving mention users", async () => {
  const s = await setup();
  s.client.resolveUsers = vi.fn(async () => {
    await s.replaceClient();
    return [{ id: "2", name: "User", avatarUrl: "", email: "", type: 1 }];
  });
  await expect(
    s.host.prepare({ ...s.input, text: "@Alias", mentions: [{ userId: "2", content: "Alias" }] }),
  ).rejects.toThrow("connection changed");
  expect(s.sendText).not.toHaveBeenCalled();
});

it.each([
  { type: 3, chatMode: 1 },
  { type: 2, chatMode: 2 },
  { type: 2, chatMode: 3 },
])(
  "preserves verified topic metadata if the reply lookup omits the chat ($type/$chatMode)",
  async (topic) => {
    const s = await setup();
    Object.assign(s.chat, topic);
    Object.assign(s.source, { rootId: "15", threadId: "12" });
    s.lookup.mockResolvedValueOnce({ chats: s.chats, chatters: s.chatters });
    s.lookup.mockResolvedValueOnce({ chats: new Map(), chatters: new Map() });
    const prepared = await s.host.prepare({ ...s.input, messageId: "20" });
    await prepared.deliver("123");
    expect(s.sendText).toHaveBeenCalledExactlyOnceWith({
      chatId: "10",
      text: "Hello",
      requestId: "123",
      rootId: "15",
      quote: false,
      threadChat: true,
    });
  },
);

it("does not report a persisted connected account as available when the runtime is stopped", async () => {
  const s = await setup();
  await s.runtime.stop();
  expect(await s.host.accounts()).toEqual([
    {
      id: s.account.id,
      name: "Owner",
      version: s.account.version,
      state: "connected",
      connected: false,
    },
  ]);
  expect(s.createClient).toHaveBeenCalledTimes(1);
});

it("uses the real runtime query paths with an isolated protocol client", async () => {
  const s = await setup();
  const groups = [{ id: "10", name: "Group", type: "group" as const, memberCount: 2 }];
  const users = [{ id: "2", name: "User", email: "user@example.test" }];
  const searchGroups = vi.fn(async () => ({ chats: groups, complete: true }));
  const searchUsers = vi.fn(async () => users);
  s.client.searchGroups = searchGroups;
  s.client.searchUsers = searchUsers;
  expect(await s.host.chats(s.account.id, s.account.version, "Group")).toEqual({
    accountId: s.account.id,
    accountVersion: s.account.version,
    chats: {
      chats: groups,
      chatQuery: { complete: true, missingTimeCount: 0, groupsOnly: true },
    },
  });
  expect(await s.host.contacts(s.account.id, s.account.version, ["User"])).toEqual({
    accountId: s.account.id,
    accountVersion: s.account.version,
    contacts: users,
  });
  expect(searchGroups).toHaveBeenCalledExactlyOnceWith("group");
  expect(searchUsers).toHaveBeenCalledExactlyOnceWith("user");
  expect(s.sendText).not.toHaveBeenCalled();
  expect(s.createClient).toHaveBeenCalledTimes(1);
});
