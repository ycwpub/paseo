import { mkdtemp, rm, writeFile, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { LarkSubstituteMode, LarkSubstituteTaskScanRange } from "@getpaseo/protocol/messages";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import type { LarkChannelStore } from "./lark-channel-store.js";
import {
  LarkSubstitutePrivatePoller,
  LarkPrivateSubstituteStageError,
  type LarkPrivateSubstituteReplyPreparation,
  type LarkPrivateSubstituteReplyPreparationInput,
} from "./lark-substitute-private-poller.js";
import { normalizeLarkApiMessage } from "./lark-message-format.js";
import { LarkSubstitutePrivateRelayStore } from "./lark-substitute-private-relay-store.js";
import type { LarkUserOAuthService } from "./lark-user-oauth-service.js";
import { LarkSdkTransport } from "./lark-sdk-transport.js";

function mode(overrides: Partial<LarkSubstituteMode> = {}): LarkSubstituteMode {
  return {
    id: "mode-1",
    name: "工作替身",
    enabled: true,
    botId: "bot-1",
    privateScan: {
      enabled: true,
      intervalMinutes: 30,
      lookbackMinutes: 60,
      excludeRecentMinutes: 20,
    },
    disclosure: { enabled: true, prompt: "【机器人代答】" },
    customPrompt: "仅回答工作相关问题",
    delaySeconds: 60,
    activeTimeRanges: [],
    allowlist: [
      {
        id: "allow-peer",
        type: "user",
        openId: "ou_peer",
        name: "咨询用户",
        email: null,
      },
    ],
    denylist: [],
    target: {
      kind: "workspace",
      provider: "aiden_codex",
      model: "gpt-5.5",
      cwd: "/repo",
      workspaceId: null,
    },
    createdAt: "2026-09-06T00:00:00.000Z",
    updatedAt: "2026-09-06T00:00:00.000Z",
    ...overrides,
  };
}

function privateMessage(id: string, senderOpenId: string, createTime: number) {
  return {
    message_id: id,
    chat_id: "oc_private",
    create_time: String(createTime),
    sender: {
      id: senderOpenId,
      id_type: "open_id",
      sender_type: "user",
      sender_name: senderOpenId === "ou_owner" ? "授权用户" : "咨询用户",
    },
    body: { content: JSON.stringify({ text: `消息 ${id}` }) },
  };
}

function answerPreparation() {
  return {
    kind: "answer" as const,
    taskId: "task-1",
    agentId: "agent-1",
    text: "【机器人代答】最终答案",
    trigger: {
      source: "private_message" as const,
      configuredTarget: { openId: "ou_owner", name: "授权用户" },
      observedMention: {
        key: null,
        name: "授权用户",
        openId: "ou_owner",
        userId: null,
        appId: null,
        idType: "open_id",
      },
    },
  };
}

async function scanAndDrain(
  poller: LarkSubstitutePrivatePoller,
  substituteMode: LarkSubstituteMode,
  scanRange?: LarkSubstituteTaskScanRange,
): Promise<void> {
  await poller.runMode(substituteMode, scanRange);
  await poller.stop();
}

describe("LarkSubstitutePrivatePoller", () => {
  let paseoHome: string;
  const now = Date.parse("2026-09-06T12:00:00.000Z");

  beforeEach(async () => {
    paseoHome = await mkdtemp(path.join(tmpdir(), "paseo-lark-private-poller-"));
  });

  afterEach(async () => {
    await rm(paseoHome, { recursive: true, force: true });
  });

  async function relayHarness(peerName = "咨询用户") {
    const source = privateMessage("om_cache", "ou_peer", now - 30 * 60_000);
    source.sender.sender_name = peerName;
    const adapter = {
      searchPrivateMessagesAsUser: vi.fn<
        NonNullable<LarkChannelClientAdapter["searchPrivateMessagesAsUser"]>
      >(async () => [source]),
      createSubstituteRelayChat: vi.fn<
        NonNullable<LarkChannelClientAdapter["createSubstituteRelayChat"]>
      >(async () => "oc_canonical"),
      sendTextWithResult: vi.fn<NonNullable<LarkChannelClientAdapter["sendTextWithResult"]>>(
        async () => ({ threadId: null, messageId: "om_forward" }),
      ),
    };
    const options = {
      paseoHome,
      channelStore: {
        getBot: vi.fn(() => ({
          id: "bot-1",
          name: "Paseo",
          config: { enabled: true, appId: "cli_test", appSecret: "secret" },
        })),
      } as unknown as Pick<LarkChannelStore, "getBot">,
      adapter,
      userOAuthService: {
        getStatus: vi.fn(() => ({
          authorized: true,
          openId: "ou_owner",
          displayName: "授权用户",
          email: null,
        })),
        getValidUserAccessToken: vi.fn(async () => "user-token"),
      } as unknown as Pick<LarkUserOAuthService, "getStatus" | "getValidUserAccessToken">,
      logger: pino({ level: "silent" }),
      prepareReply: vi.fn<
        (
          input: LarkPrivateSubstituteReplyPreparationInput,
        ) => Promise<LarkPrivateSubstituteReplyPreparation>
      >(async () => answerPreparation()),
      deliverReply: vi.fn(async () => undefined),
      now: () => new Date(now),
    };
    return { adapter, options, poller: await LarkSubstitutePrivatePoller.open(options) };
  }

  async function cacheRelay(name?: string) {
    await (
      await LarkSubstitutePrivateRelayStore.open(paseoHome)
    ).upsert({
      modeId: "mode-1",
      botId: "bot-1",
      authorizedUserOpenId: "ou_owner",
      peerOpenId: "ou_peer",
      chatId: "oc_cached",
      ...(name ? { name } : {}),
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
    });
  }

  test("finishes scanning and handles other chats while one Agent waits for permission", async () => {
    const h = await relayHarness();
    let release!: () => void;
    const permission = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.options.prepareReply.mockImplementation(async (input) => {
      if (input.event.chatId === "oc_private") await permission;
      return answerPreparation();
    });
    const other = {
      ...privateMessage("om_other", "ou_peer", now - 30 * 60_000),
      chat_id: "oc_other",
    };
    h.adapter.searchPrivateMessagesAsUser.mockResolvedValue([
      privateMessage("om_cache", "ou_peer", now - 30 * 60_000),
      other,
    ]);
    let scanFinished = false;
    const scan = h.poller.runMode(mode()).then(() => {
      scanFinished = true;
      return undefined;
    });
    try {
      await vi.waitFor(
        () => {
          expect(scanFinished).toBe(true);
          expect(h.options.deliverReply).toHaveBeenCalledWith(
            expect.objectContaining({
              source: expect.objectContaining({ messageId: "om_other" }),
            }),
          );
        },
        { timeout: 300, interval: 5 },
      );
      expect(h.options.deliverReply).toHaveBeenCalledTimes(1);
    } finally {
      release();
      await scan;
      await h.poller.stop();
    }
  });

  test("carries the prepared task ID through a relay failure", async () => {
    const h = await relayHarness();
    h.adapter.createSubstituteRelayChat.mockRejectedValue(new Error("HTTP 503"));
    const onScanFailure = vi.fn();
    const poller = await LarkSubstitutePrivatePoller.open({ ...h.options, onScanFailure });
    await scanAndDrain(poller, mode());
    expect(onScanFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "task-1",
        stage: "reply",
        error: "HTTP 503",
      }),
    );
  });

  test("rescans other chats without repeating a busy chat or queuing a stale question", async () => {
    const h = await relayHarness();
    let release!: () => void;
    const permission = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.options.prepareReply.mockImplementation(async (input) => {
      if (input.event.messageId === "om_cache") await permission;
      return answerPreparation();
    });
    try {
      await h.poller.runMode(mode());
      await vi.waitFor(() => expect(h.options.prepareReply).toHaveBeenCalledTimes(1));
      await h.poller.runMode(mode());
      expect(h.options.prepareReply).toHaveBeenCalledTimes(1);

      const newer = privateMessage("om_newer", "ou_peer", now - 25 * 60_000);
      const other = {
        ...privateMessage("om_other", "ou_peer", now - 30 * 60_000),
        chat_id: "oc_other",
      };
      h.adapter.searchPrivateMessagesAsUser.mockResolvedValue([newer, other]);
      await h.poller.runMode(mode());
      await vi.waitFor(() => expect(h.options.deliverReply).toHaveBeenCalledTimes(1));
      expect(h.options.prepareReply.mock.calls.map(([input]) => input.event.messageId)).toEqual([
        "om_cache",
        "om_other",
      ]);

      const ownerReply = privateMessage("om_owner", "ou_owner", now - 5 * 60_000);
      h.adapter.searchPrivateMessagesAsUser.mockResolvedValue([newer, ownerReply]);
      release();
      await h.poller.stop();
      await scanAndDrain(h.poller, mode());
      expect(h.options.prepareReply).toHaveBeenCalledTimes(2);
      expect(h.options.deliverReply).toHaveBeenCalledTimes(2);
      expect(h.adapter.searchPrivateMessagesAsUser).toHaveBeenCalledTimes(4);
    } finally {
      release();
      await h.poller.stop();
    }
  });

  test("processes the latest question on a fresh scan after the chat becomes idle", async () => {
    const h = await relayHarness();
    let release!: () => void;
    const permission = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.options.prepareReply.mockImplementationOnce(async () => {
      await permission;
      return answerPreparation();
    });
    try {
      await h.poller.runMode(mode());
      await vi.waitFor(() => expect(h.options.prepareReply).toHaveBeenCalledTimes(1));
      const newer = privateMessage("om_newer", "ou_peer", now - 25 * 60_000);
      h.adapter.searchPrivateMessagesAsUser.mockResolvedValue([newer]);
      await h.poller.runMode(mode());
      expect(h.options.prepareReply).toHaveBeenCalledTimes(1);
      release();
      await h.poller.stop();
      await scanAndDrain(h.poller, mode());
      expect(h.options.prepareReply.mock.calls.map(([input]) => input.event.messageId)).toEqual([
        "om_cache",
        "om_newer",
      ]);
      expect(h.options.deliverReply).toHaveBeenCalledTimes(2);
    } finally {
      release();
      await h.poller.stop();
    }
  });

  test("runs a scheduled eligibility scan while another chat is waiting for permission", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const h = await relayHarness();
    let release!: () => void;
    const permission = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.options.prepareReply.mockImplementation(async (input) => {
      if (input.event.messageId === "om_cache") await permission;
      return { kind: "skip" };
    });
    h.adapter.searchPrivateMessagesAsUser.mockResolvedValue([
      privateMessage("om_cache", "ou_peer", now - 30 * 60_000),
      {
        ...privateMessage("om_recent", "ou_peer", now - 19 * 60_000),
        chat_id: "oc_recent",
      },
    ]);
    const poller = await LarkSubstitutePrivatePoller.open({
      ...h.options,
      now: () => new Date(Date.now()),
    });
    try {
      await poller.runMode(mode());
      await vi.advanceTimersByTimeAsync(60_000);
      expect(h.adapter.searchPrivateMessagesAsUser).toHaveBeenCalledTimes(2);
      expect(h.options.prepareReply.mock.calls.map(([input]) => input.event.messageId)).toEqual([
        "om_cache",
        "om_recent",
      ]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      release();
      await poller.stop();
      vi.useRealTimers();
    }
  });

  test("shutdown waits for dispatched replies even though the scan has returned", async () => {
    const h = await relayHarness();
    let release!: () => void;
    const permission = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.options.prepareReply.mockImplementationOnce(async () => {
      await permission;
      return answerPreparation();
    });
    await h.poller.runMode(mode());
    let stopped = false;
    const stopping = h.poller.stop().then(() => {
      stopped = true;
      return undefined;
    });
    try {
      await vi.waitFor(() => expect(h.options.prepareReply).toHaveBeenCalledTimes(1));
      expect(stopped).toBe(false);
      expect(h.options.deliverReply).not.toHaveBeenCalled();
    } finally {
      release();
      await stopping;
    }
    expect(stopped).toBe(true);
    expect(h.options.deliverReply).toHaveBeenCalledTimes(1);
    const persisted = await LarkSubstitutePrivateRelayStore.open(paseoHome);
    expect(
      persisted.hasProcessed(
        JSON.stringify({
          botId: "bot-1",
          botAppId: "cli_test",
          authorizedUserOpenId: "ou_owner",
          peerOpenId: "ou_peer",
          sourceChatId: "oc_private",
          sourceMessageId: "om_cache",
        }),
      ),
    ).toBe(true);
  });

  test("checks user authorization before starting an Agent on manual retry", async () => {
    const h = await relayHarness();
    vi.mocked(h.options.userOAuthService.getValidUserAccessToken).mockRejectedValue(
      new Error("missing im:chat:create_by_user"),
    );
    await expect(
      h.poller.retryTask(mode(), {
        id: "retry-1",
        modeId: "mode-1",
        modeName: "工作替身",
        botId: "bot-1",
        source: "private_scan",
        chatId: "oc_private",
        chatName: "咨询用户",
        messageId: "om_cache",
        senderOpenId: "ou_peer",
        senderName: "咨询用户",
        content: "问题",
        status: "running",
        scheduledAt: null,
        startedAt: null,
        completedAt: null,
        agentId: null,
        error: null,
        failureStage: null,
        createdAt: new Date(now).toISOString(),
        updatedAt: new Date(now).toISOString(),
      }),
    ).rejects.toThrow(/im:chat:create_by_user/u);
    expect(h.options.prepareReply).not.toHaveBeenCalled();
    expect(h.adapter.createSubstituteRelayChat).not.toHaveBeenCalled();
  });

  test("rejects manual retry in a busy chat and allows that same task after it becomes idle", async () => {
    const h = await relayHarness();
    let release!: () => void;
    const permission = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.options.prepareReply.mockImplementationOnce(async () => {
      await permission;
      return answerPreparation();
    });
    const retryTask = {
      id: "retry-1",
      modeId: "mode-1",
      modeName: "工作替身",
      botId: "bot-1",
      source: "private_scan" as const,
      chatId: "oc_private",
      chatName: "咨询用户",
      messageId: "om_retry",
      senderOpenId: "ou_peer",
      senderName: "咨询用户",
      content: "问题",
      status: "failed" as const,
      scheduledAt: null,
      startedAt: null,
      completedAt: null,
      agentId: null,
      error: "previous failure",
      failureStage: "processing" as const,
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
    };
    try {
      await h.poller.runMode(mode());
      await vi.waitFor(() => expect(h.options.prepareReply).toHaveBeenCalledTimes(1));
      await expect(h.poller.retryTask(mode(), retryTask)).rejects.toThrow("同一私聊");
      await expect(
        h.poller.retryTask(mode(), { ...retryTask, messageId: "om_cache" }),
      ).rejects.toThrow("同一私聊");
      expect(h.options.prepareReply).toHaveBeenCalledTimes(1);
      release();
      await h.poller.stop();
      await h.poller.retryTask(mode(), retryTask);
      expect(h.options.prepareReply).toHaveBeenLastCalledWith(
        expect.objectContaining({
          taskId: "retry-1",
          event: expect.objectContaining({ messageId: "om_retry" }),
        }),
      );
      expect(h.options.deliverReply).toHaveBeenCalledTimes(2);
    } finally {
      release();
      await h.poller.stop();
    }
  });

  test("reports a stalled task failure to its exact task ID after another chat succeeds", async () => {
    const h = await relayHarness();
    let reject!: (error: Error) => void;
    const permission = new Promise<LarkPrivateSubstituteReplyPreparation>((_resolve, fail) => {
      reject = fail;
    });
    h.options.prepareReply.mockImplementation(async (input) => {
      if (input.event.messageId === "om_cache") return await permission;
      return answerPreparation();
    });
    h.adapter.searchPrivateMessagesAsUser.mockResolvedValue([
      privateMessage("om_cache", "ou_peer", now - 30 * 60_000),
      {
        ...privateMessage("om_other", "ou_peer", now - 30 * 60_000),
        chat_id: "oc_other",
      },
    ]);
    const onScanFailure = vi.fn();
    const poller = await LarkSubstitutePrivatePoller.open({ ...h.options, onScanFailure });
    try {
      await poller.runMode(mode());
      await vi.waitFor(() => expect(h.options.deliverReply).toHaveBeenCalledTimes(1));
    } finally {
      reject(
        new LarkPrivateSubstituteStageError(
          "processing",
          new Error("permission denied"),
          "task-stalled",
        ),
      );
      await poller.stop();
    }
    expect(onScanFailure).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        taskId: "task-stalled",
        stage: "processing",
        event: expect.objectContaining({ messageId: "om_cache" }),
        error: "permission denied",
      }),
    );
  });

  async function imageHarness() {
    const h = await relayHarness();
    const imagePath = path.join(paseoHome, "private-image.png");
    const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    await writeFile(imagePath, bytes);
    const raw = {
      ...privateMessage("om_cache", "ou_peer", now - 30 * 60_000),
      msg_type: "image",
      body: { content: JSON.stringify({ image_key: "img_source" }) },
    };
    const source = { ...normalizeLarkApiMessage(raw, "oc_private")!, chatType: "p2p" };
    h.options.prepareReply.mockResolvedValue({
      ...answerPreparation(),
      source,
      attachments: [{ type: "image", path: imagePath, mimeType: "image/png" }],
    });
    const adapter = {
      ...h.adapter,
      uploadImage: vi.fn<(config: unknown, input: { image: Buffer }) => Promise<string>>(
        async () => "img_receiving_bot",
      ),
      sendMessage: vi.fn<NonNullable<LarkChannelClientAdapter["sendMessage"]>>(async () => ({
        threadId: null,
        messageId: "om_post",
      })),
    };
    const onScanFailure = vi.fn();
    const options = { ...h.options, adapter, onScanFailure };
    return {
      ...h,
      options,
      adapter,
      onScanFailure,
      source,
      bytes,
      imagePath,
      poller: await LarkSubstitutePrivatePoller.open(options),
    };
  }

  test("uploads cached image bytes with the receiving bot and forwards the hydrated source as one post", async () => {
    const h = await imageHarness();
    await scanAndDrain(h.poller, mode());
    expect(h.adapter.uploadImage).toHaveBeenCalledWith(
      expect.objectContaining({ appId: "cli_test" }),
      { image: h.bytes },
    );
    expect(h.adapter.sendTextWithResult).not.toHaveBeenCalled();
    expect(h.adapter.sendMessage).toHaveBeenCalledTimes(1);
    const input = h.adapter.sendMessage.mock.calls[0]![1];
    expect(input).toMatchObject({
      chatId: "oc_canonical",
      msgType: "post",
      uuid: expect.any(String),
    });
    expect(JSON.parse(input.content).zh_cn.content).toEqual([
      [
        { tag: "text", text: "【替身私聊转发】" },
        { tag: "at", user_id: "ou_peer" },
      ],
      [{ tag: "text", text: h.source.text }],
      [{ tag: "img", image_key: "img_receiving_bot" }],
      [{ tag: "text", text: "来源消息：om_cache" }],
    ]);
    expect(h.options.deliverReply).toHaveBeenCalledWith(
      expect.objectContaining({
        relayChatId: "oc_canonical",
        forwardedMessageId: "om_post",
        source: h.source,
      }),
    );
  });

  test("reuses the persisted forwarded topic after answer delivery fails and the poller restarts", async () => {
    const h = await imageHarness();
    h.options.deliverReply.mockRejectedValueOnce(new Error("answer timeout"));
    await scanAndDrain(h.poller, mode());
    await scanAndDrain(await LarkSubstitutePrivatePoller.open(h.options), mode());
    expect(h.adapter.sendMessage).toHaveBeenCalledTimes(1);
    expect(h.adapter.uploadImage).toHaveBeenCalledTimes(1);
    expect(h.options.deliverReply).toHaveBeenCalledTimes(2);
    expect(h.onScanFailure).toHaveBeenCalledWith(expect.objectContaining({ stage: "reply" }));
  });

  test("retries an uncertain post send with the persisted uuid and identical payload without recreating the chat", async () => {
    const h = await imageHarness();
    h.adapter.sendMessage.mockRejectedValueOnce(new Error("socket timed out"));
    await scanAndDrain(h.poller, mode());
    await scanAndDrain(await LarkSubstitutePrivatePoller.open(h.options), mode());
    expect(h.adapter.createSubstituteRelayChat).toHaveBeenCalledTimes(1);
    expect(h.adapter.uploadImage).toHaveBeenCalledTimes(1);
    expect(h.adapter.sendMessage).toHaveBeenCalledTimes(2);
    expect(h.adapter.sendMessage.mock.calls[0]).toEqual(h.adapter.sendMessage.mock.calls[1]);
    expect(h.options.deliverReply).toHaveBeenCalledTimes(1);
  });

  test.each(["permission denied (code: 99991679)", "HTTP 503", "network timeout"])(
    "does not replace a cached relay on generic send failure: %s",
    async (message) => {
      await cacheRelay("替身-咨询用户-授权用户");
      const h = await relayHarness();
      h.adapter.sendTextWithResult.mockRejectedValueOnce(new Error(message));
      await scanAndDrain(h.poller, mode());
      expect(h.adapter.createSubstituteRelayChat).not.toHaveBeenCalled();
      expect(h.adapter.sendTextWithResult).toHaveBeenCalledTimes(1);
      expect(h.options.deliverReply).not.toHaveBeenCalled();
      expect(
        (await LarkSubstitutePrivateRelayStore.open(paseoHome)).get("mode-1", "ou_peer"),
      ).toMatchObject({ chatId: "oc_cached" });
    },
  );

  test.each(["invalid chat_id", "identity outside chat"] as const)(
    "handles cached chat errors from the official transport without authority fallback: %s",
    async (message) => {
      await cacheRelay("替身-咨询用户-授权用户");
      const h = await imageHarness();
      const transport = new LarkSdkTransport({
        request: async () => ({ code: 230002, msg: message }),
      } as unknown as ConstructorParameters<typeof LarkSdkTransport>[0]);
      h.adapter.sendMessage.mockImplementationOnce(async (_config, input) => transport.send(input));
      await scanAndDrain(h.poller, mode());
      if (message === "identity outside chat") {
        expect(h.adapter.createSubstituteRelayChat).not.toHaveBeenCalled();
        expect(h.adapter.sendMessage).toHaveBeenCalledTimes(1);
        expect(h.options.deliverReply).not.toHaveBeenCalled();
        return;
      }
      expect(h.adapter.createSubstituteRelayChat).toHaveBeenCalledTimes(1);
      expect(h.adapter.sendMessage.mock.calls.map((call) => call[1].chatId)).toEqual([
        "oc_cached",
        "oc_canonical",
      ]);
      expect(h.options.deliverReply).toHaveBeenCalledTimes(1);
    },
  );

  test.each(["upload", "send", "cache", "metadata", "empty-key"])(
    "fails explicitly instead of sending an image placeholder when %s is unavailable",
    async (missing) => {
      const h = await imageHarness();
      if (missing === "cache") await rm(h.imagePath);
      if (missing === "metadata")
        h.options.prepareReply.mockResolvedValue({ ...answerPreparation(), source: h.source });
      if (missing === "empty-key") h.adapter.uploadImage.mockResolvedValueOnce("");
      const adapter = {
        ...h.adapter,
        ...(missing === "upload" ? { uploadImage: undefined } : {}),
        ...(missing === "send" ? { sendMessage: undefined } : {}),
      };
      await scanAndDrain(await LarkSubstitutePrivatePoller.open({ ...h.options, adapter }), mode());
      expect(h.onScanFailure).toHaveBeenCalledWith(
        expect.objectContaining({
          stage: "reply",
          error: expect.any(String),
        }),
      );
      expect(h.adapter.sendTextWithResult).not.toHaveBeenCalled();
      expect(h.adapter.sendMessage).not.toHaveBeenCalled();
      expect(h.options.deliverReply).not.toHaveBeenCalled();
    },
  );

  test("does not reuse forwarding state or processed IDs across receiving applications or authorized users", async () => {
    const h = await imageHarness();
    await scanAndDrain(h.poller, mode());
    h.options.channelStore.getBot = vi.fn(() => ({
      id: "bot-1",
      name: "Paseo",
      config: { enabled: true, appId: "cli_other", appSecret: "secret" },
    })) as typeof h.options.channelStore.getBot;
    await scanAndDrain(await LarkSubstitutePrivatePoller.open(h.options), mode());
    h.options.userOAuthService.getStatus = vi.fn(() => ({
      authorized: true,
      openId: "ou_other",
      displayName: "授权用户",
      email: null,
    })) as typeof h.options.userOAuthService.getStatus;
    await scanAndDrain(await LarkSubstitutePrivatePoller.open(h.options), mode());
    expect(h.adapter.sendMessage).toHaveBeenCalledTimes(3);
    expect(h.adapter.createSubstituteRelayChat).toHaveBeenCalledTimes(3);
  });

  test("restores image resources from rawMessage when retrying a private task", async () => {
    const h = await imageHarness();
    h.options.prepareReply.mockResolvedValue({ kind: "skip" });
    await h.poller.retryTask(mode(), {
      id: "retry-1",
      modeId: "mode-1",
      modeName: "工作替身",
      botId: "bot-1",
      source: "private_scan",
      chatId: "oc_private",
      chatName: null,
      messageId: "om_cache",
      senderOpenId: "ou_peer",
      senderName: "咨询用户",
      content: "[图片 1]",
      rawMessage: h.source.rawMessage,
      status: "failed",
      failureStage: "reply",
      createdAt: new Date(now - 30 * 60_000).toISOString(),
      updatedAt: new Date(now).toISOString(),
      scheduledAt: null,
      startedAt: null,
      completedAt: null,
      agentId: null,
      error: "timeout",
    });
    expect(h.options.prepareReply).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "retry-1",
        event: expect.objectContaining({
          messageType: "image",
          resources: h.source.resources,
          rawMessage: h.source.rawMessage,
        }),
      }),
    );
  });

  test("passes the scanned authorized identity to preparation", async () => {
    const h = await relayHarness();
    await scanAndDrain(h.poller, mode());
    expect(h.options.prepareReply).toHaveBeenCalledWith(
      expect.objectContaining({
        authorizedUserOpenId: "ou_owner",
      }),
    );
  });

  test("serializes forwarding of the same source observed by two modes", async () => {
    const h = await imageHarness();
    await Promise.all([h.poller.runMode(mode()), h.poller.runMode(mode({ id: "mode-2" }))]);
    await h.poller.stop();
    expect(h.adapter.sendMessage).toHaveBeenCalledTimes(1);
    expect(h.adapter.uploadImage).toHaveBeenCalledTimes(1);
    expect(h.adapter.createSubstituteRelayChat).toHaveBeenCalledTimes(1);
    expect(h.options.deliverReply).toHaveBeenCalledTimes(2);
  });

  test("keeps a text-only sendMessage retry idempotent", async () => {
    const h = await imageHarness();
    h.options.prepareReply.mockResolvedValue(answerPreparation());
    h.adapter.sendMessage.mockRejectedValueOnce(new Error("network timeout"));
    await scanAndDrain(h.poller, mode());
    await scanAndDrain(await LarkSubstitutePrivatePoller.open(h.options), mode());
    expect(h.adapter.uploadImage).not.toHaveBeenCalled();
    expect(h.adapter.sendMessage.mock.calls[0]![1].msgType).toBe("text");
    expect(h.adapter.sendMessage.mock.calls[0]).toEqual(h.adapter.sendMessage.mock.calls[1]);
  });

  test("does not forward when image upload rejects", async () => {
    const h = await imageHarness();
    h.adapter.uploadImage.mockRejectedValueOnce(new Error("image permission denied"));
    await scanAndDrain(h.poller, mode());
    expect(h.onScanFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: "reply",
        error: "image permission denied",
      }),
    );
    expect(h.adapter.sendMessage).not.toHaveBeenCalled();
    expect(h.options.deliverReply).not.toHaveBeenCalled();
  });

  test("refuses an incomplete set of source images", async () => {
    const h = await imageHarness();
    h.options.prepareReply.mockResolvedValue({
      ...answerPreparation(),
      source: {
        ...h.source,
        resources: [...h.source.resources!, { type: "image", key: "img_second", name: "" }],
      },
      attachments: [{ type: "image", path: h.imagePath }],
    });
    await scanAndDrain(h.poller, mode());
    expect(h.onScanFailure).toHaveBeenCalledWith(expect.objectContaining({ stage: "reply" }));
    expect(h.adapter.sendMessage).not.toHaveBeenCalled();
  });

  test("refuses a hydrated source with a changed source identity", async () => {
    const h = await imageHarness();
    h.options.prepareReply.mockResolvedValue({
      ...answerPreparation(),
      source: { ...h.source, messageId: "om_wrong" },
      attachments: [{ type: "image", path: h.imagePath }],
    });
    await scanAndDrain(h.poller, mode());
    expect(h.onScanFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: "reply",
        error: expect.stringContaining("identity"),
      }),
    );
    expect(h.adapter.sendMessage).not.toHaveBeenCalled();
  });

  test("recognizes Lark's explicit invalid-chat wording", async () => {
    await cacheRelay("替身-咨询用户-授权用户");
    const h = await imageHarness();
    h.adapter.sendMessage.mockRejectedValueOnce(
      new Error("The chat_id is invalid. (code: 230002)"),
    );
    await scanAndDrain(h.poller, mode());
    expect(h.adapter.createSubstituteRelayChat).toHaveBeenCalledTimes(1);
    expect(h.adapter.sendMessage).toHaveBeenCalledTimes(2);
  });

  test.each([
    "oauth-user",
    "oauth-revoked",
    "bot-disabled",
    "bot-app",
    "bot-secret",
    "bot-revision",
  ])("fails closed when %s changes during asynchronous preparation", async (change) => {
    const h = await imageHarness();
    const bot = h.options.channelStore.getBot("bot-1")!;
    h.options.channelStore.getBot = vi.fn(() => bot);
    h.options.prepareReply.mockImplementationOnce(async () => {
      if (change.startsWith("oauth")) {
        const status = h.options.userOAuthService.getStatus("cli_test");
        vi.mocked(h.options.userOAuthService.getStatus).mockReturnValue({
          ...status,
          authorized: change !== "oauth-revoked",
          openId: change === "oauth-user" ? "ou_wrong" : "ou_owner",
        });
      }
      if (change === "bot-disabled") bot.config.enabled = false;
      if (change === "bot-app") bot.config.appId = "cli_wrong";
      if (change === "bot-secret") bot.config.appSecret = "rotated-secret";
      if (change === "bot-revision") bot.config.credentialRevision = "new-revision";
      return {
        ...answerPreparation(),
        source: h.source,
        attachments: [{ type: "image", path: h.imagePath }],
      };
    });
    await scanAndDrain(h.poller, mode());
    expect(h.onScanFailure).toHaveBeenCalledWith(expect.objectContaining({ stage: "reply" }));
    expect(h.adapter.createSubstituteRelayChat).not.toHaveBeenCalled();
    expect(h.adapter.uploadImage).not.toHaveBeenCalled();
    expect(h.adapter.sendMessage).not.toHaveBeenCalled();
    expect(h.options.deliverReply).not.toHaveBeenCalled();
  });

  test("checks current OAuth identity before delivering a cached forwarded topic", async () => {
    const h = await imageHarness();
    h.options.deliverReply.mockRejectedValueOnce(new Error("answer timeout"));
    await scanAndDrain(h.poller, mode());
    h.options.prepareReply.mockImplementationOnce(async () => {
      const status = h.options.userOAuthService.getStatus("cli_test");
      vi.mocked(h.options.userOAuthService.getStatus).mockReturnValue({
        ...status,
        openId: "ou_wrong",
      });
      return { ...answerPreparation(), source: h.source };
    });
    await scanAndDrain(await LarkSubstitutePrivatePoller.open(h.options), mode());
    expect(h.options.deliverReply).toHaveBeenCalledTimes(1);
    expect(h.adapter.sendMessage).toHaveBeenCalledTimes(1);
  });

  test("checks bot credentials again after upload and before send", async () => {
    const h = await imageHarness();
    const bot = h.options.channelStore.getBot("bot-1")!;
    h.options.channelStore.getBot = vi.fn(() => bot);
    h.adapter.uploadImage.mockImplementationOnce(async () => {
      bot.config.appSecret = "changed-during-upload";
      return "img_uploaded";
    });
    await scanAndDrain(h.poller, mode());
    expect(h.onScanFailure).toHaveBeenCalledWith(expect.objectContaining({ stage: "reply" }));
    expect(h.adapter.sendMessage).not.toHaveBeenCalled();
    expect(h.options.deliverReply).not.toHaveBeenCalled();
  });

  test("checks OAuth identity after acquiring the relay creation token and before upload", async () => {
    const h = await imageHarness();
    const status = h.options.userOAuthService.getStatus("cli_test");
    vi.mocked(h.options.userOAuthService.getValidUserAccessToken)
      .mockImplementationOnce(async () => "search-token")
      .mockImplementationOnce(async () => {
        vi.mocked(h.options.userOAuthService.getStatus).mockReturnValue({
          ...status,
          openId: "ou_wrong",
        });
        return "wrong-user-token";
      });
    await scanAndDrain(h.poller, mode());
    expect(h.adapter.createSubstituteRelayChat).not.toHaveBeenCalled();
    expect(h.adapter.uploadImage).not.toHaveBeenCalled();
    expect(h.adapter.sendMessage).not.toHaveBeenCalled();
  });

  test("refuses to use a matched mode rebound to a different substitute user during preparation", async () => {
    const h = await imageHarness();
    h.options.prepareReply.mockImplementationOnce(async (input) => {
      input.matchedMode.substituteUser.openId = "ou_wrong";
      return {
        ...answerPreparation(),
        source: h.source,
        attachments: [{ type: "image", path: h.imagePath }],
      };
    });
    await scanAndDrain(h.poller, mode());
    expect(h.onScanFailure).toHaveBeenCalledWith(expect.objectContaining({ stage: "reply" }));
    expect(h.adapter.uploadImage).not.toHaveBeenCalled();
    expect(h.adapter.sendMessage).not.toHaveBeenCalled();
  });

  test("requires reconciliation instead of resending an uncertain post after the one-hour UUID window", async () => {
    const h = await imageHarness();
    h.adapter.sendMessage.mockRejectedValueOnce(new Error("socket timeout"));
    await scanAndDrain(h.poller, mode());
    const options = { ...h.options, now: () => new Date(now + 61 * 60_000) };
    await scanAndDrain(await LarkSubstitutePrivatePoller.open(options), mode());
    expect(h.adapter.sendMessage).toHaveBeenCalledTimes(1);
    expect(h.adapter.uploadImage).toHaveBeenCalledTimes(1);
    expect(h.options.deliverReply).not.toHaveBeenCalled();
    expect(h.onScanFailure).toHaveBeenLastCalledWith(
      expect.objectContaining({
        stage: "reply",
        error: expect.stringContaining("reconcil"),
      }),
    );
  });

  test("can deliver a known forwarded topic after the one-hour UUID window without resending", async () => {
    const h = await imageHarness();
    h.options.deliverReply.mockRejectedValueOnce(new Error("answer timeout"));
    await scanAndDrain(h.poller, mode());
    await scanAndDrain(
      await LarkSubstitutePrivatePoller.open({
        ...h.options,
        now: () => new Date(now + 61 * 60_000),
      }),
      mode(),
    );
    expect(h.adapter.sendMessage).toHaveBeenCalledTimes(1);
    expect(h.options.deliverReply).toHaveBeenCalledTimes(2);
  });

  test("rejects an oversized private image cache before upload", async () => {
    const h = await imageHarness();
    await truncate(h.imagePath, 20 * 1024 * 1024 + 1);
    await scanAndDrain(h.poller, mode());
    expect(h.onScanFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: "reply",
        error: expect.stringContaining("20 MiB"),
      }),
    );
    expect(h.adapter.uploadImage).not.toHaveBeenCalled();
    expect(h.adapter.sendMessage).not.toHaveBeenCalled();
  });

  test("does not send compact image resource placeholders as text", async () => {
    const h = await imageHarness();
    h.options.prepareReply.mockResolvedValue({
      ...answerPreparation(),
      source: { ...h.source, messageType: "text", resources: undefined, text: "[图片1]" },
    });
    await scanAndDrain(h.poller, mode());
    expect(h.onScanFailure).toHaveBeenCalledWith(expect.objectContaining({ stage: "reply" }));
    expect(h.adapter.sendMessage).not.toHaveBeenCalled();
  });

  test("reuses persisted per-image uploads after a partial upload failure", async () => {
    const h = await imageHarness();
    const secondPath = path.join(paseoHome, "second-image.png");
    await writeFile(secondPath, h.bytes);
    h.options.prepareReply.mockResolvedValue({
      ...answerPreparation(),
      source: {
        ...h.source,
        resources: [...h.source.resources!, { type: "image", key: "img_second", name: "" }],
      },
      attachments: [
        { type: "image", path: h.imagePath },
        { type: "image", path: secondPath },
      ],
    });
    h.adapter.uploadImage
      .mockResolvedValueOnce("img_first_uploaded")
      .mockRejectedValueOnce(new Error("second upload timeout"))
      .mockResolvedValueOnce("img_second_uploaded");
    await scanAndDrain(h.poller, mode());
    await scanAndDrain(await LarkSubstitutePrivatePoller.open(h.options), mode());
    expect(h.adapter.uploadImage).toHaveBeenCalledTimes(3);
    expect(h.adapter.sendMessage).toHaveBeenCalledTimes(1);
    expect(
      JSON.parse(h.adapter.sendMessage.mock.calls[0]![1].content).zh_cn.content.slice(2, 4),
    ).toEqual([
      [{ tag: "img", image_key: "img_first_uploaded" }],
      [{ tag: "img", image_key: "img_second_uploaded" }],
    ]);
  });

  test("requires reconciliation for an uncertain legacy text send because that API cannot carry a UUID", async () => {
    const h = await relayHarness();
    h.adapter.sendTextWithResult.mockRejectedValueOnce(new Error("socket timeout"));
    const onScanFailure = vi.fn();
    const options = { ...h.options, onScanFailure };
    await scanAndDrain(await LarkSubstitutePrivatePoller.open(options), mode());
    await scanAndDrain(await LarkSubstitutePrivatePoller.open(options), mode());
    expect(h.adapter.sendTextWithResult).toHaveBeenCalledTimes(1);
    expect(h.options.deliverReply).not.toHaveBeenCalled();
    expect(onScanFailure).toHaveBeenLastCalledWith(
      expect.objectContaining({
        stage: "reply",
        error: expect.stringContaining("reconcil"),
      }),
    );
  });

  test("honors legacy processed source markers instead of forwarding old completed messages again", async () => {
    const store = await LarkSubstitutePrivateRelayStore.open(paseoHome);
    await store.markProcessed("om_cache");
    const h = await imageHarness();
    await scanAndDrain(h.poller, mode());
    expect(h.options.prepareReply).not.toHaveBeenCalled();
    expect(h.adapter.sendMessage).not.toHaveBeenCalled();
  });

  test.each([undefined, "授权用户, 咨询用户"])(
    "searches the canonical group instead of trusting a legacy cached name %s",
    async (cachedName) => {
      await cacheRelay(cachedName);
      const { adapter, poller } = await relayHarness();
      await scanAndDrain(poller, mode());
      expect(adapter.createSubstituteRelayChat).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ name: "替身-咨询用户-授权用户" }),
        "user-token",
      );
      expect(adapter.sendTextWithResult).toHaveBeenCalledWith(
        expect.anything(),
        "oc_canonical",
        expect.any(String),
      );
      expect(
        (await LarkSubstitutePrivateRelayStore.open(paseoHome)).get("mode-1", "ou_peer"),
      ).toMatchObject({
        name: "替身-咨询用户-授权用户",
        chatId: "oc_canonical",
      });
    },
  );

  test("reuses a canonical cached group after restart without another search", async () => {
    await cacheRelay("替身-咨询用户-授权用户");
    const { adapter, options, poller } = await relayHarness();
    await scanAndDrain(poller, mode());
    const source = privateMessage("om_after_restart", "ou_peer", now - 25 * 60_000);
    adapter.searchPrivateMessagesAsUser.mockResolvedValueOnce([source]);
    await scanAndDrain(await LarkSubstitutePrivatePoller.open(options), mode());
    expect(adapter.createSubstituteRelayChat).not.toHaveBeenCalled();
    expect(adapter.sendTextWithResult).toHaveBeenCalledTimes(2);
    expect(adapter.sendTextWithResult.mock.calls.every((call) => call[1] === "oc_cached")).toBe(
      true,
    );
  });

  test("searches again when the private user's display name changes", async () => {
    await cacheRelay("替身-咨询用户-授权用户");
    const { adapter, poller } = await relayHarness("Alice");
    await scanAndDrain(poller, mode());
    expect(adapter.createSubstituteRelayChat).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ name: "替身-Alice-授权用户" }),
      "user-token",
    );
    expect(adapter.sendTextWithResult).toHaveBeenCalledWith(
      expect.anything(),
      "oc_canonical",
      expect.any(String),
    );
  });

  test("prepares the answer before creating the relay group and forwarding the private message", async () => {
    const adapter = {
      searchPrivateMessagesAsUser: vi
        .fn()
        .mockResolvedValueOnce([privateMessage("om_1", "ou_peer", now - 30 * 60_000)])
        .mockResolvedValueOnce([privateMessage("om_2", "ou_peer", now - 25 * 60_000)]),
      createSubstituteRelayChat: vi.fn(async () => "oc_relay"),
      sendTextWithResult: vi
        .fn()
        .mockResolvedValueOnce({ threadId: null, messageId: "om_forward_1" })
        .mockResolvedValueOnce({ threadId: null, messageId: "om_forward_2" }),
    } satisfies Pick<
      LarkChannelClientAdapter,
      "searchPrivateMessagesAsUser" | "createSubstituteRelayChat" | "sendTextWithResult"
    >;
    const prepareReply = vi.fn(async () => answerPreparation());
    const deliverReply = vi.fn(async () => undefined);
    const onPrivateMessageObserved = vi.fn(async () => undefined);
    const options = {
      paseoHome,
      channelStore: {
        getBot: vi.fn(() => ({
          id: "bot-1",
          name: "Paseo",
          config: {
            enabled: true,
            appId: "cli_test",
            appSecret: "secret",
          },
        })),
      } as unknown as Pick<LarkChannelStore, "getBot">,
      adapter,
      userOAuthService: {
        getStatus: vi.fn(() => ({
          appId: "cli_test",
          authorized: true,
          needsAuthorization: false,
          expiresAt: "2026-09-06T12:00:00.000Z",
          refreshTokenExpiresAt: "2026-10-06T12:00:00.000Z",
          openId: "ou_owner",
          email: "owner@example.com",
          displayName: "授权用户",
          scope: "offline_access",
        })),
        getValidUserAccessToken: vi.fn(async () => "user-token"),
      } as unknown as Pick<LarkUserOAuthService, "getStatus" | "getValidUserAccessToken">,
      logger: pino({ level: "silent" }),
      prepareReply,
      deliverReply,
      onPrivateMessageObserved,
      now: () => new Date(now),
    };
    const poller = await LarkSubstitutePrivatePoller.open(options);

    await scanAndDrain(poller, mode());
    await poller.stop();
    const restartedPoller = await LarkSubstitutePrivatePoller.open(options);
    await scanAndDrain(restartedPoller, mode());

    expect(adapter.createSubstituteRelayChat).toHaveBeenCalledTimes(1);
    expect(adapter.searchPrivateMessagesAsUser).toHaveBeenCalledWith(
      expect.anything(),
      {
        startTime: Math.floor((now - 60 * 60_000) / 1_000),
        endTime: Math.floor(now / 1_000),
      },
      "user-token",
    );
    expect(adapter.createSubstituteRelayChat).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        name: "替身-咨询用户-授权用户",
        authorizedUserOpenId: "ou_owner",
        peerOpenId: "ou_peer",
        botAppId: "cli_test",
      }),
      "user-token",
    );
    expect(adapter.sendTextWithResult).toHaveBeenCalledWith(
      expect.anything(),
      "oc_relay",
      expect.stringContaining('【替身私聊转发】<at user_id="ou_peer"></at>'),
    );
    expect(prepareReply).toHaveBeenCalledTimes(2);
    expect(deliverReply).toHaveBeenCalledTimes(2);
    expect(onPrivateMessageObserved).toHaveBeenCalledTimes(2);
    expect(onPrivateMessageObserved).toHaveBeenCalledWith(
      expect.objectContaining({ appId: "cli_test" }),
      expect.objectContaining({
        openId: "ou_peer",
        displayName: "咨询用户",
        text: "消息 om_1",
      }),
    );
    expect(deliverReply).toHaveBeenLastCalledWith(
      expect.objectContaining({
        botId: "bot-1",
        relayChatId: "oc_relay",
        forwardedMessageId: "om_forward_2",
        source: expect.objectContaining({ messageId: "om_2", openId: "ou_peer" }),
        prepared: expect.objectContaining({ kind: "answer", text: "【机器人代答】最终答案" }),
      }),
    );
    expect(prepareReply.mock.invocationCallOrder[0]).toBeLessThan(
      adapter.createSubstituteRelayChat.mock.invocationCallOrder[0]!,
    );
    expect(prepareReply.mock.invocationCallOrder[0]).toBeLessThan(
      adapter.sendTextWithResult.mock.invocationCallOrder[0]!,
    );
    expect(adapter.sendTextWithResult.mock.invocationCallOrder[0]).toBeLessThan(
      deliverReply.mock.invocationCallOrder[0]!,
    );
    await restartedPoller.stop();
  });

  test("does not create or forward a relay message when the agent rejects the question", async () => {
    const adapter = {
      searchPrivateMessagesAsUser: vi.fn(async () => [
        privateMessage("om_denied", "ou_peer", now - 30 * 60_000),
      ]),
      createSubstituteRelayChat: vi.fn(),
      sendTextWithResult: vi.fn(),
    } satisfies Pick<
      LarkChannelClientAdapter,
      "searchPrivateMessagesAsUser" | "createSubstituteRelayChat" | "sendTextWithResult"
    >;
    const prepareReply = vi.fn(async () => ({ kind: "skip" as const }));
    const deliverReply = vi.fn();
    const options = {
      paseoHome,
      channelStore: {
        getBot: vi.fn(() => ({
          id: "bot-1",
          name: "Paseo",
          config: { enabled: true, appId: "cli_test", appSecret: "secret" },
        })),
      } as unknown as Pick<LarkChannelStore, "getBot">,
      adapter,
      userOAuthService: {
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
        getValidUserAccessToken: vi.fn(async () => "user-token"),
      } as unknown as Pick<LarkUserOAuthService, "getStatus" | "getValidUserAccessToken">,
      logger: pino({ level: "silent" }),
      prepareReply,
      deliverReply,
      now: () => new Date(now),
    };
    const poller = await LarkSubstitutePrivatePoller.open(options);

    await scanAndDrain(poller, mode());
    await scanAndDrain(poller, mode());

    expect(prepareReply).toHaveBeenCalledTimes(1);
    expect(adapter.createSubstituteRelayChat).not.toHaveBeenCalled();
    expect(adapter.sendTextWithResult).not.toHaveBeenCalled();
    expect(deliverReply).not.toHaveBeenCalled();
  });

  test("does not scan or create a relay group when the private-user allowlist is empty", async () => {
    const searchPrivateMessagesAsUser = vi.fn();
    const createSubstituteRelayChat = vi.fn();
    const onPrivateMessageObserved = vi.fn();
    const poller = await LarkSubstitutePrivatePoller.open({
      paseoHome,
      channelStore: {
        getBot: vi.fn(() => ({
          id: "bot-1",
          name: "Paseo",
          config: { enabled: true, appId: "cli_test", appSecret: "secret" },
        })),
      } as unknown as Pick<LarkChannelStore, "getBot">,
      adapter: {
        searchPrivateMessagesAsUser,
        createSubstituteRelayChat,
        sendTextWithResult: vi.fn(),
      },
      userOAuthService: {
        getStatus: vi.fn(),
        getValidUserAccessToken: vi.fn(),
      } as unknown as Pick<LarkUserOAuthService, "getStatus" | "getValidUserAccessToken">,
      logger: pino({ level: "silent" }),
      prepareReply: vi.fn(async () => answerPreparation()),
      deliverReply: vi.fn(),
      onPrivateMessageObserved,
      now: () => new Date(now),
    });

    await scanAndDrain(poller, mode({ allowlist: [], audienceAllowlist: [] }));

    expect(searchPrivateMessagesAsUser).not.toHaveBeenCalled();
    expect(createSubstituteRelayChat).not.toHaveBeenCalled();
    expect(onPrivateMessageObserved).not.toHaveBeenCalled();
  });

  test("does not relay when the authorized user replied after the private message", async () => {
    const adapter = {
      searchPrivateMessagesAsUser: vi.fn(async () => [
        privateMessage("om_question", "ou_peer", now - 30 * 60_000),
        privateMessage("om_answer", "ou_owner", now - 5 * 60_000),
      ]),
      createSubstituteRelayChat: vi.fn(),
      sendTextWithResult: vi.fn(),
    } satisfies Pick<
      LarkChannelClientAdapter,
      "searchPrivateMessagesAsUser" | "createSubstituteRelayChat" | "sendTextWithResult"
    >;
    const prepareReply = vi.fn(async () => answerPreparation());
    const poller = await LarkSubstitutePrivatePoller.open({
      paseoHome,
      channelStore: {
        getBot: vi.fn(() => ({
          id: "bot-1",
          name: "Paseo",
          config: { enabled: true, appId: "cli_test", appSecret: "secret" },
        })),
      } as unknown as Pick<LarkChannelStore, "getBot">,
      adapter,
      userOAuthService: {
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
        getValidUserAccessToken: vi.fn(async () => "user-token"),
      } as unknown as Pick<LarkUserOAuthService, "getStatus" | "getValidUserAccessToken">,
      logger: pino({ level: "silent" }),
      prepareReply,
      deliverReply: vi.fn(),
      now: () => new Date(now),
    });

    await scanAndDrain(poller, mode());

    expect(adapter.createSubstituteRelayChat).not.toHaveBeenCalled();
    expect(prepareReply).not.toHaveBeenCalled();
  });

  test("waits until a private message is older than the excluded recent window", async () => {
    const adapter = {
      searchPrivateMessagesAsUser: vi.fn(async () => [
        privateMessage("om_recent", "ou_peer", now - 10 * 60_000),
      ]),
      createSubstituteRelayChat: vi.fn(),
      sendTextWithResult: vi.fn(),
    } satisfies Pick<
      LarkChannelClientAdapter,
      "searchPrivateMessagesAsUser" | "createSubstituteRelayChat" | "sendTextWithResult"
    >;
    const prepareReply = vi.fn(async () => answerPreparation());
    const poller = await LarkSubstitutePrivatePoller.open({
      paseoHome,
      channelStore: {
        getBot: vi.fn(() => ({
          id: "bot-1",
          name: "Paseo",
          config: { enabled: true, appId: "cli_test", appSecret: "secret" },
        })),
      } as unknown as Pick<LarkChannelStore, "getBot">,
      adapter,
      userOAuthService: {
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
        getValidUserAccessToken: vi.fn(async () => "user-token"),
      } as unknown as Pick<LarkUserOAuthService, "getStatus" | "getValidUserAccessToken">,
      logger: pino({ level: "silent" }),
      prepareReply,
      deliverReply: vi.fn(),
      now: () => new Date(now),
    });

    await scanAndDrain(poller, mode());

    expect(adapter.createSubstituteRelayChat).not.toHaveBeenCalled();
    expect(prepareReply).not.toHaveBeenCalled();
  });

  test("uses the one-off scan range override for search and recent-message exclusion", async () => {
    const searchPrivateMessagesAsUser = vi.fn(async () => [
      privateMessage("om_override", "ou_peer", now - 5 * 60_000),
    ]);
    const prepareReply = vi.fn(async () => ({ kind: "skip" as const }));
    const poller = await LarkSubstitutePrivatePoller.open({
      paseoHome,
      channelStore: {
        getBot: vi.fn(() => ({
          id: "bot-1",
          name: "Paseo",
          config: { enabled: true, appId: "cli_test", appSecret: "secret" },
        })),
      } as unknown as Pick<LarkChannelStore, "getBot">,
      adapter: {
        searchPrivateMessagesAsUser,
        createSubstituteRelayChat: vi.fn(),
        sendTextWithResult: vi.fn(),
      },
      userOAuthService: {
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
        getValidUserAccessToken: vi.fn(async () => "user-token"),
      } as unknown as Pick<LarkUserOAuthService, "getStatus" | "getValidUserAccessToken">,
      logger: pino({ level: "silent" }),
      prepareReply,
      deliverReply: vi.fn(),
      now: () => new Date(now),
    });

    await scanAndDrain(poller, mode(), {
      lookbackMinutes: 120,
      excludeRecentMinutes: 1,
    });

    expect(searchPrivateMessagesAsUser).toHaveBeenCalledWith(
      expect.anything(),
      {
        startTime: Math.floor((now - 120 * 60_000) / 1_000),
        endTime: Math.floor(now / 1_000),
      },
      "user-token",
    );
    expect(prepareReply).toHaveBeenCalledWith(
      expect.objectContaining({
        botAppId: "cli_test",
        event: expect.objectContaining({ messageId: "om_override" }),
      }),
    );
  });

  test("reports user OAuth message-read permission failures to the task layer", async () => {
    const permissionError = new Error(
      "Lark API error: 缺少用户身份权限 im:message:readonly (code: 99991679)",
    );
    const onScanFailure = vi.fn();
    const poller = await LarkSubstitutePrivatePoller.open({
      paseoHome,
      channelStore: {
        getBot: vi.fn(() => ({
          id: "bot-1",
          name: "Paseo",
          config: { enabled: true, appId: "cli_test", appSecret: "secret" },
        })),
      } as unknown as Pick<LarkChannelStore, "getBot">,
      adapter: {
        searchPrivateMessagesAsUser: vi.fn(async () => {
          throw permissionError;
        }),
        createSubstituteRelayChat: vi.fn(),
        sendTextWithResult: vi.fn(),
      },
      userOAuthService: {
        getStatus: vi.fn(() => ({
          appId: "cli_test",
          authorized: true,
          needsAuthorization: false,
          expiresAt: null,
          refreshTokenExpiresAt: null,
          openId: "ou_owner",
          email: null,
          displayName: "授权用户",
          scope: "offline_access im:message.p2p_msg:get_as_user im:message:readonly search:message",
        })),
        getValidUserAccessToken: vi.fn(async () => "user-token"),
      } as unknown as Pick<LarkUserOAuthService, "getStatus" | "getValidUserAccessToken">,
      logger: pino({ level: "silent" }),
      prepareReply: vi.fn(async () => answerPreparation()),
      deliverReply: vi.fn(),
      onScanFailure,
      now: () => new Date(now),
    });

    await scanAndDrain(poller, mode());

    expect(onScanFailure).toHaveBeenCalledWith({
      mode: expect.objectContaining({ id: "mode-1", botId: "bot-1" }),
      stage: "private_scan",
      error: expect.stringContaining("请在飞书开发者后台开通该用户身份权限"),
    });
  });

  test("reports relay-chat creation permission failures without mislabeling them as message-read failures", async () => {
    const onScanFailure = vi.fn();
    const poller = await LarkSubstitutePrivatePoller.open({
      paseoHome,
      channelStore: {
        getBot: vi.fn(() => ({
          id: "bot-1",
          name: "Paseo",
          config: { enabled: true, appId: "cli_test", appSecret: "secret" },
        })),
      } as unknown as Pick<LarkChannelStore, "getBot">,
      adapter: {
        searchPrivateMessagesAsUser: vi.fn(async () => [
          privateMessage("om_chat_permission", "ou_peer", now - 30 * 60_000),
        ]),
        createSubstituteRelayChat: vi.fn(async () => {
          throw new Error(
            "Lark API error: required one of these privileges under the user identity: [im:chat, im:chat:create, im:chat:create_by_user] (code: 99991679)",
          );
        }),
        sendTextWithResult: vi.fn(),
      },
      userOAuthService: {
        getStatus: vi.fn(() => ({
          appId: "cli_test",
          authorized: true,
          needsAuthorization: false,
          expiresAt: null,
          refreshTokenExpiresAt: null,
          openId: "ou_owner",
          email: null,
          displayName: "授权用户",
          scope:
            "offline_access im:chat:create_by_user im:message.p2p_msg:get_as_user im:message:readonly search:message",
        })),
        getValidUserAccessToken: vi.fn(async () => "user-token"),
      } as unknown as Pick<LarkUserOAuthService, "getStatus" | "getValidUserAccessToken">,
      logger: pino({ level: "silent" }),
      prepareReply: vi.fn(async () => answerPreparation()),
      deliverReply: vi.fn(),
      onScanFailure,
      now: () => new Date(now),
    });

    await scanAndDrain(poller, mode());

    expect(onScanFailure).toHaveBeenCalledWith({
      mode: expect.objectContaining({ id: "mode-1", botId: "bot-1" }),
      event: expect.objectContaining({ messageId: "om_chat_permission" }),
      taskId: "task-1",
      stage: "reply",
      error: expect.stringContaining(
        "飞书用户 OAuth 缺少 im:chat:create_by_user 权限，无法创建替身私聊转发群",
      ),
    });
    expect(onScanFailure).not.toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.stringContaining("缺少 im:message:readonly 权限") }),
    );
  });

  test("reports rate limiting as a retryable Feishu API failure instead of a permission error", async () => {
    const onScanFailure = vi.fn();
    const poller = await LarkSubstitutePrivatePoller.open({
      paseoHome,
      channelStore: {
        getBot: vi.fn(() => ({
          id: "bot-1",
          name: "Paseo",
          config: { enabled: true, appId: "cli_test", appSecret: "secret" },
        })),
      } as unknown as Pick<LarkChannelStore, "getBot">,
      adapter: {
        searchPrivateMessagesAsUser: vi.fn(async () => {
          throw new Error("Lark API error: request trigger frequency limit (code: 99991400)");
        }),
        createSubstituteRelayChat: vi.fn(),
        sendTextWithResult: vi.fn(),
      },
      userOAuthService: {
        getStatus: vi.fn(() => ({
          appId: "cli_test",
          authorized: true,
          needsAuthorization: false,
          expiresAt: null,
          refreshTokenExpiresAt: null,
          openId: "ou_owner",
          email: null,
          displayName: "授权用户",
          scope: "offline_access im:message.p2p_msg:get_as_user im:message:readonly search:message",
        })),
        getValidUserAccessToken: vi.fn(async () => "user-token"),
      } as unknown as Pick<LarkUserOAuthService, "getStatus" | "getValidUserAccessToken">,
      logger: pino({ level: "silent" }),
      prepareReply: vi.fn(async () => answerPreparation()),
      deliverReply: vi.fn(),
      onScanFailure,
      now: () => new Date(now),
    });

    await scanAndDrain(poller, mode());

    expect(onScanFailure).toHaveBeenCalledWith({
      mode: expect.objectContaining({ id: "mode-1" }),
      stage: "private_scan",
      error: expect.stringContaining("飞书接口请求过于频繁"),
    });
    expect(onScanFailure).not.toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.stringContaining("重新授权飞书用户") }),
    );
  });

  test("reports expired or incomplete OAuth grants instead of silently skipping scans", async () => {
    const onScanFailure = vi.fn();
    const searchPrivateMessagesAsUser = vi.fn();
    const poller = await LarkSubstitutePrivatePoller.open({
      paseoHome,
      channelStore: {
        getBot: vi.fn(() => ({
          id: "bot-1",
          name: "Paseo",
          config: { enabled: true, appId: "cli_test", appSecret: "secret" },
        })),
      } as unknown as Pick<LarkChannelStore, "getBot">,
      adapter: {
        searchPrivateMessagesAsUser,
        createSubstituteRelayChat: vi.fn(),
        sendTextWithResult: vi.fn(),
      },
      userOAuthService: {
        getStatus: vi.fn(() => ({
          appId: "cli_test",
          authorized: false,
          needsAuthorization: true,
          expiresAt: null,
          refreshTokenExpiresAt: null,
          openId: "ou_owner",
          email: null,
          displayName: "授权用户",
          scope: "offline_access search:message",
        })),
        getValidUserAccessToken: vi.fn(),
      } as unknown as Pick<LarkUserOAuthService, "getStatus" | "getValidUserAccessToken">,
      logger: pino({ level: "silent" }),
      prepareReply: vi.fn(async () => answerPreparation()),
      deliverReply: vi.fn(),
      onScanFailure,
      now: () => new Date(now),
    });

    await scanAndDrain(poller, mode());

    expect(searchPrivateMessagesAsUser).not.toHaveBeenCalled();
    expect(onScanFailure).toHaveBeenCalledWith({
      mode: expect.objectContaining({ id: "mode-1" }),
      stage: "private_scan",
      error: expect.stringContaining("重新授权"),
      event: undefined,
    });
  });
});
