import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import { LarkChannelSession } from "./lark-channel-session.js";
import { LarkChannelService } from "./lark-channel-service.js";
import { LarkChannelStore } from "./lark-channel-store.js";
import type { LarkSendMessageInput } from "./lark-transport-types.js";

describe("LarkChannelSession voice summary RPC", () => {
  it("does not expose phantom jobs through the actual owner RPC after canonical write failure", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "b14-canonical-rpc-"));
    const logger = pino({ level: "silent" });
    const store = await LarkChannelStore.open({ paseoHome: dir, logger });
    const bot = await store.configure({
      name: "Local RPC fixture",
      appId: "app",
      appSecret: "local-only",
      answerCardActions: [],
      target: {
        kind: "workspace",
        provider: "claude",
        model: null,
        modeId: "accept-edits",
        thinkingOptionId: "high",
        cwd: dir,
        workspaceId: null,
      },
    });
    await store.setEnabled(bot.id, true);
    const paired = await store.upsertPendingPairing(bot.id, {
      openId: "user",
      unionId: null,
      chatId: "chat",
      displayName: "Local",
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    });
    await store.approvePairing(bot.id, paired.code, new Date().toISOString());
    const resolveTts = vi.fn(() => null);
    const upload = vi.fn(async () => "unused");
    const sent: LarkSendMessageInput[] = [];
    const unsubscribe = vi.fn();
    // Controlled adapter and host ports; the owner, transport and RPC session are real.
    const service = await LarkChannelService.open({
      paseoHome: dir,
      store,
      logger,
      adapter: {
        sendMessage: async (_config: unknown, input: LarkSendMessageInput) => {
          sent.push(input);
          return { messageId: "answer", threadId: null };
        },
        uploadFile: upload,
      } as never,
      agentManager: {
        getAgent: () => null,
        getPendingPermissions: () => [],
        subscribe: () => unsubscribe,
      } as never,
      agentStorage: {} as never,
      createAgent: vi.fn() as never,
      assistantStore: { initialize: async () => {} } as never,
      teamStore: { initialize: async () => {} } as never,
      host: { emitStatusChanged() {} },
      answersPath: path.join(dir, "answers.json"),
      voiceSummariesPath: path.join(dir, "voice.json"),
      resolveTts,
    });
    const emit = vi.fn();
    const session = new LarkChannelSession({ host: { emit }, logger, service });
    try {
      const transport = service["transport"];
      const invocationStore = service["invocationContexts"];
      const context = await invocationStore.bind(
        await invocationStore.create({
          receivingBotId: bot.id,
          receivingAppId: "app",
          historyBotId: bot.id,
          historyAppId: "app",
          userId: "user",
          userOpenId: "user",
          chatId: "chat",
          messageId: "source",
          threadId: null,
          rootMessageId: null,
          quotedMessageId: null,
          beforeTime: null,
        }),
        "agent",
        dir,
      );
      const actionId = `voice:agent:${context.invocationId}:turn`;
      expect(service.getCurrentLarkInvocationContext("agent")).toEqual(context);
      const registration = transport.stage(context, "root", "sender");
      expect(registration).not.toBeNull();
      await registration!.commit({ acceptSameTurn: false });
      const publish = vi.spyOn(transport.conversation, "publishAnswerEvaluation");
      await transport.handleAgentEvent({
        type: "agent_stream",
        agentId: "agent",
        event: { type: "turn_started", provider: "claude", turnId: "turn" },
      });
      mkdirSync(path.join(dir, "answers.json"), { mode: 0o700 });
      expect(await transport.complete("agent", "original answer")).toMatchObject({
        messageId: "answer",
      });
      expect(publish).toHaveBeenCalledOnce();
      await session.handleRequest({
        type: "channel.lark.voice_summary.list.request",
        requestId: "failed-list",
      });
      await session.handleRequest({
        type: "channel.lark.voice_summary.get.request",
        requestId: "failed-get",
        actionId,
      });
      await session.handleRequest({
        type: "channel.lark.voice_summary.cancel.request",
        requestId: "failed-cancel",
        actionId,
      });
      expect(emit.mock.calls.map(([message]) => message)).toEqual([
        {
          type: "channel.lark.voice_summary.list.response",
          payload: { requestId: "failed-list", jobs: [], error: null },
        },
        {
          type: "channel.lark.voice_summary.get.response",
          payload: { requestId: "failed-get", job: null, error: "not_found_or_forbidden" },
        },
        {
          type: "channel.lark.voice_summary.cancel.response",
          payload: { requestId: "failed-cancel", job: null, error: "not_found_or_forbidden" },
        },
      ]);
      expect(resolveTts).not.toHaveBeenCalled();
      expect(upload).not.toHaveBeenCalled();
      expect(
        transport.conversation.getAnswerEvaluation(`answer:agent:${context.invocationId}:turn`),
      ).toBeNull();
      expect(transport.conversation.listVoiceSummaries()).toEqual([]);
      expect(existsSync(path.join(dir, "voice.json"))).toBe(false);
      expect(sent.some((input) => input.msgType === "text")).toBe(true);
      expect(sent.some((input) => input.msgType === "audio")).toBe(false);
      expect(JSON.stringify(emit.mock.calls)).not.toContain(dir);
    } finally {
      await service.stop();
      expect(service.supportsVoiceSummaries()).toBe(false);
      rmSync(dir, { recursive: true, force: true });
    }
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("routes list/get/cancel through the channel owner and preserves request IDs", async () => {
    const emit = vi.fn();
    const service = {
      listVoiceSummaries: vi.fn(() => []),
      getVoiceSummary: vi.fn(() => null),
      cancelVoiceSummary: vi.fn(() => null),
    };
    const session = new LarkChannelSession({
      host: { emit },
      logger: pino({ level: "silent" }),
      service: service as unknown as LarkChannelService,
    });
    await session.handleRequest({
      type: "channel.lark.voice_summary.list.request",
      requestId: "list",
      limit: 7,
    });
    await session.handleRequest({
      type: "channel.lark.voice_summary.get.request",
      requestId: "get",
      actionId: "action",
    });
    await session.handleRequest({
      type: "channel.lark.voice_summary.cancel.request",
      requestId: "cancel",
      actionId: "action",
    });
    expect(service.listVoiceSummaries).toHaveBeenCalledWith(7);
    expect(service.getVoiceSummary).toHaveBeenCalledWith("action");
    expect(service.cancelVoiceSummary).toHaveBeenCalledWith("action");
    expect(emit.mock.calls.map(([message]) => message)).toEqual([
      {
        type: "channel.lark.voice_summary.list.response",
        payload: { requestId: "list", jobs: [], error: null },
      },
      {
        type: "channel.lark.voice_summary.get.response",
        payload: { requestId: "get", job: null, error: null },
      },
      {
        type: "channel.lark.voice_summary.cancel.response",
        payload: { requestId: "cancel", job: null, error: null },
      },
    ]);
  });

  it.each(["list", "get", "cancel"] as const)(
    "returns bounded safe %s errors without sensitive details",
    async (operation) => {
      const emit = vi.fn();
      const fail = vi.fn(() => {
        throw new Error("secret stderr /private env token");
      });
      const session = new LarkChannelSession({
        host: { emit },
        logger: pino({ level: "silent" }),
        service: {
          listVoiceSummaries: fail,
          getVoiceSummary: fail,
          cancelVoiceSummary: fail,
        } as unknown as LarkChannelService,
      });
      await session.handleRequest(
        operation === "list"
          ? { type: "channel.lark.voice_summary.list.request", requestId: "id" }
          : {
              type: `channel.lark.voice_summary.${operation}.request`,
              requestId: "id",
              actionId: "action",
            },
      );
      expect(emit).toHaveBeenCalledOnce();
      expect(emit.mock.calls[0][0].payload).toMatchObject({
        requestId: "id",
        error: "processing_failed",
      });
      expect(JSON.stringify(emit.mock.calls)).not.toContain("secret");
    },
  );
});
