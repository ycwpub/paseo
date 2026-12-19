import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { LarkUserIdentityService } from "./user-session/service.js";
import { LarkWorkbenchService } from "./lark-workbench-service.js";
import type { LarkProtocolClientLike } from "./user-session/protocol/client.js";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";
import * as privateFiles from "../../private-files.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0)) await close();
});
const user = (id: string) => ({
  id,
  name: `Person ${id}`,
  avatarUrl: `https://example.com/${id}.png`,
  email: `${id}@example.com`,
  type: 1,
});
const message = (id: string, fromId = "2", chatType = 1): LarkIncomingMessage => ({
  messageId: id,
  chatId: "10",
  chatType,
  type: 2,
  fromId,
  content: "original",
  rootId: "",
  parentId: "",
  threadId: "",
  createTime: Date.now(),
  position: 1,
  cid: "",
  atUserIds: [],
  atMe: false,
  raw: {},
});
async function setup() {
  const home = await mkdtemp(path.join(os.tmpdir(), "workbench-profile-"));
  const resolveUsers = vi.fn<NonNullable<LarkProtocolClientLike["resolveUsers"]>>(async (ids) =>
    ids.map(user),
  );
  const getUserProfile = vi.fn<NonNullable<LarkProtocolClientLike["getUserProfile"]>>(
    async (id) => ({
      ...user(id),
      departmentNames: ["Company / Engineering"],
      departmentError: null,
    }),
  );
  const lookup = vi.fn<NonNullable<LarkProtocolClientLike["lookup"]>>(async () => ({
    chats: new Map([
      [
        "10",
        {
          id: "10",
          name: "Real chat",
          type: 1,
          avatarUrl: "https://example.com/chat.png",
          memberCount: 2,
          userCount: 2,
          lastMessagePosition: 1,
          chatMode: 1,
        },
      ],
    ]),
    chatters: new Map([
      ["2", user("2")],
      ["1", user("1")],
    ]),
  }));
  const client: LarkProtocolClientLike = {
    start: (h) => h.onStatus({ state: "connected" }),
    stop: () => {},
    reconnect: () => {},
    sendText: async () => ({ messageId: "unused" }),
    resolveUsers,
    getUserProfile,
    lookup,
  };
  const identity = new LarkUserIdentityService(home, {
    createClient: () => client,
    run: async () => {
      throw new Error("No task should run");
    },
  });
  await identity.initialize();
  const connect = (userId = "1") =>
    identity.store.connect({
      account: { userId, name: `Owner ${userId}` },
      credentials: {
        region: "feishu",
        userId,
        cookies: { session: "secret-cookie" },
        savedAt: 1,
        appKey: "secret-app",
        csrfToken: "secret-csrf",
        deviceId: "secret-device",
        webAppId: "1",
      },
    });
  const account = await connect();
  const create = async () => {
    const service = new LarkWorkbenchService(home, {
      identity,
      runAI: async () => {
        throw new Error("No AI should run");
      },
      bindConversation: async () => ({}),
    });
    await service.initialize();
    cleanup.push(async () => service.stop());
    return service;
  };
  const service = await create();
  await identity.start();
  await service.store.configure({ accountId: account.id, enabled: true, watchedUserIds: ["3"] });
  cleanup.push(async () => {
    await identity.stop();
    await rm(home, { recursive: true, force: true });
  });
  return {
    home,
    identity,
    account,
    service,
    client,
    resolveUsers,
    getUserProfile,
    lookup,
    connect,
    create,
  };
}

it("persists actual sender/chat avatars and identifies only the non-owner private peer", async () => {
  const s = await setup();
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    message("incoming"),
    "realtime",
  );
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    message("outbound", "1"),
    "realtime",
  );
  const result = await s.service.manage("messages", {
    op: "messages",
    accountId: s.account.id,
    filter: "messages",
  });
  expect(result.error).toBeNull();
  expect(result.messages?.find((m) => m.messageId === "incoming")).toMatchObject({
    senderName: "Person 2",
    senderAvatarUrl: user("2").avatarUrl,
    content: "original",
  });
  expect(s.service.store.conversations(s.account.id)[0]).toMatchObject({
    name: "Real chat",
    avatarUrl: "https://example.com/chat.png",
    counterpartId: "2",
  });
  const restarted = await s.create();
  expect(restarted.store.conversations(s.account.id)[0]?.counterpartId).toBe("2");
  expect(
    restarted.store
      .messages({ op: "messages", accountId: s.account.id, filter: "messages" })
      .messages.find((m) => m.messageId === "incoming"),
  ).toHaveProperty("senderAvatarUrl", user("2").avatarUrl);
});

