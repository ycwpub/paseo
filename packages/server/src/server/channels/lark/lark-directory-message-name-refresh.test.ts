import { afterEach, describe, expect, test, vi } from "vitest";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import type { LarkUserOAuthService } from "./lark-user-oauth-service.js";
import { LarkDirectoryMessageNameRefresh } from "./lark-directory-message-name-refresh.js";

const config = { appId: "cli_test", credentialRevision: "first" } as StoredLarkChannelConfig;
function message(name: string, time: number) {
  return {
    message_id: `om_${time}`,
    chat_id: "oc_scan",
    create_time: String(time),
    sender: { id: "ou_peer", id_type: "open_id", sender_type: "user", sender_name: name },
    body: { content: JSON.stringify({ text: "历史消息" }) },
  };
}
function createRefresh(
  adapter: Partial<LarkChannelClientAdapter>,
  oauth = {
    getValidUserAccessToken: vi.fn(async () => "token"),
  },
) {
  return new LarkDirectoryMessageNameRefresh(
    adapter as LarkChannelClientAdapter,
    oauth as unknown as LarkUserOAuthService,
  );
}

describe("LarkDirectoryMessageNameRefresh", () => {
  afterEach(() => vi.useRealTimers());

  test.each(["revoked", "replaced"])(
    "discards a pending user history after its grant is %s",
    async (change) => {
      let deliver!: (messages: unknown[]) => void;
      const response = new Promise<unknown[]>((resolve) => {
        deliver = resolve;
      });
      let started!: () => void;
      const requestStarted = new Promise<void>((resolve) => {
        started = resolve;
      });
      const oauth = { getValidUserAccessToken: vi.fn(async () => "token-a") };
      const refresh = createRefresh(
        {
          listChatMessages: vi.fn(async () => []),
          listChatMessagesAsUser: async () => {
            started();
            return response;
          },
        },
        oauth,
      );
      const lookup = refresh.findName(config, "ou_peer", { chatId: "oc_scan", chatType: "p2p" });
      await requestStarted;
      if (change === "revoked")
        oauth.getValidUserAccessToken.mockRejectedValue(new Error("授权已撤销"));
      else oauth.getValidUserAccessToken.mockResolvedValue("token-b");
      deliver([message("旧授权姓名", 3000)]);
      await expect(lookup).rejects.toThrow(change === "revoked" ? "授权已撤销" : "授权已变更");
    },
  );

  test("chooses the newest valid sender name regardless of result ordering", async () => {
    const refresh = createRefresh({
      listChatMessages: vi.fn(async () => [
        message("最新姓名", 3000),
        message("Lark user", 4000),
        message("旧姓名", 2000),
      ]),
    });
    expect(await refresh.findName(config, "ou_peer", { chatId: "oc_scan" })).toBe("最新姓名");
  });

  test("thread failure remains observable when chat history is empty", async () => {
    const refresh = createRefresh({
      listThreadMessages: vi.fn(async () => {
        throw new Error("话题无权限");
      }),
      listChatMessages: vi.fn(async () => []),
    });
    await expect(
      refresh.findName(config, "ou_peer", {
        chatId: "oc_scan",
        chatType: "group",
        threadId: "omt_scan",
      }),
    ).rejects.toThrow("话题无权限");
  });

  test("chat history can supply a name when a thread has no visible name", async () => {
    const refresh = createRefresh({
      listThreadMessages: vi.fn(async () => []),
      listChatMessages: vi.fn(async () => [message("会话姓名", 3000)]),
    });
    expect(
      await refresh.findName(config, "ou_peer", {
        chatId: "oc_scan",
        chatType: "group",
        threadId: "omt_scan",
      }),
    ).toBe("会话姓名");
  });

  test("never reuses cached user history after authorization is revoked or changes identity", async () => {
    const oauth = { getValidUserAccessToken: vi.fn(async () => "token-a") };
    const listChatMessagesAsUser = vi.fn(async () => [message("授权姓名", 3000)]);
    const refresh = createRefresh(
      {
        listChatMessages: vi.fn(async () => []),
        listChatMessagesAsUser,
      },
      oauth,
    );
    const context = { chatId: "oc_scan", chatType: "p2p" };
    expect(await refresh.findName(config, "ou_peer", context)).toBe("授权姓名");
    oauth.getValidUserAccessToken.mockRejectedValueOnce(new Error("用户授权已撤销"));
    await expect(refresh.findName(config, "ou_peer", context)).rejects.toThrow("用户授权已撤销");
    expect(listChatMessagesAsUser).toHaveBeenCalledTimes(1);
    oauth.getValidUserAccessToken.mockResolvedValue("token-b");
    listChatMessagesAsUser.mockResolvedValue([message("另一个授权姓名", 3000)]);
    expect(await refresh.findName(config, "ou_peer", context)).toBe("另一个授权姓名");
    expect(listChatMessagesAsUser).toHaveBeenCalledTimes(2);
  });

  test("isolates app credentials and chat IDs when caching history", async () => {
    const listChatMessages = vi.fn(async () => []);
    const refresh = createRefresh({ listChatMessages });
    await refresh.findName(config, "ou_peer", { chatId: "oc_scan" });
    await refresh.findName({ ...config, appId: "cli_other" }, "ou_peer", { chatId: "oc_scan" });
    await refresh.findName({ ...config, credentialRevision: "second" }, "ou_peer", {
      chatId: "oc_scan",
    });
    await refresh.findName(config, "ou_peer", { chatId: "oc_other" });
    expect(listChatMessages).toHaveBeenCalledTimes(4);
  });

  test("expires failed reads so a later message can retry successfully", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const listChatMessages = vi
      .fn<NonNullable<LarkChannelClientAdapter["listChatMessages"]>>()
      .mockRejectedValueOnce(new Error("暂时读取失败"))
      .mockResolvedValue([message("恢复姓名", 3000)]);
    const refresh = createRefresh({ listChatMessages });
    await expect(refresh.findName(config, "ou_peer", { chatId: "oc_scan" })).rejects.toThrow(
      "暂时读取失败",
    );
    vi.setSystemTime(11 * 60 * 1000);
    expect(await refresh.findName(config, "ou_peer", { chatId: "oc_scan" })).toBe("恢复姓名");
    expect(listChatMessages).toHaveBeenCalledTimes(2);
  });

  test("bounds cached conversations without affecting newer results", async () => {
    const listChatMessages = vi.fn(async () => []);
    const refresh = createRefresh({ listChatMessages });
    for (let i = 0; i <= 128; i++) {
      await refresh.findName(config, "ou_peer", { chatId: `oc_${i}` });
    }
    await refresh.findName(config, "ou_peer", { chatId: "oc_128" });
    expect(listChatMessages).toHaveBeenCalledTimes(129);
    await refresh.findName(config, "ou_peer", { chatId: "oc_0" });
    expect(listChatMessages).toHaveBeenCalledTimes(130);
  });

  test("caps concurrent reads while sharing already pending conversations", async () => {
    let deliver!: (messages: unknown[]) => void;
    const response = new Promise<unknown[]>((resolve) => {
      deliver = resolve;
    });
    const listChatMessages = vi.fn(async () => response);
    const refresh = createRefresh({ listChatMessages });
    const requests = Array.from({ length: 128 }, (_, i) =>
      refresh.findName(config, "ou_peer", { chatId: `oc_${i}` }),
    );
    const shared = refresh.findName(config, "ou_other", { chatId: "oc_0" });
    try {
      await expect(refresh.findName(config, "ou_peer", { chatId: "oc_overflow" })).rejects.toThrow(
        "补查繁忙",
      );
    } finally {
      deliver([]);
      await Promise.all([...requests, shared]);
    }
    expect(listChatMessages).toHaveBeenCalledTimes(128);
  });
});
