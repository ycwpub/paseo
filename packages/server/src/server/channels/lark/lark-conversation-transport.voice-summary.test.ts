import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import * as childProcess from "node:child_process";
import pino from "pino";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { LarkConversationTransport } from "./lark-conversation-transport.js";
import type { LarkConversationBinding } from "./lark-conversation-transport.js";
import type { AgentManagerEvent } from "../../agent/agent-manager.js";
import type { AgentPermissionRequest } from "../../agent/agent-sdk-types.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import type {
  LarkCardAction,
  LarkCardActionResult,
  LarkCardEventHandlers,
  LarkSendMessageInput,
  LarkUploadFileInput,
} from "./lark-transport-types.js";
import type { TextToSpeechProvider } from "../../speech/speech-provider.js";
import type { LarkVoicePreparation } from "./lark-voice-summary-service.js";
import { canManageLarkVoiceSummary } from "./lark-voice-summary-projection.js";
import { createLarkVoicePreparation } from "./lark-voice-summary-preparation.js";

const directories: string[] = [];
const { fixturePids } = vi.hoisted(() => ({ fixturePids: [] as number[] }));
vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof childProcess>();
  return {
    ...original,
    spawn: (...args: Parameters<typeof original.spawn>) => {
      const child = original.spawn(...args);
      if (child.pid) fixturePids.push(child.pid);
      return child;
    },
  };
});
afterAll(() => console.log(JSON.stringify({ fixtureWorkerPid: process.pid })));
afterEach(() => {
  for (const pid of fixturePids.splice(0)) {
    let code: string | undefined;
    try {
      process.kill(pid, 0);
    } catch (error) {
      code = (error as NodeJS.ErrnoException).code;
    }
    console.log(JSON.stringify({ fixturePid: pid, exitProof: code ?? "LIVE" }));
    expect(code).toBe("ESRCH");
  }
  directories.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});
const config = { appId: "app", appSecret: "SECRET", domain: "feishu" } as StoredLarkChannelConfig;
const binding: LarkConversationBinding = {
  config,
  botId: "bot",
  appId: "app",
  chatId: "chat",
  userOpenId: "ou-user",
  agentId: "agent",
  replyMessageId: "om-root",
  sourceMessageId: "om-source",
};
const request: AgentPermissionRequest = {
  id: "req",
  provider: "claude",
  kind: "tool",
  name: "Run",
};

async function harness(
  options: {
    withVoice?: boolean;
    withAnswers?: boolean;
    resolveTts?: () => TextToSpeechProvider | null;
    resolveVoicePreparation?: (agentId: string) => LarkVoicePreparation;
    uploadFile?: (config: StoredLarkChannelConfig, input: LarkUploadFileInput) => Promise<string>;
    sendMessage?: (
      config: StoredLarkChannelConfig,
      input: LarkSendMessageInput,
    ) => Promise<{ messageId: string; threadId: null }>;
    directory?: string;
  } = {},
) {
  const dir = options.directory ?? mkdtempSync(path.join(tmpdir(), "lark-voice-facade-"));
  if (!options.directory) directories.push(dir);
  let agentHandler!: (event: AgentManagerEvent) => void;
  let onCardAction!: (action: LarkCardAction) => Promise<LarkCardActionResult>;
  const sent: LarkSendMessageInput[] = [];
  const unsubscribe = vi.fn();
  const api = {
    startEvents: vi.fn(
      async (
        _config: StoredLarkChannelConfig,
        _handler: unknown,
        handlers?: LarkCardEventHandlers,
      ) => {
        onCardAction = handlers!.onCardAction;
        return { close: vi.fn() };
      },
    ),
    sendMessage: vi.fn(async (_config: StoredLarkChannelConfig, input: LarkSendMessageInput) => {
      sent.push(input);
      if (options.sendMessage) return options.sendMessage(_config, input);
      return { messageId: "om-audio", threadId: null };
    }),
    uploadFile: options.uploadFile ?? vi.fn(async () => "file-key-1"),
  };
  const manager = {
    subscribe: vi.fn((handler: typeof agentHandler) => {
      agentHandler = handler;
      return unsubscribe;
    }),
    getPendingPermissions: () => [request],
    respondToPermission: vi.fn(),
    getAgent: () => null,
    tryRunOutOfBand: () => false,
    hasInFlightRun: () => false,
    replaceAgentRun: vi.fn(),
    steerOrReplaceActiveTurn: vi.fn(),
    streamAgent: vi.fn(),
  };
  const transport = new LarkConversationTransport({
    adapter: api,
    agentManager: manager,
    logger: pino({ level: "silent" }),
    receiptsPath: path.join(dir, "receipts.json"),
    answersPath: options.withAnswers ? path.join(dir, "answers.json") : undefined,
    voiceSummariesPath: options.withVoice ? path.join(dir, "voice.json") : undefined,
    resolveTts: options.resolveTts,
    resolveVoicePreparation: options.resolveVoicePreparation,
    resolveBindings: () => [binding],
  });
  await transport.initialize();
  return { transport, api, sent, dir, onCardAction: () => onCardAction };
}