it("uses the counterpart name and avatar when private chat metadata has no name", async () => {
  const s = await setup();
  const directory = await s.lookup([], []);
  s.lookup.mockResolvedValue({
    chats: new Map([["10", { ...directory.chats.get("10")!, name: "", avatarUrl: "" }]]),
    chatters: directory.chatters,
  });
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    message("unnamed-private"),
    "realtime",
  );
  expect(s.service.store.conversations(s.account.id)[0]).toMatchObject({
    name: "Person 2",
    avatarUrl: user("2").avatarUrl,
    counterpartId: "2",
  });
  const stored = s.service.store.messages({
    op: "messages",
    accountId: s.account.id,
    filter: "messages",
  });
  expect(stored.messages.find((m) => m.messageId === "unnamed-private")?.chatName).toBe("Person 2");
  expect(
    s.service.store.matters({ op: "matters", accountId: s.account.id, filter: "all" }).matters[0]
      ?.chatName,
  ).toBe("Person 2");
});

it("does not assign the owner as counterpart on a first outbound message or a group", async () => {
  const s = await setup();
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    message("outbound", "1"),
    "realtime",
  );
  expect(s.service.store.conversations(s.account.id)[0]?.counterpartId).toBeUndefined();
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    { ...message("group", "2", 2), chatId: "20" },
    "realtime",
  );
  expect(
    s.service.store.conversations(s.account.id).find((c) => c.chatId === "20")?.counterpartId,
  ).toBeUndefined();
});

it("resolves watched users without messages once and reuses private persisted cache after restart", async () => {
  const s = await setup();
  const first = await s.service.manage("list", { op: "list", accountId: s.account.id });
  expect(first.profiles).toEqual([
    expect.objectContaining({
      accountId: s.account.id,
      userId: "3",
      name: "Person 3",
      avatarUrl: user("3").avatarUrl,
      email: user("3").email,
    }),
  ]);
  await s.service.manage("list2", { op: "list", accountId: s.account.id });
  expect(s.resolveUsers).toHaveBeenCalledTimes(1);
  const restarted = await s.create();
  expect(
    (await restarted.manage("list3", { op: "list", accountId: s.account.id })).profiles?.[0]?.name,
  ).toBe("Person 3");
  expect(s.resolveUsers).toHaveBeenCalledTimes(1);
  const saved = await readFile(s.service.store.filePath, "utf8");
  expect(saved).not.toMatch(/secret-cookie|secret-app|secret-csrf|secret-device/);
});

it("batches watched and current sender profiles, retaining messages when lookup fails", async () => {
  const s = await setup();
  s.lookup.mockRejectedValue(new Error("offline"));
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    message("incoming"),
    "realtime",
  );
  const result = await s.service.manage("messages", {
    op: "messages",
    accountId: s.account.id,
    filter: "messages",
  });
  expect(result.error).toBeNull();
  expect(result.messages?.[0]?.content).toBe("original");
  expect(result.profiles?.map((p) => p.userId).sort()).toEqual(["2", "3"]);
  expect(s.resolveUsers).toHaveBeenCalledExactlyOnceWith(expect.arrayContaining(["2", "3"]));
});

it("exposes unavailable profile errors and explicitly retries instead of caching false empty facts", async () => {
  const s = await setup();
  s.resolveUsers.mockRejectedValueOnce(new Error("permission denied"));
  s.getUserProfile.mockRejectedValueOnce(new Error("permission denied"));
  const failed = await s.service.manage("profile", {
    op: "profile",
    accountId: s.account.id,
    userId: "2",
  });
  expect(failed.profile).toMatchObject({
    accountId: s.account.id,
    userId: "2",
    name: "",
    error: expect.any(String),
  });
  expect(failed.profile?.departmentNames).toBeUndefined();
  const retry = await s.service.manage("retry", {
    op: "profile",
    accountId: s.account.id,
    userId: "2",
  });
  expect(retry.profile).toMatchObject({ name: "Person 2", error: null });
  expect(s.resolveUsers).toHaveBeenCalledTimes(2);
});

