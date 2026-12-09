import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { LarkChannelClientAdapter, LarkResolvedUser } from "./lark-client-adapter.js";
import { LarkChannelStore } from "./lark-channel-store.js";
import { LarkDirectoryService } from "./lark-directory-service.js";
import { LarkDirectoryStore } from "./lark-directory-store.js";
import type { LarkUserOAuthService } from "./lark-user-oauth-service.js";
import { LarkApiError } from "./lark-api-request.js";

describe("LarkDirectoryService", () => {
  let paseoHome: string;
  let channelStore: LarkChannelStore;
  let directoryStore: LarkDirectoryStore;

  beforeEach(async () => {
    paseoHome = await mkdtemp(path.join(tmpdir(), "paseo-lark-directory-service-"));
    const logger = pino({ level: "silent" });
    channelStore = await LarkChannelStore.open({ paseoHome, logger });
    await channelStore.configure({
      createNew: true,
      appId: "cli_test",
      appSecret: "secret",
    });
    directoryStore = await LarkDirectoryStore.open({ paseoHome, logger });
  });

  afterEach(async () => {
    vi.useRealTimers();
    await rm(paseoHome, { recursive: true, force: true });
  });

  function createService(
    adapter: Partial<LarkChannelClientAdapter>,
    userAccessToken = "u-token",
  ): LarkDirectoryService {
    return new LarkDirectoryService(
      channelStore,
      directoryStore,
      adapter as LarkChannelClientAdapter,
      {
        getStatus: vi.fn(() => ({
          appId: "cli_test",
          authorized: true,
          needsAuthorization: false,
          expiresAt: null,
          refreshTokenExpiresAt: null,
          openId: "ou_owner",
          email: null,
          displayName: "授权用户",
          scope: null,
        })),
        getValidUserAccessToken: vi.fn(async () => userAccessToken),
      } as unknown as LarkUserOAuthService,
    );
  }

  function scanMessage(openId: string, displayName: string, chatType = "p2p") {
    return {
      message_id: `om_${openId}`,
      chat_id: "oc_scan",
      chat_type: chatType,
      create_time: "1796817600000",
      sender: { id: openId, id_type: "open_id", sender_type: "user", sender_name: displayName },
      body: { content: JSON.stringify({ text: "扫描消息" }) },
    };
  }

  test("automatic history fills an unnamed contact before unavailable profile lookup", async () => {
    await directoryStore.observeUser("cli_test", { openId: "ou_peer" }, new Date().toISOString());
    const listChatMessages = vi.fn(async () => [
      scanMessage("ou_other", "其他人", "group"),
      scanMessage("ou_peer", "Lark user", "group"),
      scanMessage("ou_peer", "历史姓名", "group"),
    ]);
    const resolveUserByOpenId = vi.fn(async () => {
      throw new Error("contact permission denied");
    });
    const service = createService({ listChatMessages, resolveUserByOpenId });
    expect(
      await service.refreshUserByOpenId("cli_test", "ou_peer", {
        chatId: "oc_scan",
        chatType: "group",
      }),
    ).toMatchObject({ displayName: "历史姓名" });
    expect(listChatMessages).toHaveBeenCalledWith(
      expect.objectContaining({ appId: "cli_test" }),
      "oc_scan",
      expect.objectContaining({ pageSize: 50, sortType: "ByCreateTimeDesc" }),
    );
    expect(resolveUserByOpenId).not.toHaveBeenCalled();
    const reopened = await LarkDirectoryStore.open({
      paseoHome,
      logger: pino({ level: "silent" }),
    });
    expect(reopened.findUser("cli_test", "ou_peer")?.displayName).toBe("历史姓名");
  });

  test("automatic history reads the current bot thread before the chat", async () => {
    await directoryStore.observeUser("cli_test", { openId: "ou_peer" }, new Date().toISOString());
    const listThreadMessages = vi.fn(async () => [scanMessage("ou_peer", "话题姓名", "group")]);
    const listChatMessages = vi.fn(async () => []);
    const service = createService({ listThreadMessages, listChatMessages });
    expect(
      (
        await service.refreshUserByOpenId("cli_test", "ou_peer", {
          chatId: "oc_scan",
          chatType: "group",
          threadId: "omt_current",
        })
      )?.displayName,
    ).toBe("话题姓名");
    expect(listThreadMessages).toHaveBeenCalledWith(
      expect.objectContaining({ appId: "cli_test" }),
      "omt_current",
      { pageSize: 50, sortType: "ByCreateTimeDesc" },
    );
    expect(listChatMessages).not.toHaveBeenCalled();
  });

  test("automatic history gates private user reads and never searches unrelated private chats", async () => {
    await directoryStore.observeUser("cli_test", { openId: "ou_peer" }, new Date().toISOString());
    const getValidUserAccessToken = vi.fn(async () => "authorized-token");
    const listChatMessagesAsUser = vi.fn(async () => [scanMessage("ou_peer", "私聊姓名")]);
    const searchPrivateMessagesAsUser = vi.fn();
    const service = new LarkDirectoryService(
      channelStore,
      directoryStore,
      {
        listChatMessages: vi.fn(async () => []),
        listChatMessagesAsUser,
        searchPrivateMessagesAsUser,
      } as unknown as LarkChannelClientAdapter,
      {
        getStatus: () => ({ openId: "ou_owner" }),
        getValidUserAccessToken,
      } as unknown as LarkUserOAuthService,
    );
    expect(
      (
        await service.refreshUserByOpenId("cli_test", "ou_peer", {
          chatId: "oc_scan",
          chatType: "p2p",
        })
      )?.displayName,
    ).toBe("私聊姓名");
    expect(getValidUserAccessToken).toHaveBeenCalledWith("cli_test", [
      "offline_access",
      "im:message.p2p_msg:get_as_user",
      "im:message:readonly",
    ]);
    expect(listChatMessagesAsUser).toHaveBeenCalledWith(
      expect.objectContaining({ appId: "cli_test" }),
      "oc_scan",
      expect.any(Object),
      "authorized-token",
    );
    expect(searchPrivateMessagesAsUser).not.toHaveBeenCalled();
  });

  test("automatic history returns authorization failure without reading as an unauthorized user", async () => {
    const listChatMessagesAsUser = vi.fn();
    const service = new LarkDirectoryService(
      channelStore,
      directoryStore,
      {
        listChatMessages: vi.fn(async () => []),
        listChatMessagesAsUser,
      } as unknown as LarkChannelClientAdapter,
      {
        getValidUserAccessToken: vi.fn(async () => {
          throw new Error("缺少私聊读取授权");
        }),
      } as unknown as LarkUserOAuthService,
    );
    await expect(
      service.refreshUserByOpenId("cli_test", "ou_peer", {
        chatId: "oc_scan",
        chatType: "p2p",
      }),
    ).rejects.toThrow("缺少私聊读取授权");
    expect(listChatMessagesAsUser).not.toHaveBeenCalled();
  });

  test("automatic history cannot infer a peer name from outgoing or another chat's messages", async () => {
    await directoryStore.observeUser("cli_test", { openId: "ou_peer" }, new Date().toISOString());
    const service = createService({
      listChatMessages: vi.fn(async () => [
        scanMessage("ou_owner", "自己", "group"),
        { ...scanMessage("ou_peer", "其他聊天姓名", "group"), chat_id: "oc_other" },
        {
          ...scanMessage("ou_peer", "机器人姓名", "group"),
          sender: {
            id: "ou_peer",
            id_type: "open_id",
            sender_type: "app",
            sender_name: "机器人姓名",
          },
        },
      ]),
    });
    expect(
      (
        await service.refreshUserByOpenId("cli_test", "ou_peer", {
          chatId: "oc_scan",
          chatType: "group",
        })
      )?.displayName,
    ).toBeNull();
  });

  test("automatic history shares concurrent chat reads between contacts and expires cached empty results", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-09T00:00:00Z"));
    await directoryStore.observeUser("cli_test", { openId: "ou_a" }, new Date().toISOString());
    await directoryStore.observeUser("cli_test", { openId: "ou_b" }, new Date().toISOString());
    const listChatMessages = vi.fn(async () => []);
    const service = createService({ listChatMessages });
    const context = { chatId: "oc_scan", chatType: "group" };
    await Promise.all(
      ["ou_a", "ou_b"].map((id) => service.refreshUserByOpenId("cli_test", id, context)),
    );
    await service.refreshUserByOpenId("cli_test", "ou_a", context);
    expect(listChatMessages).toHaveBeenCalledTimes(1);
    listChatMessages.mockResolvedValue([scanMessage("ou_a", "后来姓名", "group")]);
    vi.setSystemTime(new Date("2026-12-09T00:11:00Z"));
    expect((await service.refreshUserByOpenId("cli_test", "ou_a", context))?.displayName).toBe(
      "后来姓名",
    );
    expect(listChatMessages).toHaveBeenCalledTimes(2);
  });

  test("automatic history caches errors distinctly from empty results and preserves group bot identity", async () => {
    const listChatMessages = vi.fn(async () => {
      throw new Error("机器人群消息读取失败");
    });
    const listChatMessagesAsUser = vi.fn();
    const service = createService({ listChatMessages, listChatMessagesAsUser });
    for (let i = 0; i < 2; i++) {
      await expect(
        service.refreshUserByOpenId("cli_test", "ou_peer", {
          chatId: "oc_scan",
          chatType: "group",
        }),
      ).rejects.toThrow("机器人群消息读取失败");
    }
    expect(listChatMessages).toHaveBeenCalledTimes(1);
    expect(listChatMessagesAsUser).not.toHaveBeenCalled();
  });

  test.each(["manual", "deleted", "credentials"])(
    "automatic history protects a contact when %s changes during a request",
    async (change) => {
      await directoryStore.observeUser("cli_test", { openId: "ou_peer" }, new Date().toISOString());
      let deliver!: (messages: unknown[]) => void;
      const response = new Promise<unknown[]>((resolve) => {
        deliver = resolve;
      });
      let started!: () => void;
      const requestStarted = new Promise<void>((resolve) => {
        started = resolve;
      });
      const service = createService({
        listChatMessages: async () => {
          started();
          return response;
        },
      });
      const refresh = service.refreshUserByOpenId("cli_test", "ou_peer", {
        chatId: "oc_scan",
        chatType: "group",
      });
      await requestStarted;
      if (change === "manual") {
        await directoryStore.updateUser(
          "cli_test",
          "ou_peer",
          {
            displayName: "并发手工备注",
            email: null,
          },
          new Date().toISOString(),
        );
      } else if (change === "deleted") {
        await directoryStore.deleteUsers("cli_test", ["ou_peer"]);
      } else {
        await channelStore.configure({ appId: "cli_test", appSecret: "replacement-secret" });
      }
      deliver([scanMessage("ou_peer", "迟到历史姓名", "group")]);
      await refresh;
      expect(directoryStore.findUser("cli_test", "ou_peer")?.displayName ?? null).toBe(
        change === "manual" ? "并发手工备注" : null,
      );
    },
  );

  test.each(["deleted", "credentials"])(
    "automatic history profile fallback discards results after %s changes",
    async (change) => {
      await directoryStore.observeUser("cli_test", { openId: "ou_peer" }, new Date().toISOString());
      let deliver!: (user: LarkResolvedUser) => void;
      const response = new Promise<LarkResolvedUser>((resolve) => {
        deliver = resolve;
      });
      let started!: () => void;
      const requestStarted = new Promise<void>((resolve) => {
        started = resolve;
      });
      const service = createService({
        listChatMessages: vi.fn(async () => []),
        resolveUserByOpenId: async () => {
          started();
          return response;
        },
      });
      const refresh = service.refreshUserByOpenId("cli_test", "ou_peer", {
        chatId: "oc_scan",
        chatType: "group",
      });
      await requestStarted;
      if (change === "deleted") await directoryStore.deleteUsers("cli_test", ["ou_peer"]);
      else await channelStore.configure({ appId: "cli_test", appSecret: "replacement-secret" });
      deliver({ openId: "ou_peer", displayName: "失效资料姓名", email: null });
      await refresh;
      expect(directoryStore.findUser("cli_test", "ou_peer")?.displayName ?? null).toBeNull();
    },
  );

  test.each(["private", "group"])(
    "%s scan fills existing blank names with email present and isolates App IDs",
    async (kind) => {
      await directoryStore.observeUser(
        "cli_test",
        { openId: "ou_existing", email: "existing@example.com" },
        "2026-12-09T00:00:00Z",
      );
      await directoryStore.createUser(
        "cli_test",
        "ou_manual",
        { displayName: "手工备注", email: null },
        "2026-12-09T00:00:00Z",
      );
      await directoryStore.observeUser(
        "cli_other",
        { openId: "ou_existing", displayName: "其他应用姓名" },
        "2026-12-09T00:00:00Z",
      );
      const rawMessages = [
        scanMessage("ou_existing", "扫描姓名", kind === "private" ? "p2p" : "group"),
        scanMessage("ou_manual", "通讯录姓名", kind === "private" ? "p2p" : "group"),
        scanMessage("ou_new", "新联系人", kind === "private" ? "p2p" : "group"),
      ];
      const resolveUserByOpenId = vi.fn(async () => {
        throw new Error("contact:user.base:readonly permission denied");
      });
      const service = createService({
        searchPrivateMessagesAsUser: vi.fn(async () => rawMessages),
        listChatMessages: vi.fn(async () => rawMessages),
        resolveUserByOpenId,
      });
      const candidates =
        kind === "private"
          ? await service.scanRecentPrivateUsers("cli_test", { lookbackMinutes: 30 })
          : (
              await service.scanGroupUsers("cli_test", "oc_scan", {
                lookbackMinutes: 30,
                startTime: 1796817000,
                endTime: 1796818000,
              })
            ).candidates;
      expect(candidates.find((user) => user.openId === "ou_existing")).toMatchObject({
        displayName: "扫描姓名",
        inDirectory: true,
      });
      expect(candidates.find((user) => user.openId === "ou_manual")?.displayName).toBe("手工备注");
      expect(directoryStore.findUser("cli_test", "ou_existing")).toMatchObject({
        displayName: "扫描姓名",
        email: "existing@example.com",
      });
      expect(directoryStore.findUser("cli_other", "ou_existing")?.displayName).toBe("其他应用姓名");
      expect(directoryStore.findUser("cli_test", "ou_new")).toBeNull();
      expect(resolveUserByOpenId).not.toHaveBeenCalled();
      const reloaded = await LarkDirectoryStore.open({
        paseoHome,
        logger: pino({ level: "silent" }),
      });
      expect(reloaded.findUser("cli_test", "ou_existing")?.displayName).toBe("扫描姓名");
    },
  );

  test("scan contact addition completes without querying unavailable contact profiles", async () => {
    const resolveUserByOpenId = vi.fn(async () => {
      throw new Error("permission denied");
    });
    const service = createService({ resolveUserByOpenId });
    for (const displayName of ["扫描姓名", null]) {
      await expect(
        service.addRecentPrivateUser("cli_test", {
          openId: displayName ? "ou_named" : "ou_unnamed",
          displayName,
          firstMessageContent: "消息证据",
          firstMessageAt: "2026-12-09T00:00:00Z",
        }),
      ).resolves.toMatchObject({ displayName });
    }
    expect(resolveUserByOpenId).not.toHaveBeenCalled();
  });

  test("bounds optional profile cooldowns while preserving the newest contact cooldown", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-09T00:00:00Z"));
    const resolveUserByOpenId = vi.fn(async () => {
      throw new Error("暂时不可查询");
    });
    const service = createService({ resolveUserByOpenId });
    for (let i = 0; i <= 512; i++) await service.refreshUserByOpenId("cli_test", `ou_${i}`);
    await service.refreshUserByOpenId("cli_test", "ou_512");
    expect(resolveUserByOpenId).toHaveBeenCalledTimes(513);
    await service.refreshUserByOpenId("cli_test", "ou_0");
    expect(resolveUserByOpenId).toHaveBeenCalledTimes(514);
  });

  test("deduplicates optional refresh failures, allows explicit retry and retries after cooldown", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-09T00:00:00Z"));
    await directoryStore.observeUser("cli_test", { openId: "ou_alice" }, new Date().toISOString());
    const resolveUserByOpenId = vi.fn(async () => {
      throw new Error("contact permission denied");
    });
    const service = createService({ resolveUserByOpenId });
    await Promise.all(
      Array.from({ length: 5 }, () => service.refreshUserByOpenId("cli_test", "ou_alice")),
    );
    await service.refreshUserByOpenId("cli_test", "ou_alice");
    expect(resolveUserByOpenId).toHaveBeenCalledTimes(1);
    await expect(service.resolveUserByOpenId("cli_test", "ou_alice")).rejects.toThrow(
      "contact permission denied",
    );
    expect(resolveUserByOpenId).toHaveBeenCalledTimes(2);
    vi.setSystemTime(new Date("2026-12-09T00:11:00Z"));
    await service.refreshUserByOpenId("cli_test", "ou_alice");
    expect(resolveUserByOpenId).toHaveBeenCalledTimes(3);
  });

  test("does not retry optional profiles just because a named scan contact lacks email", async () => {
    await directoryStore.observeUser(
      "cli_test",
      { openId: "ou_alice", displayName: "扫描姓名" },
      "2026-12-09T00:00:00Z",
    );
    const resolveUserByOpenId = vi.fn();
    const service = createService({ resolveUserByOpenId });
    expect((await service.refreshUserByOpenId("cli_test", "ou_alice"))?.displayName).toBe(
      "扫描姓名",
    );
    expect(resolveUserByOpenId).not.toHaveBeenCalled();
  });

  test("application permission failures cool down optional lookups across contacts", async () => {
    const resolveUserByOpenId = vi.fn(async () => {
      throw new LarkApiError("Lark request failed (code: 99991672)", {
        code: 99991672,
        logId: null,
        retryAfterMs: null,
      });
    });
    const service = createService({ resolveUserByOpenId });
    await service.refreshUserByOpenId("cli_test", "ou_alice");
    await service.refreshUserByOpenId("cli_test", "ou_bob");
    expect(resolveUserByOpenId).toHaveBeenCalledTimes(1);
    await channelStore.configure({
      createNew: true,
      appId: "cli_other",
      appSecret: "other-secret",
    });
    await service.refreshUserByOpenId("cli_other", "ou_bob");
    expect(resolveUserByOpenId).toHaveBeenCalledTimes(2);
  });

  test("one application permission denial suppresses a concurrent batch of optional users", async () => {
    const resolveUserByOpenId = vi.fn(async () => {
      throw new LarkApiError("Lark request failed (code: 99991672)", {
        code: 99991672,
        logId: null,
        retryAfterMs: null,
      });
    });
    const service = createService({ resolveUserByOpenId });
    await Promise.all(
      ["ou_alice", "ou_bob", "ou_charlie"].map((openId) =>
        service.refreshUserByOpenId("cli_test", openId),
      ),
    );
    expect(resolveUserByOpenId).toHaveBeenCalledTimes(1);
  });

  test("a delayed optional profile preserves the name filled by a message scan", async () => {
    await directoryStore.observeUser("cli_test", { openId: "ou_alice" }, "2026-12-09T00:00:00Z");
    let deliverProfile: (user: LarkResolvedUser) => void = () => {
      throw new Error("Profile promise not initialized");
    };
    const profile = new Promise<LarkResolvedUser>((resolve) => {
      deliverProfile = resolve;
    });
    let markStarted: () => void = () => {
      throw new Error("Start promise not initialized");
    };
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const service = createService({
      resolveUserByOpenId: async () => {
        markStarted();
        return await profile;
      },
      searchPrivateMessagesAsUser: async () => [scanMessage("ou_alice", "消息里的姓名")],
    });
    const refresh = service.refreshUserByOpenId("cli_test", "ou_alice");
    await started;
    await service.scanRecentPrivateUsers("cli_test", { lookbackMinutes: 30 });
    deliverProfile({
      openId: "ou_alice",
      displayName: "较晚返回的资料姓名",
      email: "alice@example.com",
    });
    expect(await refresh).toMatchObject({
      displayName: "消息里的姓名",
      email: "alice@example.com",
    });
    const reloaded = await LarkDirectoryStore.open({
      paseoHome,
      logger: pino({ level: "silent" }),
    });
    expect(reloaded.findUser("cli_test", "ou_alice")?.displayName).toBe("消息里的姓名");
  });

  test("resolves normalized emails and persists their Open IDs", async () => {
    const resolveUsersByEmails = vi.fn(async () => [
      { email: "alice@example.com", openId: "ou_alice" },
    ]);
    const resolveUserByOpenId = vi.fn(async () => ({
      email: "alice@example.com",
      openId: "ou_alice",
      displayName: "张三",
    }));
    const service = createService({
      resolveUsersByEmails,
      resolveUserByOpenId,
    });

    await expect(service.resolveUsers("cli_test", [" Alice@Example.com "])).resolves.toMatchObject([
      { email: "alice@example.com", openId: "ou_alice", displayName: "张三" },
    ]);
    expect(resolveUsersByEmails).toHaveBeenCalledWith(
      expect.objectContaining({ appId: "cli_test", appSecret: "secret" }),
      ["alice@example.com"],
    );
    expect(service.getState().users).toHaveLength(1);
    expect(resolveUserByOpenId).toHaveBeenCalledWith(
      expect.objectContaining({ appId: "cli_test", appSecret: "secret" }),
      "ou_alice",
    );
  });

  test("reports emails that the bot cannot resolve", async () => {
    const service = createService({
      resolveUsersByEmails: vi.fn(async () => [{ email: "alice@example.com", openId: "ou_alice" }]),
    });

    await expect(
      service.resolveUsers("cli_test", ["alice@example.com", "missing@example.com"]),
    ).rejects.toThrow("missing@example.com");
  });

  test("searches visible Lark users by name and persists their Open IDs", async () => {
    const searchUsers = vi.fn(async () => [
      { email: "alice@example.com", openId: "ou_alice", displayName: "张三" },
    ]);
    const service = createService({ searchUsers });

    await expect(service.resolveUsers("cli_test", ["张三"])).resolves.toMatchObject([
      { email: "alice@example.com", openId: "ou_alice", displayName: "张三" },
    ]);
    expect(searchUsers).toHaveBeenCalledWith(
      expect.objectContaining({ appId: "cli_test", appSecret: "secret" }),
      "张三",
      "u-token",
    );
  });

  test("refreshes and persists a real email for an observed Open ID", async () => {
    await directoryStore.observeUser(
      "cli_test",
      { openId: "ou_alice", displayName: "Lark user" },
      "2026-08-19T00:00:00.000Z",
    );
    const resolveUserByOpenId = vi.fn(async () => ({
      email: "alice@example.com",
      openId: "ou_alice",
      displayName: "Alice",
    }));
    const service = createService({
      resolveUserByOpenId,
    });

    await expect(service.refreshUserByOpenId("cli_test", "ou_alice")).resolves.toMatchObject({
      email: "alice@example.com",
      openId: "ou_alice",
    });
    expect(resolveUserByOpenId).toHaveBeenCalledWith(
      expect.objectContaining({ appId: "cli_test", appSecret: "secret" }),
      "ou_alice",
    );
    expect(directoryStore.findUser("cli_test", "ou_alice")).toMatchObject({
      email: "alice@example.com",
    });
  });

  test("resolves an Open ID and adds the user to the directory", async () => {
    const resolveUserByOpenId = vi.fn(async () => ({
      email: "alice@example.com",
      openId: "ou_alice",
      displayName: "张三",
    }));
    const service = createService({ resolveUserByOpenId });

    await expect(service.resolveUserByOpenId("cli_test", " ou_alice ")).resolves.toMatchObject({
      appId: "cli_test",
      email: "alice@example.com",
      openId: "ou_alice",
      displayName: "张三",
    });
    expect(directoryStore.findUser("cli_test", "ou_alice")).toMatchObject({
      email: "alice@example.com",
      displayName: "张三",
    });
  });

  test("adds a visible user when Lark does not expose the email field", async () => {
    const resolveUserByOpenId = vi.fn(async () => ({
      email: null,
      openId: "ou_yuan",
      displayName: "袁昌旺",
    }));
    const service = createService({ resolveUserByOpenId });

    await expect(service.resolveUserByOpenId("cli_test", "ou_yuan")).resolves.toMatchObject({
      appId: "cli_test",
      email: null,
      openId: "ou_yuan",
      displayName: "袁昌旺",
    });
    expect(directoryStore.findUser("cli_test", "ou_yuan")).toMatchObject({
      email: null,
      displayName: "袁昌旺",
    });
  });

  test("scans recent private users without automatically adding them", async () => {
    const searchPrivateMessagesAsUser = vi.fn(async () => [
      {
        message_id: "om_recent",
        chat_id: "oc_private",
        create_time: "1788768000000",
        sender: {
          id: "ou_recent",
          id_type: "open_id",
          sender_type: "user",
          sender_name: "最近联系人",
        },
        body: { content: JSON.stringify({ text: "最近的私聊消息" }) },
      },
    ]);
    const service = createService({ searchPrivateMessagesAsUser });

    await expect(
      service.scanRecentPrivateUsers("cli_test", { lookbackMinutes: 30 }),
    ).resolves.toEqual([
      expect.objectContaining({
        openId: "ou_recent",
        displayName: "最近联系人",
        lastMessageContent: "最近的私聊消息",
        inDirectory: false,
      }),
    ]);
    expect(directoryStore.findUser("cli_test", "ou_recent")).toBeNull();
    expect(searchPrivateMessagesAsUser).toHaveBeenCalledWith(
      expect.objectContaining({ appId: "cli_test" }),
      expect.objectContaining({
        startTime: expect.any(Number),
        endTime: expect.any(Number),
      }),
      "u-token",
    );
  });

  test("scans group speakers with the bot identity without writing contacts", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-15T12:00:00.000Z"));
    await directoryStore.observeUser(
      "cli_test",
      {
        openId: "ou_alice",
        email: "alice@example.com",
        displayName: "旧名称",
        firstMessageContent: "保留的第一条消息",
        firstMessageAt: "2026-10-01T00:00:00.000Z",
      },
      "2026-10-01T00:00:00.000Z",
    );
    const listChatMessages = vi.fn(async () => [
      {
        message_id: "om_1",
        chat_id: "oc_settlement",
        chat_type: "group",
        msg_type: "text",
        create_time: "1760526000000",
        sender_name: "张三",
        sender: { sender_type: "user", sender_id: { open_id: "ou_alice" } },
        body: { content: JSON.stringify({ text: "群消息" }) },
      },
      {
        message_id: "om_2",
        chat_id: "oc_settlement",
        chat_type: "group",
        msg_type: "text",
        create_time: "1760526060000",
        sender_name: "李四",
        sender: { sender_type: "user", sender_id: { open_id: "ou_bob" } },
        body: { content: JSON.stringify({ text: "另一条群消息" }) },
      },
    ]);
    const listChatMessagesAsUser = vi.fn();
    const resolveUserByOpenId = vi.fn();
    const sendText = vi.fn();
    const service = createService({
      listChatMessages,
      listChatMessagesAsUser,
      resolveUserByOpenId,
      sendText,
    });

    await expect(
      service.scanGroupUsers("cli_test", "oc_settlement", {
        lookbackMinutes: 10_080,
        startTime: 1_760_525_000,
        endTime: 1_760_526_600,
      }),
    ).resolves.toEqual({
      scannedMessageCount: 2,
      users: [],
      candidates: [
        expect.objectContaining({
          openId: "ou_bob",
          displayName: "李四",
          latestMessageContent: "另一条群消息",
          inDirectory: false,
        }),
        expect.objectContaining({
          openId: "ou_alice",
          displayName: "旧名称",
          latestMessageContent: "群消息",
          inDirectory: true,
        }),
      ],
    });
    expect(listChatMessages).toHaveBeenCalledWith(
      expect.objectContaining({ appId: "cli_test", appSecret: "secret" }),
      "oc_settlement",
      { startTime: 1_760_525_000, endTime: 1_760_526_600, pageSize: 0 },
    );
    expect(listChatMessagesAsUser).not.toHaveBeenCalled();
    expect(resolveUserByOpenId).not.toHaveBeenCalled();
    expect(sendText).not.toHaveBeenCalled();
    expect(directoryStore.getState().users).toHaveLength(1);
    expect(directoryStore.findUser("cli_test", "ou_bob")).toBeNull();
  });

  test("expands topic threads so replies are included in group-user candidates", async () => {
    const rootMessage = {
      message_id: "om_root",
      chat_id: "oc_settlement",
      chat_type: "group",
      msg_type: "text",
      thread_id: "omt_topic",
      create_time: "1760526000000",
      sender_name: "张三",
      sender: { sender_type: "user", sender_id: { open_id: "ou_alice" } },
      body: { content: JSON.stringify({ text: "话题根消息" }) },
    };
    const topicReply = {
      message_id: "om_reply",
      chat_id: "oc_settlement",
      chat_type: "group",
      msg_type: "text",
      thread_id: "omt_topic",
      root_id: "om_root",
      create_time: "1760526060000",
      sender_name: "李四",
      sender: { sender_type: "user", sender_id: { open_id: "ou_bob" } },
      body: { content: JSON.stringify({ text: "话题里的回复" }) },
    };
    const listChatMessages = vi.fn(async () => [rootMessage]);
    const listThreadMessages = vi.fn(async () => [rootMessage, topicReply]);
    const service = createService({ listChatMessages, listThreadMessages });

    await expect(
      service.scanGroupUsers("cli_test", "oc_settlement", {
        lookbackMinutes: 10_080,
        startTime: 1_760_525_000,
        endTime: 1_760_526_600,
      }),
    ).resolves.toMatchObject({
      scannedMessageCount: 2,
      candidates: [
        {
          openId: "ou_bob",
          latestMessageContent: "话题里的回复",
        },
        {
          openId: "ou_alice",
          latestMessageContent: "话题根消息",
        },
      ],
    });
    expect(listThreadMessages).toHaveBeenCalledWith(
      expect.objectContaining({ appId: "cli_test" }),
      "omt_topic",
      { pageSize: 0 },
    );
  });

  test("scans private users within an explicit message time range", async () => {
    const searchPrivateMessagesAsUser = vi.fn(async () => []);
    const service = createService({ searchPrivateMessagesAsUser });

    await service.scanRecentPrivateUsers("cli_test", {
      lookbackMinutes: 30,
      startTime: 1_788_729_600,
      endTime: 1_788_733_200,
    });

    expect(searchPrivateMessagesAsUser).toHaveBeenCalledWith(
      expect.objectContaining({ appId: "cli_test" }),
      {
        startTime: 1_788_729_600,
        endTime: 1_788_733_200,
      },
      "u-token",
    );
  });

  test("adds a scanned private user and keeps the first message evidence", async () => {
    const service = createService({
      resolveUserByOpenId: vi.fn(async () => null),
    });

    await expect(
      service.addRecentPrivateUser("cli_test", {
        openId: "ou_recent",
        displayName: "最近联系人",
        firstMessageContent: "最近的私聊消息",
        firstMessageAt: "2026-09-07T08:00:00.000Z",
      }),
    ).resolves.toMatchObject({
      openId: "ou_recent",
      displayName: "最近联系人",
      firstMessageContent: "最近的私聊消息",
      firstMessageAt: "2026-09-07T08:00:00.000Z",
    });
  });

  test("returns an existing complete contact without querying Lark again", async () => {
    await directoryStore.upsertResolvedUsers(
      "cli_test",
      [{ email: "yuan@example.com", openId: "ou_yuan", displayName: "袁昌旺" }],
      "2026-09-07T08:00:00.000Z",
    );
    const resolveUserByOpenId = vi.fn();
    const service = createService({ resolveUserByOpenId });

    await expect(service.resolveUserByOpenId("cli_test", "ou_yuan")).resolves.toMatchObject({
      email: "yuan@example.com",
      openId: "ou_yuan",
      displayName: "袁昌旺",
    });
    expect(resolveUserByOpenId).not.toHaveBeenCalled();
  });

  test("reports an Open ID that is not visible to the bot", async () => {
    const service = createService({
      resolveUserByOpenId: vi.fn(async () => null),
    });

    await expect(service.resolveUserByOpenId("cli_test", "ou_missing")).rejects.toThrow(
      "飞书未返回用户 ou_missing 的可见资料",
    );
  });

  test("records the first message timestamp when observing a contact", async () => {
    const service = createService({});
    const createTime = 1788656400000;

    await service.observeUser("cli_test", "ou_alice", "Alice", null, {
      content: "请帮忙确认这笔订单",
      createTime,
    });

    expect(directoryStore.findUser("cli_test", "ou_alice")).toMatchObject({
      firstMessageContent: "请帮忙确认这笔订单",
      firstMessageAt: new Date(createTime).toISOString(),
    });
  });

  test("clears every stored first message for one configured bot", async () => {
    const service = createService({});
    await service.observeUser("cli_test", "ou_alice", "Alice", null, {
      content: "第一条消息",
      createTime: 1788656400000,
    });
    await service.observeUser("cli_test", "ou_bob", "Bob", null, {
      content: "另一条消息",
      createTime: 1788656500000,
    });

    expect(await service.clearFirstMessageContents("cli_test")).toBe(2);
    expect(service.getState().users).toEqual([
      expect.objectContaining({ openId: "ou_alice", firstMessageContent: null }),
      expect.objectContaining({ openId: "ou_bob", firstMessageContent: null }),
    ]);
  });

  test("creates and deletes local contacts for a configured bot", async () => {
    const service = createService({});
    expect(
      await service.createUser("cli_test", "ou_alice", {
        displayName: "张三",
        email: "alice@example.com",
      }),
    ).toMatchObject({
      appId: "cli_test",
      openId: "ou_alice",
      displayName: "张三",
      email: "alice@example.com",
    });

    expect(await service.deleteUsers("cli_test", ["ou_alice", "ou_missing"])).toEqual(["ou_alice"]);
    expect(service.getState().users).toEqual([]);
  });

  test("does not query Lark again when the email is already known", async () => {
    await directoryStore.upsertResolvedUsers(
      "cli_test",
      [{ email: "alice@example.com", openId: "ou_alice", displayName: "张三" }],
      "2026-08-19T00:00:00.000Z",
    );
    const resolveUserByOpenId = vi.fn();
    const service = createService({
      resolveUserByOpenId,
    });

    await expect(service.refreshUserByOpenId("cli_test", "ou_alice")).resolves.toMatchObject({
      email: "alice@example.com",
    });
    expect(resolveUserByOpenId).not.toHaveBeenCalled();
  });

  test("refreshes a generic display name even when the email is already known", async () => {
    await directoryStore.upsertResolvedUsers(
      "cli_test",
      [{ email: "alice@example.com", openId: "ou_alice", displayName: "Lark user" }],
      "2026-08-19T00:00:00.000Z",
    );
    const resolveUserByOpenId = vi.fn(async () => ({
      email: "alice@example.com",
      openId: "ou_alice",
      displayName: "张三",
    }));
    const service = createService({ resolveUserByOpenId });

    await expect(service.refreshUserByOpenId("cli_test", "ou_alice")).resolves.toMatchObject({
      email: "alice@example.com",
      openId: "ou_alice",
      displayName: "张三",
    });
    expect(resolveUserByOpenId).toHaveBeenCalledTimes(1);
  });

  test("returns all matching groups so the UI can disambiguate them", async () => {
    const resolveChats = vi.fn(async () => [
      { groupId: "group_one", chatId: "oc_one", name: "结算群" },
      { groupId: "group_two", chatId: "oc_two", name: "结算群" },
    ]);
    const getValidUserAccessToken = vi.fn(async () => "u-token");
    const service = new LarkDirectoryService(
      channelStore,
      directoryStore,
      { resolveChats } as unknown as LarkChannelClientAdapter,
      { getValidUserAccessToken } as unknown as LarkUserOAuthService,
    );

    await expect(service.resolveChats("cli_test", "结算群")).resolves.toHaveLength(2);
    expect(getValidUserAccessToken).toHaveBeenCalledWith("cli_test", [
      "offline_access",
      "im:chat:read",
    ]);
    expect(resolveChats).toHaveBeenCalledWith(
      expect.objectContaining({ appId: "cli_test" }),
      "结算群",
      "u-token",
    );
    expect(service.getState().chats).toHaveLength(2);
  });

  test("requires a user OAuth token and never falls back to the bot identity for group search", async () => {
    const resolveChats = vi.fn();
    const service = new LarkDirectoryService(
      channelStore,
      directoryStore,
      { resolveChats } as unknown as LarkChannelClientAdapter,
      {
        getValidUserAccessToken: vi.fn(async () => {
          throw new Error("请先完成 OAuth 授权");
        }),
      } as unknown as LarkUserOAuthService,
    );

    await expect(service.resolveChats("cli_test", "结算群")).rejects.toThrow("请先完成 OAuth 授权");
    expect(resolveChats).not.toHaveBeenCalled();
  });

  test("passes a direct chat ID to the adapter", async () => {
    const resolveChats = vi.fn(async () => [
      { groupId: "oc_direct", chatId: "oc_direct", name: "直接查询群" },
    ]);
    const service = createService({
      resolveChats,
    });

    await expect(service.resolveChats("cli_test", " oc_direct ")).resolves.toMatchObject([
      { chatId: "oc_direct", name: "直接查询群" },
    ]);
    expect(resolveChats).toHaveBeenCalledWith(expect.any(Object), "oc_direct", "u-token");
  });

  test("refreshes a group by chat ID and replaces an observed placeholder name", async () => {
    await directoryStore.upsertChats(
      "cli_test",
      [{ groupId: "oc_direct", chatId: "oc_direct", name: "@机器人 帮我处理问题" }],
      "2026-08-19T00:00:00.000Z",
    );
    const resolveChats = vi.fn(async () => [
      { groupId: "group_settlement", chatId: "oc_direct", name: "结算研发群" },
    ]);
    const service = createService({
      resolveChats,
    });

    await expect(
      service.refreshChatById("cli_test", "oc_direct", { force: true }),
    ).resolves.toMatchObject({
      groupId: "group_settlement",
      chatId: "oc_direct",
      name: "结算研发群",
    });
    expect(directoryStore.findChat("cli_test", "oc_direct")).toMatchObject({
      groupId: "group_settlement",
      name: "结算研发群",
    });
  });
});