const voiceInput = {
  actionId: "voice:agent:inv:turn",
  answerId: "inv",
  operator: { principal: "ou-user", unionId: null, openId: "ou-user" },
  revision: 0,
  summaryText: "summary",
};
function pcmTts(): TextToSpeechProvider {
  return {
    synthesizeSpeech: async () => ({
      stream: Readable.from([Buffer.alloc(4800)]),
      format: "pcm;rate=24000",
    }),
  };
}
function findVoiceValue(node: unknown): Record<string, unknown> {
  if (!node || typeof node !== "object") return {};
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findVoiceValue(child);
      if (found["kind"] === "paseo_voice") return found;
    }
    return {};
  }
  const record = node as Record<string, unknown>;
  const behaviors = record["behaviors"];
  if (Array.isArray(behaviors)) {
    for (const behavior of behaviors) {
      if (!behavior || typeof behavior !== "object") continue;
      const value = (behavior as Record<string, unknown>)["value"];
      if (!value || typeof value !== "object") continue;
      if ((value as Record<string, unknown>)["kind"] === "paseo_voice")
        return value as Record<string, unknown>;
    }
  }
  for (const child of Object.values(record)) {
    const found = findVoiceValue(child);
    if (found["kind"] === "paseo_voice") return found;
  }
  return {};
}