it("isolates the same profile ID by account and rejects stale account versions after reconnect", async () => {
  const s = await setup();
  const other = await s.connect("4");
  await s.identity.runtime.refresh();
  const profiles = await Promise.all([
    s.service.manage("a", { op: "profile", accountId: s.account.id, userId: "2" }),
    s.service.manage("b", { op: "profile", accountId: other.id, userId: "2" }),
  ]);
  expect(profiles.map((p) => p.profile?.accountId)).toEqual([s.account.id, other.id]);
  expect(profiles.map((p) => p.profile?.name)).toEqual(["Person 2", "Person 2"]);
  expect(s.resolveUsers).toHaveBeenCalledTimes(2);
  const replacement = await s.connect();
  await s.identity.runtime.refresh();
  s.resolveUsers.mockResolvedValue([{ ...user("2"), name: "New version" }]);
  s.getUserProfile.mockResolvedValue({
    ...user("2"),
    name: "New version",
    departmentNames: ["New department"],
    departmentError: null,
  });
  expect(
    (await s.service.manage("new", { op: "profile", accountId: replacement.id, userId: "2" }))
      .profile?.name,
  ).toBe("New version");
  expect(s.resolveUsers).toHaveBeenCalledTimes(3);
});

it("merges identical simultaneous profile reads without duplicate protocol requests", async () => {
  const s = await setup();
  const results = await Promise.all([
    s.service.manage("first", { op: "profile", accountId: s.account.id, userId: "2" }),
    s.service.manage("second", { op: "profile", accountId: s.account.id, userId: "2" }),
  ]);
  expect(results.map((r) => r.profile?.name)).toEqual(["Person 2", "Person 2"]);
  expect(s.resolveUsers).toHaveBeenCalledTimes(1);
  expect(s.getUserProfile).toHaveBeenCalledTimes(1);
});

it("fetches departments only on explicit profile reads and persists the detail TTL across restart", async () => {
  const s = await setup();
  await s.service.manage("list", { op: "list", accountId: s.account.id });
  expect(s.getUserProfile).not.toHaveBeenCalled();
  const detail = await s.service.manage("detail", {
    op: "profile",
    accountId: s.account.id,
    userId: "3",
  });
  expect(detail.profile).toMatchObject({
    name: "Person 3",
    departmentNames: ["Company / Engineering"],
    departmentError: null,
  });
  const restarted = await s.create();
  const again = await restarted.manage("detail2", {
    op: "profile",
    accountId: s.account.id,
    userId: "3",
  });
  expect(again.profile?.departmentNames).toEqual(["Company / Engineering"]);
  expect(s.getUserProfile).toHaveBeenCalledExactlyOnceWith("3");
});

it("preserves known metadata on department failure and retries that failure on the next click", async () => {
  const s = await setup();
  s.getUserProfile.mockRejectedValueOnce(new Error("permission denied"));
  const fail = await s.service.manage("detail", {
    op: "profile",
    accountId: s.account.id,
    userId: "2",
  });
  expect(fail.profile).toMatchObject({
    name: "Person 2",
    avatarUrl: user("2").avatarUrl,
    email: user("2").email,
    error: null,
    departmentError: expect.any(String),
  });
  expect(fail.profile?.departmentNames).toBeUndefined();
  const retry = await s.service.manage("detail2", {
    op: "profile",
    accountId: s.account.id,
    userId: "2",
  });
  expect(retry.profile?.departmentNames).toEqual(["Company / Engineering"]);
  expect(s.resolveUsers).toHaveBeenCalledTimes(1);
  expect(s.getUserProfile).toHaveBeenCalledTimes(2);
});

it("does not import a mismatched user profile from a personal client", async () => {
  const s = await setup();
  s.getUserProfile.mockResolvedValue({
    ...user("9"),
    departmentNames: ["Wrong"],
    departmentError: null,
  });
  const result = await s.service.manage("detail", {
    op: "profile",
    accountId: s.account.id,
    userId: "2",
  });
  expect(result.profile).toMatchObject({
    userId: "2",
    name: "Person 2",
    departmentError: expect.any(String),
  });
  expect(result.profile?.departmentNames).toBeUndefined();
});

