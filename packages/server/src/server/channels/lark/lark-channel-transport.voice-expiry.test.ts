import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import { LarkChannelTransport } from "./lark-channel-transport.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import type { LarkInvocationContext } from "./lark-invocation-context.js";
import type { LarkCardEventHandlers, LarkSendMessageInput } from "./lark-transport-types.js";

function findVoiceGenerateValue(card: unknown): Record<string, unknown> {
  let found: Record<string, unknown> | undefined;
  const walk = (node: unknown): void => {
    if (found || !node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const record = node as Record<string, unknown>;
    const behaviors = record["behaviors"];
    if (Array.isArray(behaviors)) {
      for (const behavior of behaviors) {
        if (!behavior || typeof behavior !== "object") continue;
        const value = (behavior as Record<string, unknown>)["value"];
        if (!value || typeof value !== "object") continue;
        const entry = value as Record<string, unknown>;
        if (entry["kind"] === "paseo_voice" && entry["operation"] === "generate") {
          found = entry;
          return;
        }
      }
    }
    for (const child of Object.values(record)) walk(child);
  };
  walk(card);
  if (!found) throw new Error("voice generate button not found");
  return found;
}

function fixture(options: {
  answers: boolean;
  dir: string;
  onCard?: (handlers: LarkCardEventHandlers) => void;
  unknown?: boolean;
  probePreparation?: boolean;
  voice?: boolean;
  evaluation?: boolean;
  defaultOff?: boolean;
}) {
  const now = Date.now();
  const config = {
    appId: "app",
    enabled: true,
    voiceMessageEnabled: true,
  } as StoredLarkChannelConfig;
  const context = {
    agentId: "agent",
    invocationId: "inv",
    receivingBotId: "bot",
    receivingAppId: "app",
    userOpenId: "user",
    chatId: "chat",
    messageId: "source",
    expiresAt: now + 86400_000,
  } as LarkInvocationContext;
  const sent: LarkSendMessageInput[] = [];
  const prepare = vi.fn(async () => "local prepared summary");
  const resolvePreparation = vi.fn(() => prepare);
  const synthesizeSpeech = vi.fn(async () => {
    const pcm = Buffer.alloc(4800);
    for (let i = 0; i < 2400; i++)
      pcm.writeInt16LE(Math.round(8000 * Math.sin((i * Math.PI) / 30)), i * 2);
    return { stream: Readable.from([pcm]), format: "pcm;rate=24000" };
  });
  const resolveTts = vi.fn((): { synthesizeSpeech: typeof synthesizeSpeech } | null => ({
    synthesizeSpeech,
  }));
  const upload = vi.fn(async () => {
    if (options.unknown) throw new Error("remote unknown");
    return "file-key";
  });
  const bridge = new LarkChannelTransport({
    paseoHome: options.dir,
    answersPath: options.answers ? path.join(options.dir, "answers.json") : undefined,
    voiceSummariesPath: path.join(options.dir, "voice.json"),
    resolveTts,
    resolveVoicePreparation: options.probePreparation ? resolvePreparation : undefined,
    logger: pino({ level: "silent" }),
    adapter: {
      uploadFile: upload,
      startEvents: async (
        _config: StoredLarkChannelConfig,
        _handler: unknown,
        handlers: LarkCardEventHandlers,
      ) => {
        options.onCard?.(handlers);
        return { close() {} };
      },
      sendMessage: async (_config: StoredLarkChannelConfig, input: LarkSendMessageInput) => {
        sent.push(input);
        return { messageId: "answer", threadId: null };
      },
    } as never,
    agentManager: { getAgent: () => null, getPendingPermissions: () => [] } as never,
    currentContext: () => context,
    config: () => config,
    authorizedOpenId: () => "user",
    onCancelled() {},
  });
  const complete = async () => {
    await bridge.initialize();
    bridge.register(context, "root", "sender");
    await bridge.handleAgentEvent({
      type: "agent_stream",
      agentId: "agent",
      event: { type: "turn_started", provider: "claude", turnId: "turn" },
    });
    return await bridge.complete(
      "agent",
      "original answer",
      undefined,
      undefined,
      options.evaluation ?? false,
      options.defaultOff ? undefined : (options.voice ?? true),
    );
  };
  return {
    bridge,
    config,
    context,
    sent,
    resolveTts,
    synthesizeSpeech,
    prepare,
    resolvePreparation,
    upload,
    complete,
    now,
  };
}

describe("Formal automatic voice expiry", () => {
  it.each([undefined, false, true])(
    "reviewed replies honor the independent voice preference %s",
    async (voiceMessageEnabled) => {
      const dir = mkdtempSync(path.join(tmpdir(), "voice-reviewed-"));
      const h = fixture({ answers: true, dir });
      try {
        await h.bridge.initialize();
        const result = await h.bridge.sendReviewedReply({
          invocation: h.context,
          turnId: "turn",
          chatId: "chat",
          replyMessageId: "root",
          replyMode: "thread",
          text: "审核后的回答",
          answerEvaluationEnabled: false,
          voiceMessageEnabled,
        });
        expect(result).toMatchObject({ messageId: "answer" });
        expect(h.sent.some((input) => input.msgType === "text")).toBe(true);
        expect(h.sent.some((input) => input.msgType === "audio")).toBe(
          voiceMessageEnabled === true,
        );
        expect(h.sent.filter((input) => input.content.includes("回答评价"))).toHaveLength(0);
        expect(h.synthesizeSpeech).toHaveBeenCalledTimes(voiceMessageEnabled === true ? 1 : 0);
        expect(h.upload).toHaveBeenCalledTimes(voiceMessageEnabled === true ? 1 : 0);
        expect(h.bridge.conversation.listVoiceSummaries()).toHaveLength(
          voiceMessageEnabled === true ? 1 : 0,
        );
      } finally {
        await h.bridge.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.each([false, true])(
    "voice defaults off and stays off with evaluation=%s",
    async (evaluation) => {
      for (const defaultOff of [true, false]) {
        const dir = mkdtempSync(path.join(tmpdir(), "voice-off-"));
        const h = fixture({
          answers: true,
          dir,
          probePreparation: true,
          voice: false,
          evaluation,
          defaultOff,
        });
        try {
          await h.bridge.initialize();
          await h.bridge.conversation.startBotEvents("bot", h.config, async () => {});
          expect(await h.complete()).toMatchObject({ messageId: "answer" });
          expect(h.sent.some((input) => input.msgType === "text")).toBe(!evaluation);
          expect(h.sent.some((input) => input.msgType === "audio")).toBe(false);
          expect(h.sent.filter((input) => input.content.includes("paseo_answer"))).toHaveLength(
            evaluation ? 1 : 0,
          );
          expect(h.resolvePreparation).not.toHaveBeenCalled();
          expect(h.resolveTts).not.toHaveBeenCalled();
          expect(h.upload).not.toHaveBeenCalled();
          expect(h.bridge.conversation.listVoiceSummaries()).toEqual([]);
          expect(existsSync(path.join(dir, "voice.json"))).toBe(false);
        } finally {
          await h.bridge.close();
          rmSync(dir, { recursive: true, force: true });
        }
      }
    },
  );

  it("enabled voice synthesizes and sends audio with evaluation disabled", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "voice-independent-"));
    const h = fixture({ answers: true, dir, voice: true, evaluation: false });
    try {
      await h.complete();
      expect(h.synthesizeSpeech).toHaveBeenCalledOnce();
      expect(h.upload).toHaveBeenCalledOnce();
      expect(h.sent.some((input) => input.msgType === "audio")).toBe(true);
      expect(h.sent.filter((input) => input.content.includes("回答评价"))).toHaveLength(0);
      expect(h.bridge.conversation.listVoiceSummaries()[0]?.status).toBe("delivered");
    } finally {
      await h.bridge.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not authorize automatic voice after a physical canonical registration failure", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "b14-canonical-complete-"));
    const h = fixture({ answers: true, dir, probePreparation: true });
    const publish = vi.spyOn(h.bridge.conversation, "publishVoiceSummary");
    let joined = false;
    try {
      mkdirSync(path.join(dir, "answers.json"), { mode: 0o700 });
      expect(await h.complete()).toMatchObject({ messageId: "answer" });
      expect(h.sent.some((input) => input.msgType === "text")).toBe(true);
      expect(publish).not.toHaveBeenCalled();
      expect(h.resolvePreparation).not.toHaveBeenCalled();
      expect(h.prepare).not.toHaveBeenCalled();
      expect(h.resolveTts).not.toHaveBeenCalled();
      expect(h.synthesizeSpeech).not.toHaveBeenCalled();
      expect(h.upload).not.toHaveBeenCalled();
      expect(h.sent.some((input) => input.msgType === "audio")).toBe(false);
      expect(h.bridge.conversation.getAnswerEvaluation("answer:agent:inv:turn")).toBeNull();
      expect(h.bridge.conversation.listVoiceSummaries()).toEqual([]);
      expect(existsSync(path.join(dir, "voice.json"))).toBe(false);
    } finally {
      await h.bridge.close();
      joined = true;
      rmSync(dir, { recursive: true, force: true });
    }
    expect(joined).toBe(true);
  });

  it("recovers the actual card publisher and callbacks after canonical registration failure", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "b14-canonical-card-"));
    let handlers!: LarkCardEventHandlers;
    const h = fixture({
      answers: true,
      dir,
      evaluation: true,
      probePreparation: true,
      onCard: (value) => {
        handlers = value;
      },
    });
    // The callback uses the real generated nonce; no registry or nonce is injected.
    try {
      await h.bridge.conversation.startBotEvents("bot", h.config, async () => {});
      mkdirSync(path.join(dir, "answers.json"), { mode: 0o700 });
      await h.complete();
      expect(h.sent.some((input) => input.msgType === "interactive")).toBe(false);
      expect(h.resolvePreparation).not.toHaveBeenCalled();
      expect(h.prepare).not.toHaveBeenCalled();
      expect(h.resolveTts).not.toHaveBeenCalled();
      expect(h.synthesizeSpeech).not.toHaveBeenCalled();
      expect(h.upload).not.toHaveBeenCalled();
      expect(h.bridge.conversation.getAnswerEvaluation("answer:agent:inv:turn")).toBeNull();
      rmSync(path.join(dir, "answers.json"), { recursive: true });
      h.resolveTts.mockReturnValue(null);
      await h.complete();
      const automaticJob = h.bridge.conversation.listVoiceSummaries()[0];
      expect(automaticJob.status).toBe("unavailable");
      expect(h.resolveTts).toHaveBeenCalledOnce();
      expect(h.synthesizeSpeech).not.toHaveBeenCalled();
      const card = JSON.parse(h.sent.find((input) => input.msgType === "interactive")!.content);
      const values: Record<string, unknown>[] = [];
      const walk = (node: unknown): void => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          node.forEach(walk);
          return;
        }
        const record = node as Record<string, unknown>;
        if (record.kind === "paseo_voice" || record.kind === "paseo_answer") values.push(record);
        Object.values(record).forEach(walk);
      };
      walk(card);
      const callback = (value: Record<string, unknown>) =>
        handlers.onCardAction({
          appId: "app",
          chatId: "chat",
          userOpenId: "user",
          messageId: "answer",
          value,
          formValue: {},
        });
      const first = h.bridge.conversation.getAnswerEvaluation("answer:agent:inv:turn")!;
      expect(
        (await callback(values.find((value) => value.rating === "positive")!)).toast.type,
      ).toBe("success");
      expect(h.resolveTts).toHaveBeenCalledOnce();
      expect(
        (await callback(values.find((value) => value.kind === "paseo_voice")!)).toast.type,
      ).not.toBe("success");
      await expect
        .poll(() => h.bridge.conversation.listVoiceSummaries()[0]?.status)
        .toBe("unavailable");
      expect(h.bridge.conversation.getAnswerEvaluation(first.carrierId)).toMatchObject({
        rating: "positive",
        operatorId: "user",
        revision: 1,
        policySnapshot: first.policySnapshot,
      });
      const job = h.bridge.conversation.listVoiceSummaries()[0];
      expect(job.binding.expiresAt).toBe(first.policySnapshot.larkVoiceExpiresAt);
      // The card click explicitly retries the unavailable automatic attempt.
      expect(job.binding).toEqual(automaticJob.binding);
      expect(job.operationId).not.toBe(automaticJob.operationId);
      expect(h.resolveTts).toHaveBeenCalledTimes(2);
      expect(h.synthesizeSpeech).not.toHaveBeenCalled();
      expect(h.upload).not.toHaveBeenCalled();
      expect(h.sent.some((input) => input.msgType === "audio")).toBe(false);
      expect(JSON.parse(readFileSync(path.join(dir, "voice.json"), "utf8")).jobs).toHaveLength(1);
      const voiceAction = values.find((value) => value.kind === "paseo_voice")!;
      await callback({ ...voiceAction, operation: "query" });
      await h.complete();
      expect(h.resolveTts).toHaveBeenCalledTimes(2);
      expect(h.bridge.conversation.listVoiceSummaries()[0].operationId).toBe(job.operationId);
      expect(h.upload).not.toHaveBeenCalled();
    } finally {
      await h.bridge.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(["automatic-first", "card-first", "no-events"] as const)(
    "keeps physical unknown and trusted first policy after both ledger TTLs for %s",
    async (order) => {
      const dir = mkdtempSync(path.join(tmpdir(), "b14-unknown-expiry-"));
      const initial = Date.now();
      const clock = vi.spyOn(Date, "now").mockReturnValue(initial);
      let handlers!: LarkCardEventHandlers;
      let h = fixture({
        answers: true,
        dir,
        evaluation: order !== "no-events",
        unknown: true,
        onCard: (value) => {
          handlers = value;
        },
      });
      const click = () => {
        const card = JSON.parse(h.sent.find((input) => input.msgType === "interactive")!.content);
        return handlers.onCardAction({
          appId: "app",
          chatId: "chat",
          userOpenId: "user",
          messageId: "answer",
          value: findVoiceGenerateValue(card),
          formValue: {},
        });
      };
      if (order === "card-first") {
        const original = h.bridge.conversation.publishVoiceSummary.bind(h.bridge.conversation);
        let entered = false;
        vi.spyOn(h.bridge.conversation, "publishVoiceSummary").mockImplementation(
          async (...args) => {
            if (!entered) {
              entered = true;
              await click();
            }
            return original(...args);
          },
        );
      }
      try {
        if (order !== "no-events")
          await h.bridge.conversation.startBotEvents("bot", h.config, async () => {});
        await h.complete();
        const first = JSON.parse(readFileSync(path.join(dir, "voice.json"), "utf8")).jobs[0];
        expect(first.status).toBe("unknown");
        expect(first.binding.expiresAt).toBe(initial + 600_000);
        expect(h.upload).toHaveBeenCalledOnce();
        if (order !== "no-events") await click();
        expect(h.resolveTts).toHaveBeenCalledOnce();
        await h.bridge.close();
        for (const days of [8, 16]) {
          clock.mockReturnValue(initial + days * 86400_000);
          h = fixture({
            answers: true,
            dir,
            evaluation: order !== "no-events",
            unknown: true,
            onCard: (value) => {
              handlers = value;
            },
          });
          if (order !== "no-events")
            await h.bridge.conversation.startBotEvents("bot", h.config, async () => {});
          await h.complete();
          expect(JSON.parse(readFileSync(path.join(dir, "voice.json"), "utf8")).jobs).toEqual([
            first,
          ]);
          const evaluation = JSON.parse(readFileSync(path.join(dir, "answers.json"), "utf8"))
            .records[0];
          expect(evaluation.policySnapshot.larkVoiceExpiresAt).toBe(first.binding.expiresAt);
          expect(h.resolveTts).not.toHaveBeenCalled();
          expect(h.upload).not.toHaveBeenCalled();
          expect(h.sent.some((input) => input.msgType === "audio")).toBe(false);
          if (order !== "no-events") expect((await click()).toast.type).toBe("error");
          await h.bridge.close();
        }
      } finally {
        await h.bridge.close();
        clock.mockRestore();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
  it.each(["automatic-first", "card-first"] as const)(
    "shares one physical action and first expiry for %s and republishing",
    async (order) => {
      const dir = mkdtempSync(path.join(tmpdir(), "b14-expiry-order-"));
      let handlers!: LarkCardEventHandlers;
      const h = fixture({
        answers: true,
        dir,
        evaluation: true,
        onCard: (value) => {
          handlers = value;
        },
      });
      const click = async () => {
        const card = JSON.parse(h.sent.find((input) => input.msgType === "interactive")!.content);
        return handlers.onCardAction({
          appId: "app",
          chatId: "chat",
          userOpenId: "user",
          messageId: "answer",
          value: findVoiceGenerateValue(card),
          formValue: {},
        });
      };
      const original = h.bridge.conversation.publishVoiceSummary.bind(h.bridge.conversation);
      let entered = false;
      if (order === "card-first")
        vi.spyOn(h.bridge.conversation, "publishVoiceSummary").mockImplementation(
          async (binding, input) => {
            if (!entered) {
              entered = true;
              await click();
            }
            return original(binding, input);
          },
        );
      try {
        await h.bridge.conversation.startBotEvents("bot", h.config, async () => {});
        await h.complete();
        expect((await click()).toast.type).toBe("success");
        const first = JSON.parse(readFileSync(path.join(dir, "voice.json"), "utf8")).jobs[0];
        await h.complete();
        const stored = JSON.parse(readFileSync(path.join(dir, "voice.json"), "utf8")).jobs;
        expect(stored).toHaveLength(1);
        expect(stored[0].binding).toEqual(first.binding);
        expect(first.binding.expiresAt).toBeGreaterThanOrEqual(h.now + 600_000);
        expect(h.resolveTts).toHaveBeenCalledOnce();
      } finally {
        await h.bridge.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.each(["no-answers", "full-legacy-ledger"] as const)(
    "rejects new automatic voice before synthesis for %s",
    async (mode) => {
      const dir = mkdtempSync(path.join(tmpdir(), "b14-expiry-limit-"));
      const file = path.join(dir, "voice.json");
      if (mode === "full-legacy-ledger")
        writeFileSync(
          file,
          JSON.stringify({
            version: 1,
            jobs: Array.from({ length: 5000 }, (_, i) => ({
              actionId: `old-${i}`,
              binding: {
                actionId: `old-${i}`,
                answerId: "old",
                operator: { principal: "user", unionId: null, openId: "user" },
                revision: 0,
                summaryText: "old",
              },
              status: "unknown",
              audioFormat: null,
              audioBytes: null,
              replyTarget: null,
              error: null,
              updatedAt: Date.now(),
            })),
          }),
          { mode: 0o600 },
        );
      const h = fixture({ answers: mode !== "no-answers", dir });
      try {
        await h.complete();
        expect(h.resolveTts).not.toHaveBeenCalled();
        expect(h.sent.every((input) => input.msgType !== "audio")).toBe(true);
        if (mode === "no-answers") expect(existsSync(file)).toBe(false);
        else expect(JSON.parse(readFileSync(file, "utf8")).jobs).toHaveLength(5000);
      } finally {
        await h.bridge.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
  it.each(["published", "no-events"] as const)(
    "keeps first expiry after %s card, restart and physical TTL",
    async (card) => {
      const dir = mkdtempSync(path.join(tmpdir(), "b14-expiry-"));
      const initial = Date.now();
      const clock = vi.spyOn(Date, "now").mockReturnValue(initial);
      const config = {
        appId: "app",
        enabled: true,
        voiceMessageEnabled: true,
      } as StoredLarkChannelConfig;
      const context = {
        agentId: "agent",
        invocationId: "inv",
        receivingBotId: "bot",
        receivingAppId: "app",
        userOpenId: "user",
        chatId: "chat",
        messageId: "source",
        expiresAt: initial + 86400_000,
      } as LarkInvocationContext;
      const make = () =>
        LarkChannelTransport.open({
          paseoHome: dir,
          answersPath: path.join(dir, "answers.json"),
          voiceSummariesPath: path.join(dir, "voice.json"),
          resolveTts: () => null,
          logger: pino({ level: "silent" }),
          adapter: {
            startEvents: async () => ({ close() {} }),
            sendMessage: async () => {
              return { messageId: "answer", threadId: null };
            },
          } as never,
          agentManager: { getAgent: () => null, getPendingPermissions: () => [] } as never,
          currentContext: () => context,
          config: () => config,
          authorizedOpenId: () => "user",
          onCancelled() {},
        });
      let bridge = await make();
      const complete = async () => {
        bridge.register(context, "root", "sender");
        await bridge.handleAgentEvent({
          type: "agent_stream",
          agentId: "agent",
          event: { type: "turn_started", provider: "claude", turnId: "turn" },
        });
        await bridge.complete(
          "agent",
          "original answer",
          undefined,
          undefined,
          card === "published",
          true,
        );
      };
      try {
        if (card !== "no-events")
          await bridge.conversation.startBotEvents("bot", config, async () => {});
        await complete();
        const first = JSON.parse(readFileSync(path.join(dir, "voice.json"), "utf8")).jobs[0];
        expect(first.binding.expiresAt).toBe(initial + 600_000);
        expect(first.status).toBe("unavailable");
        const evaluation = JSON.parse(readFileSync(path.join(dir, "answers.json"), "utf8"))
          .records[0];
        expect(first.binding.expiresAt).toBe(evaluation.policySnapshot.larkVoiceExpiresAt);
        await bridge.close();
        clock.mockReturnValue(initial + 300_000);
        bridge = await make();
        await complete();
        expect(
          JSON.parse(readFileSync(path.join(dir, "voice.json"), "utf8")).jobs[0].binding,
        ).toEqual(first.binding);
        await bridge.close();
        clock.mockReturnValue(initial + 365 * 86400_000);
        bridge = await make();
        expect(JSON.parse(readFileSync(path.join(dir, "voice.json"), "utf8")).jobs).toHaveLength(0);
      } finally {
        await bridge.close();
        clock.mockRestore();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