describe("Lark conversation voice summary wiring", () => {
  it("binds substitute-group voice to its original private answer and revokes delivery with that source", async () => {
    const h = await harness({ withVoice: true, withAnswers: true, resolveTts: pcmTts });
    const relayed = { ...binding, chatId: "substitute-group", sourceChatId: binding.chatId };
    try {
      await h.transport.initialize();
      await h.transport.publishAnswerEvaluation(relayed, {
        agentId: "agent",
        invocationId: "inv",
        turnId: "turn",
        answerText: "summary",
        carrierId: "canonical",
        delivery: { messageId: "original-answer", cardId: null, threadId: null },
      });
      const answer = h.transport.getAnswerEvaluation("canonical")!;
      const result = await h.transport.publishVoiceSummary(relayed, {
        ...voiceInput,
        expiresAt: answer.policySnapshot.larkVoiceExpiresAt as number,
      });
      expect(result!.binding.source?.chatId).toBe("chat");
      expect(
        canManageLarkVoiceSummary(result!, answer, {
          botId: "bot",
          appId: "app",
          enabled: true,
          operatorAuthorized: true,
          sourceRevoked: false,
          now: Date.now(),
        }),
      ).toBe(true);
      expect(
        JSON.parse(readFileSync(path.join(h.dir, "receipts.json"), "utf8")).receipts.at(-1),
      ).toMatchObject({ chatId: "substitute-group", sourceChatId: "chat" });
    } finally {
      await h.transport.close();
    }
  });
  it("admits concurrent automatic and official button actions once while preparation remains pending", async () => {
    let settle!: (text: string) => void;
    const prepare: LarkVoicePreparation = vi.fn(
      async () =>
        new Promise<string>((resolve) => {
          settle = resolve;
        }),
    );
    prepare.cancellationSettlesResources = true;
    const synthesizeSpeech = vi.fn(pcmTts().synthesizeSpeech);
    const h = await harness({
      withVoice: true,
      withAnswers: true,
      resolveTts: () => ({ synthesizeSpeech }),
      resolveVoicePreparation: () => prepare,
    });
    try {
      await h.transport.startBotEvents("bot", config, async () => {});
      await h.transport.publishAnswerEvaluation(binding, {
        agentId: "agent",
        invocationId: "inv",
        turnId: "turn",
        answerText: voiceInput.summaryText,
        carrierId: "answer:agent:inv:turn",
        delivery: { messageId: "original-answer", cardId: null, threadId: null },
      });
      const expiresAt = h.transport.getAnswerEvaluation("answer:agent:inv:turn")!.policySnapshot
        .larkVoiceExpiresAt as number;
      const input = { ...voiceInput, expiresAt };
      const value = findVoiceValue(JSON.parse(h.sent[0].content));
      const event: LarkCardAction = {
        appId: "app",
        chatId: "chat",
        userOpenId: "ou-user",
        userUnionId: "on-union",
        messageId: "om-audio",
        value,
        formValue: {},
      };
      const [automatic, first, second] = await Promise.all([
        h.transport.beginVoiceSummary(binding, input),
        h.onCardAction()(event),
        h.onCardAction()(event),
      ]);
      expect(automatic?.status).toBe("summarizing");
      expect(first.toast.type).toBe("info");
      expect(second.toast.type).toBe("info");
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(synthesizeSpeech).not.toHaveBeenCalled();
      settle("prepared summary");
      expect((await h.transport.publishVoiceSummary(binding, input))?.status).toBe("delivered");
      expect(synthesizeSpeech).toHaveBeenCalledTimes(1);
      expect(h.api.uploadFile).toHaveBeenCalledTimes(1);
      expect(h.sent.filter((message) => message.msgType === "audio")).toHaveLength(1);
    } finally {
      settle?.("cleanup");
      await h.transport.close();
    }
  });
  it("freezes source from the canonical answer ledger, ignoring caller self-reported source", async () => {
    const h = await harness({ withVoice: true, withAnswers: true, resolveTts: () => null });
    try {
      await h.transport.publishAnswerEvaluation(binding, {
        agentId: "agent",
        invocationId: "inv",
        turnId: "turn",
        answerText: voiceInput.summaryText,
        carrierId: "canonical",
        delivery: { messageId: "original-answer", cardId: null, threadId: null },
      });
      const expiresAt = h.transport.getAnswerEvaluation("canonical")!.policySnapshot
        .larkVoiceExpiresAt as number;
      const result = await h.transport.beginVoiceSummary(binding, {
        ...voiceInput,
        expiresAt,
        source: {
          agentId: "forged",
          invocationId: "forged",
          turnId: "forged",
          carrierId: "forged",
          botId: "forged",
          appId: "forged",
          chatId: "forged",
          sourceMessageId: "forged",
          answerMessageId: "forged",
        },
      });
      expect(result?.binding.source).toEqual({
        agentId: "agent",
        invocationId: "inv",
        turnId: "turn",
        carrierId: "canonical",
        botId: "bot",
        appId: "app",
        chatId: "chat",
        sourceMessageId: "om-source",
        answerMessageId: "original-answer",
      });
    } finally {
      await h.transport.close();
    }
  });

  it("returns official pending, query and cancellation facts before preparation settles on the automatic action", async () => {
    let settle!: (text: string) => void;
    let completed = false;
    const prepare: LarkVoicePreparation = vi.fn(async () => {
      const text = await new Promise<string>((done) => {
        settle = done;
      });
      completed = true;
      return text;
    });
    prepare.cancellationSettlesResources = true;
    const h = await harness({
      withVoice: true,
      withAnswers: true,
      resolveTts: pcmTts,
      resolveVoicePreparation: () => prepare,
    });
    try {
      await h.transport.startBotEvents("bot", config, async () => {});
      await h.transport.publishAnswerEvaluation(binding, {
        agentId: "agent",
        invocationId: "inv",
        turnId: "turn",
        answerText: voiceInput.summaryText,
        carrierId: "answer:agent:inv:turn",
        delivery: { messageId: "original-answer", cardId: null, threadId: null },
      });
      const expiresAt = h.transport.getAnswerEvaluation("answer:agent:inv:turn")!.policySnapshot
        .larkVoiceExpiresAt as number;
      const input = { ...voiceInput, expiresAt };
      expect((await h.transport.beginVoiceSummary(binding, input))?.status).toBe("summarizing");
      const value = findVoiceValue(JSON.parse(h.sent[0].content));
      const event: LarkCardAction = {
        appId: "app",
        chatId: "chat",
        userOpenId: "ou-user",
        userUnionId: "on-union",
        messageId: "om-audio",
        value,
        formValue: {},
      };
      const pending = await h.onCardAction()(event);
      expect(pending.toast).toMatchObject({ type: "info", content: "正在整理朗读摘要" });
      expect(completed).toBe(false);
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(
        (await h.onCardAction()({ ...event, value: { ...value, operation: "query" } })).toast
          .content,
      ).toBe("正在整理朗读摘要");
      expect(
        (await h.onCardAction()({ ...event, value: { ...value, operation: "cancel" } })).toast
          .content,
      ).toBe("语音任务已取消");
      settle("late summary");
      expect((await h.transport.publishVoiceSummary(binding, input))?.status).toBe("cancelled");
      expect(h.api.uploadFile).not.toHaveBeenCalled();
    } finally {
      settle?.("cleanup");
      await h.transport.close();
    }
  });

  it("admits before preparation settles, reuses the job and owns preparation through close", async () => {
    let settle!: (text: string) => void;
    let signal!: AbortSignal;
    const prepare: LarkVoicePreparation = vi.fn(async (_binding, ownedSignal) => {
      signal = ownedSignal;
      return new Promise<string>((done) => {
        settle = done;
      });
    });
    prepare.cancellationSettlesResources = true;
    const synthesizeSpeech = vi.fn(pcmTts().synthesizeSpeech);
    const h = await harness({
      withVoice: true,
      resolveTts: () => ({ synthesizeSpeech }),
      resolveVoicePreparation: () => prepare,
    });
    try {
      expect(await h.transport.beginVoiceSummary(binding, voiceInput)).toMatchObject({
        status: "summarizing",
      });
      expect(await h.transport.beginVoiceSummary(binding, voiceInput)).toMatchObject({
        status: "summarizing",
      });
      expect(prepare).toHaveBeenCalledTimes(1);
      let closed = false;
      const close = h.transport.close().then(() => {
        closed = true;
        return undefined;
      });
      await new Promise((done) => setTimeout(done, 10));
      expect(signal.aborted).toBe(true);
      expect(closed).toBe(false);
      settle("late summary");
      await close;
      expect(synthesizeSpeech).not.toHaveBeenCalled();
      expect(h.api.uploadFile).not.toHaveBeenCalled();
    } finally {
      settle?.("cleanup");
      await h.transport.close();
    }
  });

  it("uses configured internal preparation without an HTTP model API, and rejects unsupported selection without infer", async () => {
    const infer = vi.fn(async () => "short summary");
    const createInfer = vi.fn(async () => infer);
    const unsupported = createLarkVoicePreparation({ provider: "unsupported" }, { createInfer });
    const h = await harness({
      withVoice: true,
      resolveTts: pcmTts,
      resolveVoicePreparation: () => unsupported,
    });
    try {
      expect((await h.transport.publishVoiceSummary(binding, voiceInput))?.status).toBe(
        "unavailable",
      );
      expect(createInfer).not.toHaveBeenCalled();
      expect(h.api.uploadFile).not.toHaveBeenCalled();
    } finally {
      await h.transport.close();
    }
    const prepare = createLarkVoicePreparation({ provider: "claude" }, { createInfer });
    const supported = await harness({
      withVoice: true,
      resolveTts: pcmTts,
      resolveVoicePreparation: () => prepare,
    });
    try {
      expect((await supported.transport.publishVoiceSummary(binding, voiceInput))?.status).toBe(
        "delivered",
      );
      expect(createInfer).toHaveBeenCalledTimes(1);
    } finally {
      await supported.transport.close();
    }
  });

  it("synthesizes, uploads and delivers a voice summary when enabled", async () => {
    const synthesize = vi.fn(async () => ({
      stream: Readable.from([Buffer.alloc(4800)]),
      format: "pcm;rate=24000",
    }));
    const tts = { synthesizeSpeech: synthesize } as TextToSpeechProvider;
    const h = await harness({ withVoice: true, resolveTts: () => tts });
    const job = await h.transport.publishVoiceSummary(binding, {
      actionId: "voice:agent:inv:turn",
      answerId: "inv",
      operator: { principal: "ou-user", unionId: null, openId: "ou-user" },
      revision: 0,
      summaryText: "summary",
    });
    expect(job?.status).toBe("delivered");
    expect(job?.replyTarget).toBe("om-audio");
    expect(synthesize).toHaveBeenCalledExactlyOnceWith("summary", expect.any(AbortSignal));
    expect(h.api.uploadFile).toHaveBeenCalledExactlyOnceWith(
      config,
      expect.objectContaining({ fileType: "opus", fileName: "voice.opus" }),
    );
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({
      msgType: "audio",
      content: JSON.stringify({ file_key: "file-key-1" }),
      replyMessageId: "om-root",
    });
    await h.transport.close();
  });

  it("falls back to unavailable when resolveTts returns null", async () => {
    const h = await harness({ withVoice: true, resolveTts: () => null });
    const job = await h.transport.publishVoiceSummary(binding, {
      actionId: "voice:agent:inv:turn",
      answerId: "inv",
      operator: { principal: "ou-user", unionId: null, openId: "ou-user" },
      revision: 0,
      summaryText: "summary",
    });
    expect(job?.status).toBe("unavailable");
    expect(h.api.uploadFile).not.toHaveBeenCalled();
    expect(h.sent).toHaveLength(0);
    await h.transport.close();
  });

  it("returns null without side effects when no voice summaries path is provided", async () => {
    const resolveTts = vi.fn(() => null);
    const h = await harness({ resolveTts });
    const job = await h.transport.publishVoiceSummary(binding, {
      actionId: "voice:agent:inv:turn",
      answerId: "inv",
      operator: { principal: "ou-user", unionId: null, openId: "ou-user" },
      revision: 0,
      summaryText: "summary",
    });
    expect(job).toBeNull();
    expect(resolveTts).not.toHaveBeenCalled();
    expect(h.api.uploadFile).not.toHaveBeenCalled();
    expect(h.sent).toHaveLength(0);
    await h.transport.close();
  });

  it("routes a voice card action through the answers card into publishVoiceSummary", async () => {
    const h = await harness({ withVoice: true, withAnswers: true, resolveTts: pcmTts });
    await h.transport.startBotEvents("bot", config, async () => {});
    await h.transport.publishAnswerEvaluation(binding, {
      agentId: "agent",
      invocationId: "inv",
      turnId: "turn",
      delivery: { messageId: "answer-msg", cardId: null, threadId: null },
      carrierId: "answer:agent:inv:turn",
      answerText: "summary",
    });
    const interactive = h.sent.find((input) => input.msgType === "interactive")!;
    const card = JSON.parse(interactive.content) as Record<string, unknown>;
    const voiceValue = findVoiceValue(card);
    expect(voiceValue["kind"]).toBe("paseo_voice");
    const expiresAt = h.transport.getAnswerEvaluation("answer:agent:inv:turn")!.policySnapshot
      .larkVoiceExpiresAt as number;
    expect(
      (
        await h.transport.publishVoiceSummary(binding, {
          ...voiceInput,
          operator: { principal: "on-union", unionId: "on-union", openId: "ou-user" },
          expiresAt,
        })
      )?.status,
    ).toBe("delivered");
    const summarize = vi.spyOn(h.transport, "beginVoiceSummary");
    const result = await h.onCardAction()({
      appId: "app",
      chatId: "chat",
      userOpenId: "ou-user",
      userUnionId: "on-union",
      messageId: "om-audio",
      value: voiceValue,
      formValue: {},
    });
    expect(result).toMatchObject({ toast: { type: "success", content: "已生成朗读摘要" } });
    expect(summarize).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ botId: "bot", agentId: "agent", config }),
      {
        actionId: "voice:agent:inv:turn",
        answerId: "inv",
        operator: { principal: "on-union", unionId: "on-union", openId: "ou-user" },
        revision: 0,
        summaryText: "summary",
        expiresAt: expect.any(Number),
      },
      true,
    );
    await h.transport.close();
  });

  it("closes an active stream, waits for voice cleanup and rejects new starts", async () => {
    const stream = new PassThrough();
    stream.write(Buffer.alloc(4800));
    const h = await harness({
      withVoice: true,
      resolveTts: () => ({
        synthesizeSpeech: async () => ({ stream, format: "pcm;rate=24000" }),
      }),
    });
    const task = h.transport.publishVoiceSummary(binding, voiceInput);
    await vi.waitFor(() => expect(stream.listenerCount("data")).toBeGreaterThan(0));
    const close = h.transport.close();
    expect(h.transport.close()).toBe(close);
    await close;
    expect(stream.destroyed).toBe(true);
    expect(stream.closed).toBe(true);
    expect((await task)?.status).toBe("cancelled");
    expect(h.api.uploadFile).not.toHaveBeenCalled();
    expect(readdirSync(h.dir)).toEqual(["voice.json"]);
    await expect(
      h.transport.publishVoiceSummary(binding, { ...voiceInput, actionId: "new" }),
    ).rejects.toThrow("closed");
  });

  it("does not send after an upload resolves late following close", async () => {
    let complete!: (value: string) => void;
    let signal!: AbortSignal;
    const upload = vi.fn((_config: StoredLarkChannelConfig, input: LarkUploadFileInput) => {
      signal = input.signal!;
      return new Promise<string>((resolve) => {
        complete = resolve;
      });
    });
    const h = await harness({ withVoice: true, resolveTts: pcmTts, uploadFile: upload });
    const task = h.transport.publishVoiceSummary(binding, voiceInput);
    await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    await h.transport.close();
    expect(signal.aborted).toBe(true);
    expect((await task)?.status).toBe("unknown");
    complete("late-key");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(h.sent).toEqual([]);
    const restarted = await harness({
      withVoice: true,
      resolveTts: pcmTts,
      uploadFile: upload,
      directory: h.dir,
    });
    expect((await restarted.transport.publishVoiceSummary(binding, voiceInput))?.status).toBe(
      "unknown",
    );
    expect(upload).toHaveBeenCalledTimes(1);
    await restarted.transport.close();
  });

  it.each(["upload", "receipt"])(
    "pins an unconfirmed %s failure without cancellation or replay",
    async (phase) => {
      const h = await harness({
        withVoice: true,
        resolveTts: pcmTts,
        uploadFile:
          phase === "upload"
            ? vi.fn(async () => {
                throw new Error("unknown upload");
              })
            : undefined,
        sendMessage:
          phase === "receipt" ? async () => ({ messageId: "", threadId: null }) : undefined,
      });
      expect((await h.transport.publishVoiceSummary(binding, voiceInput))?.status).toBe("unknown");
      expect((await h.transport.publishVoiceSummary(binding, voiceInput))?.status).toBe("unknown");
      expect(h.api.uploadFile).toHaveBeenCalledTimes(1);
      expect(h.sent).toHaveLength(phase === "upload" ? 0 : 1);
      await h.transport.close();
      const restarted = await harness({ withVoice: true, resolveTts: pcmTts, directory: h.dir });
      expect((await restarted.transport.publishVoiceSummary(binding, voiceInput))?.status).toBe(
        "unknown",
      );
      expect(restarted.api.uploadFile).not.toHaveBeenCalled();
      expect(restarted.sent).toEqual([]);
      await restarted.transport.close();
    },
  );

  it("bounds close during infinite synthesis and destroys a late provider stream without revival", async () => {
    let complete!: (value: { stream: Readable; format: string }) => void;
    const h = await harness({
      withVoice: true,
      resolveTts: () => ({
        synthesizeSpeech: () =>
          new Promise((resolve) => {
            complete = resolve;
          }),
      }),
    });
    const task = h.transport.publishVoiceSummary(binding, voiceInput);
    await h.transport.close();
    expect((await task)?.status).toBe("cancelled");
    const stream = new PassThrough();
    complete({ stream, format: "pcm;rate=24000" });
    await vi.waitFor(() => expect(stream.destroyed).toBe(true));
    expect(h.sent).toEqual([]);
    expect(h.api.uploadFile).not.toHaveBeenCalled();
  });
  it("preserves send unknown, records a same-operation late receipt, and recovers it without upload or send", async () => {
    let complete!: (value: { messageId: string; threadId: null }) => void;
    let signal!: AbortSignal;
    const h = await harness({
      withVoice: true,
      resolveTts: pcmTts,
      sendMessage: async (_config, input) => {
        signal = input.signal!;
        return new Promise((resolve) => {
          complete = resolve;
        });
      },
    });
    const task = h.transport.publishVoiceSummary(binding, voiceInput);
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    const interrupted = readFileSync(path.join(h.dir, "voice.json"));
    await h.transport.close();
    expect(signal.aborted).toBe(true);
    expect((await task)?.status).toBe("unknown");
    complete({ messageId: "om-late", threadId: null });
    await vi.waitFor(() =>
      expect(
        JSON.parse(readFileSync(path.join(h.dir, "receipts.json"), "utf8")).receipts[0],
      ).toMatchObject({ status: "sent", messageId: "om-late" }),
    );
    // Crash fixture: Delivery committed the definite receipt, voice remains at remote intent.
    writeFileSync(path.join(h.dir, "voice.json"), interrupted);
    const restarted = await harness({ withVoice: true, resolveTts: pcmTts, directory: h.dir });
    expect(await restarted.transport.publishVoiceSummary(binding, voiceInput)).toMatchObject({
      status: "delivered",
      replyTarget: "om-late",
    });
    expect(restarted.api.uploadFile).not.toHaveBeenCalled();
    expect(restarted.sent).toEqual([]);
    await restarted.transport.close();
  });

  it("keeps text delivery usable after unavailable voice and sends genuine Opus as audio", async () => {
    const h = await harness({ withVoice: true, resolveTts: () => null });
    expect((await h.transport.publishVoiceSummary(binding, voiceInput))?.status).toBe(
      "unavailable",
    );
    await h.transport.sendText(
      {
        botId: "bot",
        appId: "app",
        chatId: "chat",
        deliveryId: "text-after-voice",
      },
      config,
      "text remains available",
      "om-root",
    );
    expect(h.sent).toMatchObject([{ msgType: "text" }]);
    await h.transport.close();
    const audio = await harness({ withVoice: true, resolveTts: pcmTts });
    await audio.transport.publishVoiceSummary(binding, voiceInput);
    const uploaded = vi.mocked(audio.api.uploadFile).mock.calls[0][1];
    expect(uploaded.file.subarray(0, 4).toString()).toBe("OggS");
    expect(uploaded.file.includes(Buffer.from("OpusHead"))).toBe(true);
    expect(uploaded.fileType).toBe("opus");
    expect(audio.sent[0].msgType).toBe("audio");
    await audio.transport.close();
  });
});