it("rejects stale in-flight departments after reconnect and never overwrites the new cache", async () => {
  const s = await setup();
  let finish!: (
    value: Awaited<ReturnType<NonNullable<LarkProtocolClientLike["getUserProfile"]>>>,
  ) => void;
  s.getUserProfile.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const old = s.service.manage("old", { op: "profile", accountId: s.account.id, userId: "2" });
  await vi.waitFor(() => expect(s.getUserProfile).toHaveBeenCalledTimes(1));
  const next = await s.connect();
  await s.identity.runtime.refresh();
  s.getUserProfile.mockResolvedValue({
    ...user("2"),
    name: "New",
    departmentNames: ["New department"],
    departmentError: null,
  });
  expect(
    (await s.service.manage("new", { op: "profile", accountId: next.id, userId: "2" })).profile
      ?.name,
  ).toBe("New");
  finish({ ...user("2"), name: "Old", departmentNames: ["Old department"], departmentError: null });
  expect((await old).profile?.departmentNames).toBeUndefined();
  const cached = await s.service.manage("new2", { op: "profile", accountId: next.id, userId: "2" });
  expect(cached.profile).toMatchObject({ name: "New", departmentNames: ["New department"] });
});

it("bounds an uncached preview batch, caches it and does not requery for every source message", async () => {
  const s = await setup();
  await s.service.store.configure({
    accountId: s.account.id,
    watchedUserIds: Array.from({ length: 105 }, (_, i) => String(i + 100)),
  });
  const result = await s.service.manage("list", { op: "list", accountId: s.account.id });
  expect(s.resolveUsers.mock.calls[0]?.[0]).toHaveLength(100);
  expect(result.profiles?.filter((p) => !p.error)).toHaveLength(100);
  expect(result.profiles?.filter((p) => p.error)).toHaveLength(5);
  await s.identity.runtime.receive(s.account.id, s.account.version, message("first"), "realtime");
  await s.identity.runtime.receive(s.account.id, s.account.version, message("second"), "realtime");
  expect(s.lookup).toHaveBeenCalledTimes(1);
  expect(s.getUserProfile).not.toHaveBeenCalled();
});

it("refreshes expired previews and department details without treating absent email as an empty fact", async () => {
  const s = await setup();
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  s.resolveUsers.mockResolvedValue([{ ...user("2"), email: "" }]);
  s.getUserProfile.mockResolvedValue({
    ...user("2"),
    email: "",
    departmentNames: ["Engineering"],
    departmentError: null,
  });
  const first = await s.service.manage("first", {
    op: "profile",
    accountId: s.account.id,
    userId: "2",
  });
  expect(first.profile?.email).toBeUndefined();
  clock.mockReturnValue(Date.now() + 300001);
  s.resolveUsers.mockResolvedValue([{ ...user("2"), name: "Changed" }]);
  s.getUserProfile.mockResolvedValue({
    ...user("2"),
    name: "Changed",
    departmentNames: ["Changed department"],
    departmentError: null,
  });
  const second = await s.service.manage("second", {
    op: "profile",
    accountId: s.account.id,
    userId: "2",
  });
  expect(second.profile).toMatchObject({
    name: "Changed",
    departmentNames: ["Changed department"],
  });
  expect(s.getUserProfile).toHaveBeenCalledTimes(2);
  expect(s.resolveUsers).toHaveBeenCalledTimes(2);
});

it("retains messages and known avatars when a private profile cache write fails", async () => {
  const s = await setup();
  vi.spyOn(s.service.store, "saveProfiles").mockRejectedValue(
    new Error("disk failed secret-cookie"),
  );
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    message("retained"),
    "realtime",
  );
  const result = await s.service.manage("messages", {
    op: "messages",
    accountId: s.account.id,
    filter: "messages",
  });
  expect(result.error).toBeNull();
  expect(result.messages?.[0]).toMatchObject({
    content: "original",
    senderName: "Person 2",
    senderAvatarUrl: user("2").avatarUrl,
  });
  expect(result.profiles?.[0]?.error).toEqual(expect.any(String));
  expect(JSON.stringify(result.profiles)).not.toContain("secret-cookie");
});

it("does not let a delayed preview save erase departments or an old version overwrite a new profile", async () => {
  const s = await setup();
  await s.service.manage("detail", { op: "profile", accountId: s.account.id, userId: "2" });
  const preview = {
    profile: {
      accountId: s.account.id,
      userId: "2",
      name: "Person 2",
      departmentError: "not read",
    },
    accountVersion: s.account.version,
    expires: Date.now() + 300000,
  };
  await s.service.store.saveProfiles([preview]);
  expect(
    s.service.store.profile(s.account.id, s.account.version, "2")?.profile.departmentNames,
  ).toEqual(["Company / Engineering"]);
  await s.service.store.saveProfiles([
    {
      ...preview,
      accountVersion: s.account.version + 1,
      profile: { ...preview.profile, name: "New" },
    },
  ]);
  await s.service.store.saveProfiles([preview]);
  expect(s.service.store.profile(s.account.id, s.account.version, "2")).toBeUndefined();
  expect(s.service.store.profile(s.account.id, s.account.version + 1, "2")?.profile.name).toBe(
    "New",
  );
});

it("uses the same personal account for detail reads and exposes missing capability explicitly", async () => {
  const s = await setup();
  delete s.client.getUserProfile;
  const result = await s.service.manage("detail", {
    op: "profile",
    accountId: s.account.id,
    userId: "2",
  });
  expect(result.profile).toMatchObject({
    name: "Person 2",
    departmentError: "当前个人连接不支持部门资料读取。",
  });
  expect(result.profile?.departmentNames).toBeUndefined();
  expect(s.getUserProfile).not.toHaveBeenCalled();
});

it("preserves sender type when cached avatars suppress repeated directory reads, including after restart", async () => {
  const s = await setup();
  const directory = await s.lookup([], []);
  s.lookup.mockClear();
  s.lookup.mockResolvedValue({
    ...directory,
    chatters: new Map([["2", { ...user("2"), type: 2 }]]),
  });
  await s.identity.runtime.receive(s.account.id, s.account.version, message("first"), "realtime");
  await s.identity.runtime.receive(s.account.id, s.account.version, message("second"), "realtime");
  const restarted = await s.create();
  s.lookup.mockResolvedValue({ chats: new Map(), chatters: new Map() });
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    message("restarted"),
    "realtime",
  );
  const result = await restarted.manage("messages", {
    op: "messages",
    accountId: s.account.id,
    filter: "bot_private",
  });
  expect(result.messages?.map((m) => m.messageId).sort()).toEqual(["first", "restarted", "second"]);
  expect(result.messages?.every((m) => m.senderType === "bot")).toBe(true);
});

it("retries incomplete directory metadata after the short failure TTL", async () => {
  const s = await setup();
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  const directory = await s.lookup([], []);
  s.lookup.mockResolvedValue({
    ...directory,
    chatters: new Map([["2", { ...user("2"), name: "" }]]),
  });
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    message("missing-name"),
    "realtime",
  );
  const first = await s.service.manage("first", {
    op: "messages",
    accountId: s.account.id,
    filter: "messages",
  });
  expect(first.profiles?.find((p) => p.userId === "2")?.error).toEqual(expect.any(String));
  expect(s.resolveUsers).toHaveBeenCalledExactlyOnceWith(["3"]);
  clock.mockReturnValue(Date.now() + 30001);
  const retry = await s.service.manage("retry", {
    op: "messages",
    accountId: s.account.id,
    filter: "messages",
  });
  expect(retry.profiles?.find((p) => p.userId === "2")).toMatchObject({
    name: "Person 2",
    error: null,
  });
  expect(s.resolveUsers).toHaveBeenCalledTimes(2);
});

it.each([
  { op: "messages" as const, cached: true },
  { op: "messages" as const, cached: false },
  { op: "list" as const, cached: true },
  { op: "list" as const, cached: false },
])(
  "returns the actual counterpart profile for an outbound-only page with absent Chat metadata: $op cached=$cached",
  async ({ op, cached }) => {
    const s = await setup();
    await s.service.store.configure({ accountId: s.account.id, watchedUserIds: [] });
    s.lookup.mockResolvedValue({
      chats: new Map(),
      chatters: new Map(
        cached
          ? [
              ["2", user("2")],
              ["1", user("1")],
            ]
          : [["1", user("1")]],
      ),
    });
    await s.identity.runtime.receive(
      s.account.id,
      s.account.version,
      { ...message("peer"), createTime: 1700000000000 },
      "realtime",
    );
    await s.identity.runtime.receive(
      s.account.id,
      s.account.version,
      { ...message("owner", "1"), createTime: 1700000001000 },
      "realtime",
    );
    const conversation = s.service.store.conversations(s.account.id)[0]!;
    expect(conversation).toMatchObject({
      name: cached ? "Person 2" : "10",
      counterpartId: "2",
    });
    expect(conversation.avatarUrl).toBe(cached ? user("2").avatarUrl : undefined);
    const result = await s.service.manage(
      "outbound-page",
      op === "list"
        ? { op, accountId: s.account.id }
        : { op, accountId: s.account.id, chatId: "10", filter: "messages", limit: 1 },
    );
    expect(result.error).toBeNull();
    if (op === "messages") {
      expect(result.messages).toHaveLength(1);
      expect(result.messages?.[0]).toMatchObject({
        messageId: "owner",
        senderId: "1",
        outbound: true,
      });
    } else expect(result.conversations?.[0]?.counterpartId).toBe("2");
    const peer = result.profiles?.find((profile) => profile.userId === conversation.counterpartId);
    expect(peer).toMatchObject({
      accountId: s.account.id,
      userId: "2",
      name: "Person 2",
      avatarUrl: user("2").avatarUrl,
      email: user("2").email,
      error: null,
    });
    expect(peer?.userId).not.toBe(s.account.userId);
    if (cached) expect(s.resolveUsers).not.toHaveBeenCalled();
    else expect(s.resolveUsers).toHaveBeenCalledExactlyOnceWith(["2"]);
    expect(s.getUserProfile).not.toHaveBeenCalled();
  },
);

it("scopes counterpart profiles to the current account and current message page, excluding groups and owner identities", async () => {
  const s = await setup();
  await s.service.store.configure({ accountId: s.account.id, watchedUserIds: [] });
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    message("owner", "1"),
    "realtime",
  );
  const other = await s.connect("4");
  await s.identity.runtime.refresh();
  await s.service.store.conversation({
    accountId: other.id,
    chatId: "10",
    chatType: "private",
    name: "10",
    counterpartId: "9",
  });
  await s.service.store.conversation({
    accountId: s.account.id,
    chatId: "20",
    chatType: "private",
    name: "20",
    counterpartId: "8",
  });
  await s.service.store.conversation({
    accountId: s.account.id,
    chatId: "30",
    chatType: "group",
    name: "30",
    counterpartId: "7",
  });
  await s.service.store.conversation({
    accountId: s.account.id,
    chatId: "40",
    chatType: "private",
    name: "40",
    counterpartId: "1",
  });
  const page = await s.service.manage("page", {
    op: "messages",
    accountId: s.account.id,
    chatId: "10",
    filter: "messages",
    limit: 1,
  });
  expect(page.profiles?.map((p) => p.userId)).toEqual(["1"]);
  const list = await s.service.manage("list", { op: "list", accountId: s.account.id });
  expect(list.profiles?.map((p) => p.userId)).toEqual(["8"]);
  expect(list.profiles?.every((p) => p.accountId === s.account.id)).toBe(true);
  expect(s.resolveUsers).toHaveBeenCalledExactlyOnceWith(["8"]);
});

it("resolves counterpart profiles under the new credential version instead of importing the old cache", async () => {
  const s = await setup();
  await s.service.store.configure({ accountId: s.account.id, watchedUserIds: [] });
  await s.identity.runtime.receive(s.account.id, s.account.version, message("peer"), "realtime");
  expect(s.service.store.profile(s.account.id, s.account.version, "2")?.profile.name).toBe(
    "Person 2",
  );
  const next = await s.connect();
  await s.identity.runtime.refresh();
  s.resolveUsers.mockResolvedValue([
    { ...user("2"), name: "Current peer", avatarUrl: "https://example.com/current.png" },
  ]);
  const result = await s.service.manage("current", { op: "list", accountId: next.id });
  expect(result.profiles).toEqual([
    expect.objectContaining({
      accountId: next.id,
      userId: "2",
      name: "Current peer",
      avatarUrl: "https://example.com/current.png",
    }),
  ]);
  expect(s.resolveUsers).toHaveBeenCalledExactlyOnceWith(["2"]);
  expect(s.service.store.profile(next.id, next.version, "2")?.profile.name).toBe("Current peer");
});

it("keeps the 100-user protocol batch bound when selecting counterpart profiles from a large list", async () => {
  const s = await setup();
  await s.service.store.configure({ accountId: s.account.id, watchedUserIds: [] });
  for (let i = 0; i < 105; i++)
    await s.service.store.conversation({
      accountId: s.account.id,
      chatId: String(1000 + i),
      chatType: "private",
      name: "",
      counterpartId: String(100 + i),
    });
  const list = await s.service.manage("list", { op: "list", accountId: s.account.id });
  expect(s.resolveUsers).toHaveBeenCalledTimes(1);
  expect(s.resolveUsers.mock.calls[0]?.[0]).toHaveLength(100);
  expect(list.profiles).toHaveLength(105);
  expect(list.profiles?.filter((p) => !p.error)).toHaveLength(100);
  expect(list.profiles?.filter((p) => p.error)).toHaveLength(5);
  expect(s.getUserProfile).not.toHaveBeenCalled();
});

function failProfileDisk(filePath: string) {
  const write = privateFiles.writePrivateFileAtomic;
  return vi
    .spyOn(privateFiles, "writePrivateFileAtomic")
    .mockImplementation(async (target, data) => {
      if (target === filePath)
        throw Object.assign(new Error("EIO secret-cookie secret-device"), { code: "EIO" });
      await write(target, data);
    });
}

it.each(["detail", "preview"] as const)(
  "quality cache: retains successfully read %s fields on real store EIO",
  async (mode) => {
    const s = await setup();
    const disk = failProfileDisk(s.service.store.filePath);
    const result = await s.service.manage(
      "eio",
      mode === "detail"
        ? { op: "profile", accountId: s.account.id, userId: "3" }
        : { op: "list", accountId: s.account.id },
    );
    const profile = mode === "detail" ? result.profile : result.profiles?.[0];
    expect(profile).toMatchObject({
      name: "Person 3",
      avatarUrl: user("3").avatarUrl,
      email: user("3").email,
      error: expect.stringContaining("缓存"),
    });
    if (mode === "detail")
      expect(profile).toMatchObject({
        departmentNames: ["Company / Engineering"],
        departmentError: null,
      });
    expect(JSON.stringify(result)).not.toMatch(/EIO|secret-cookie|secret-device/);
    expect(s.service.store.profile(s.account.id, s.account.version, "3")).toBeUndefined();
    disk.mockRestore();
    const restarted = await s.create();
    expect(restarted.store.profile(s.account.id, s.account.version, "3")).toBeUndefined();
    const retry = await restarted.manage("retry", {
      op: "profile",
      accountId: s.account.id,
      userId: "3",
    });
    expect(retry.profile).toMatchObject({ name: "Person 3", error: null });
  },
);

it.each(["missing", "empty", "partial", "renamed"] as const)(
  "quality cache: expired %s preview merges known basics and persists its own TTL",
  async (mode) => {
    const s = await setup();
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    s.getUserProfile.mockResolvedValue({
      ...user("3"),
      departmentError: "部门无权限。",
    });
    await s.service.manage("known", { op: "profile", accountId: s.account.id, userId: "3" });
    clock.mockReturnValue(now + 300001);
    const replacement = {
      id: "3",
      name: mode === "renamed" ? "Renamed" : "",
      avatarUrl: mode === "partial" ? "https://example.com/new.png" : "",
      email: "",
    };
    s.resolveUsers.mockResolvedValue(mode === "missing" ? [] : [replacement]);
    const result = await s.service.manage("refresh", { op: "list", accountId: s.account.id });
    const expected = {
      name: mode === "renamed" ? "Renamed" : "Person 3",
      avatarUrl: mode === "partial" ? replacement.avatarUrl : user("3").avatarUrl,
      email: user("3").email,
      departmentError: "部门无权限。",
      error: mode === "renamed" ? null : expect.any(String),
    };
    expect(result.profiles?.[0]).toMatchObject(expected);
    const ttl = mode === "renamed" ? 300000 : 30000;
    expect(s.service.store.profile(s.account.id, s.account.version, "3")?.expires).toBe(
      now + 300001 + ttl,
    );
    const restarted = await s.create();
    expect(restarted.store.profile(s.account.id, s.account.version, "3")?.profile).toMatchObject(
      expected,
    );
    const calls = s.resolveUsers.mock.calls.length;
    clock.mockReturnValue(now + 300001 + ttl - 1);
    expect(
      (await restarted.manage("cached", { op: "list", accountId: s.account.id })).profiles?.[0],
    ).toMatchObject(expected);
    expect(s.resolveUsers).toHaveBeenCalledTimes(calls);
    clock.mockReturnValue(now + 300001 + ttl);
    s.resolveUsers.mockResolvedValue([user("3")]);
    expect(
      (await restarted.manage("retry", { op: "list", accountId: s.account.id })).profiles?.[0],
    ).toMatchObject({ name: "Person 3", error: null });
    expect(s.resolveUsers).toHaveBeenCalledTimes(calls + 1);
  },
);

it("quality cache: directory seed and direct store merge cannot erase same-version basics", async () => {
  const s = await setup();
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  await s.service.manage("known", { op: "profile", accountId: s.account.id, userId: "2" });
  clock.mockReturnValue(now + 300001);
  s.lookup.mockResolvedValue({
    chats: new Map(),
    chatters: new Map([["2", { id: "2", name: "", avatarUrl: "", email: "" }]]),
  });
  await s.identity.runtime.receive(s.account.id, s.account.version, message("seed"), "realtime");
  const result = await s.service.manage("seeded", {
    op: "messages",
    accountId: s.account.id,
    filter: "messages",
  });
  expect(result.profiles?.find((p) => p.userId === "2")).toMatchObject({
    name: "Person 2",
    avatarUrl: user("2").avatarUrl,
    email: user("2").email,
    error: expect.any(String),
  });
  await s.service.store.saveProfiles([
    {
      profile: {
        accountId: s.account.id,
        userId: "2",
        name: "",
        avatarUrl: "",
        email: "",
        error: "missing",
      },
      accountVersion: s.account.version,
      expires: now + 330001,
    },
  ]);
  const restarted = await s.create();
  expect(restarted.store.profile(s.account.id, s.account.version, "2")?.profile).toMatchObject({
    name: "Person 2",
    avatarUrl: user("2").avatarUrl,
    email: user("2").email,
    error: "missing",
  });
});

it.each(["account", "version"] as const)(
  "quality cache: missing preview never borrows basics from another %s",
  async (mode) => {
    const s = await setup();
    await s.service.manage("known", { op: "profile", accountId: s.account.id, userId: "3" });
    const next = await s.connect(mode === "account" ? "4" : "1");
    await s.identity.runtime.refresh();
    await s.service.store.configure({ accountId: next.id, enabled: true, watchedUserIds: ["3"] });
    s.resolveUsers.mockResolvedValue([]);
    const result = await s.service.manage("missing", { op: "list", accountId: next.id });
    expect(result.profiles?.[0]).toMatchObject({
      accountId: next.id,
      userId: "3",
      name: "",
      error: expect.any(String),
    });
    expect(result.profiles?.[0]?.avatarUrl).toBeUndefined();
    expect(result.profiles?.[0]?.email).toBeUndefined();
    const restarted = await s.create();
    expect(restarted.store.profile(next.id, next.version, "3")?.profile.name).toBe("");
  },
);

it.each([
  { mode: "detail" as const, change: "version" },
  { mode: "detail" as const, change: "disconnect" },
  { mode: "preview" as const, change: "version" },
  { mode: "preview" as const, change: "disconnect" },
])(
  "quality cache: rejects $mode results when $change occurs during failed persistence",
  async ({ mode, change }) => {
    const s = await setup();
    if (mode === "detail") await s.service.manage("base", { op: "list", accountId: s.account.id });
    let entered!: () => void;
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const write = privateFiles.writePrivateFileAtomic;
    vi.spyOn(privateFiles, "writePrivateFileAtomic").mockImplementation(async (target, data) => {
      if (target !== s.service.store.filePath) return write(target, data);
      entered();
      await blocked;
      throw Object.assign(new Error("EIO secret-cookie"), { code: "EIO" });
    });
    const pending = s.service.manage(
      "pending",
      mode === "detail"
        ? { op: "profile", accountId: s.account.id, userId: "3" }
        : { op: "list", accountId: s.account.id },
    );
    await waiting;
    if (change === "version") await s.connect();
    else await s.identity.store.disconnect(s.account.id);
    await s.identity.runtime.refresh();
    release();
    const result = await pending;
    const profile = mode === "detail" ? result.profile : result.profiles?.[0];
    expect(profile?.name).toBe("");
    expect(profile?.error).toMatch(/凭据|断开|失效|连接/);
    expect(profile?.avatarUrl).toBeUndefined();
    expect(profile?.departmentNames).toBeUndefined();
    expect(JSON.stringify(result)).not.toMatch(/secret-cookie|缓存/);
  },
);
