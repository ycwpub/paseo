import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LarkAnswerEvaluationService } from "./lark-answer-evaluation-service.js";
import { LarkApiError } from "./lark-api-request.js";
import {
  LarkAnswerEvaluationCards,
  type LarkAnswerCardBinding,
  type LarkAnswerEvaluationTarget,
} from "./lark-answer-evaluation-cards.js";
import type { LarkCardAction } from "./lark-transport-types.js";
import type { LarkVoiceSummaryBinding, LarkVoiceSummaryJob } from "./lark-voice-summary-service.js";

const directories: string[] = [];
afterEach(() =>
  directories.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })),
);

const carrierId = "answer:agent:invocation:turn";

function storePath(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "lark-answer-cards-"));
  directories.push(dir);
  return path.join(dir, "evaluations.json");
}

function binding(overrides: Partial<LarkAnswerCardBinding> = {}): LarkAnswerCardBinding {
  return {
    botId: "bot",
    appId: "app",
    chatId: "chat",
    userOpenId: "ou-user",
    agentId: "agent",
    sourceMessageId: "om-source",
    replyMessageId: "om-root",
    ...overrides,
  };
}

function target(overrides: Partial<LarkAnswerEvaluationTarget> = {}): LarkAnswerEvaluationTarget {
  return {
    agentId: "agent",
    invocationId: "invocation",
    turnId: "turn",
    delivery: { messageId: "answer-msg", cardId: "card-1", threadId: "thread-1" },
    carrierId,
    answerText: "final answer text",
    ...overrides,
  };
}

function cardAction(overrides: Partial<LarkCardAction> = {}): LarkCardAction {
  return {
    appId: "app",
    chatId: "chat",
    userOpenId: "ou-user",
    messageId: "card-msg",
    value: {},
    formValue: {},
    ...overrides,
  };
}

function deliveredVoiceJob(operator: LarkVoiceSummaryBinding["operator"]): LarkVoiceSummaryJob {
  return {
    actionId: "voice:agent:invocation:turn",
    binding: {
      actionId: "voice:agent:invocation:turn",
      answerId: "invocation",
      revision: 0,
      summaryText: "final answer text",
      operator,
      expiresAt: 601000,
    },
    status: "delivered",
    audioFormat: "opus",
    audioBytes: 100,
    replyTarget: "audio-message",
    error: null,
    updatedAt: 1000,
  };
}

function harness(
  options: {
    filePath?: string;
    now?: () => number;
    token?: string;
    authorized?: boolean;
    getVoiceBinding?: (actionId: string) => LarkVoiceSummaryBinding | null;
    voiceJob?: LarkVoiceSummaryJob | null;
    sendError?: unknown;
  } = {},
) {
  const filePath = options.filePath ?? storePath();
  const evaluationService = new LarkAnswerEvaluationService({ filePath, now: options.now });
  let token: string | undefined = "token" in options ? options.token : "tok";
  let authorized = options.authorized ?? true;
  const sent: Array<{ card: Record<string, unknown> }> = [];
  let sendError = options.sendError;
  const publishVoice = vi.fn(async () => options.voiceJob ?? null);
  const getVoiceJob = vi.fn(() => options.voiceJob ?? null);
  const cancelVoice = vi.fn(() => options.voiceJob ?? null);
  const cards = new LarkAnswerEvaluationCards({
    evaluationService,
    token: () => token,
    isAuthorized: () => authorized,
    send: async (_binding, card) => {
      sent.push({ card: card as Record<string, unknown> });
      if (sendError) throw sendError;
      return { messageId: "card-msg" };
    },
    publishVoice,
    getVoiceBinding: options.getVoiceBinding,
    getVoiceJob,
    cancelVoice,
    now: options.now,
  });
  return {
    filePath,
    evaluationService,
    cards,
    sent,
    publishVoice,
    getVoiceJob,
    cancelVoice,
    setToken: (value: string | undefined) => {
      token = value;
    },
    setSendError: (value: unknown) => {
      sendError = value;
    },
    setAuthorized: (value: boolean) => {
      authorized = value;
    },
  };
}

describe("Recoverable answer card delivery", () => {
  it("records a local cancellation as failed so the card can be retried", async () => {
    const h = harness({ sendError: new Error("Lark automatic publication cancelled") });
    await expect(h.cards.publish(binding(), target())).rejects.toThrow();
    const card = h.evaluationService.get(target().carrierId)?.policySnapshot.larkEvaluationCard as
      | { status?: string }
      | undefined;
    expect(card?.status).toBe("failed");
    // 第二次仍会真正发起投递，而不是被“结果未知”挡住。
    await expect(h.cards.publish(binding(), target())).rejects.toThrow("cancelled");
    expect(h.sent).toHaveLength(2);
  });

  it("retries an abandoned unknown delivery once the retry window passes", async () => {
    let now = 1000;
    const h = harness({ now: () => now, sendError: new Error("socket hang up") });
    await expect(h.cards.publish(binding(), target())).rejects.toThrow();
    const blocked = h.evaluationService.get(target().carrierId)?.policySnapshot
      .larkEvaluationCard as { status?: string } | undefined;
    expect(blocked?.status).toBe("unknown");
    now += 11 * 60_000;
    const sender = vi.fn(async () => ({ messageId: "card-msg", cardId: null, threadId: null }));
    // 窗口过后不再抛“结果未知”，而是真的重新投递并记为已发送。
    await expect(h.cards.publish(binding(), target(), undefined, sender)).resolves.toMatchObject({
      messageId: "card-msg",
    });
    expect(sender).toHaveBeenCalledTimes(1);
    const recovered = h.evaluationService.get(target().carrierId)?.policySnapshot
      .larkEvaluationCard as { status?: string } | undefined;
    expect(recovered?.status).toBe("sent");
  });
});

describe("Retained voice first expiry", () => {
  it("freezes custom labels and links, rejects hidden ratings and retains links after evaluation and voice", async () => {
    const h = harness({
      voiceJob: deliveredVoiceJob({ principal: "ou-user", openId: "ou-user", unionId: null }),
    });
    const config = {
      enabled: true,
      appId: "app",
      appSecret: "s",
      encryptKey: null,
      verificationToken: null,
      domain: "feishu" as const,
      target: {
        kind: "workspace" as const,
        provider: null,
        model: null,
        cwd: null,
        workspaceId: null,
      },
      substitute: { enabled: false, openId: null, name: null },
      answerCardActions: [
        { id: "yes", type: "rating" as const, rating: "positive" as const, label: "解决了" },
        { id: "docs", type: "link" as const, label: "查看文档", url: "https://example.com/docs" },
        {
          id: "voice",
          type: "voice" as const,
          operation: "generate" as const,
          label: "生成朗读摘要",
        },
      ],
    };
    await h.cards.publish(binding({ config }), target());
    const card = h.sent[0]!.card;
    expect(JSON.stringify(card)).toContain("解决了");
    expect(JSON.stringify(card)).toContain("[查看文档](https://example.com/docs)");
    expect(JSON.stringify(card)).not.toContain("基本有帮助");
    const value = findBehaviorValue(card, "positive");
    const hidden = await h.cards.handleAction(
      "bot",
      cardAction({ value: { ...value, rating: "negative" } }),
    );
    expect(hidden.toast.type).toBe("error");
    config.answerCardActions[0]!.label = "修改后";
    const rated = await h.cards.handleAction("bot", cardAction({ value }));
    expect(JSON.stringify(rated.card)).toContain("已选择：解决了");
    expect(JSON.stringify(rated.card)).toContain("https://example.com/docs");
    const voiced = await h.cards.handleVoiceAction(
      "bot",
      cardAction({ value: findVoiceValue(card) }),
    );
    expect(JSON.stringify(voiced.card)).toContain("https://example.com/docs");
    expect(h.evaluationService.get(carrierId)?.policySnapshot.answerCardActions).toMatchObject([
      { label: "解决了" },
      { label: "查看文档" },
      { label: "生成朗读摘要" },
    ]);
  });
  it("retains full Markdown through ratings, the negative form and voice updates", async () => {
    const h = harness({
      voiceJob: deliveredVoiceJob({ principal: "ou-user", openId: "ou-user", unionId: null }),
    });
    const text = "**回答**\n\n```ts\nconst result = 42;\n```\n" + "详细说明😀".repeat(100);
    await h.cards.publish(binding(), target({ answerText: text }));
    expect(
      (h.sent[0]!.card.body as { elements: Array<{ content?: string }> }).elements[0]?.content,
    ).toBe(text);
    const value = findBehaviorValue(h.sent[0]!.card, "negative");
    for (const operation of ["rate", "submit"]) {
      const response = await h.cards.handleAction(
        "bot",
        cardAction({ value: { ...value, operation } }),
      );
      expect(
        (response.card!.data as { body: { elements: Array<{ content?: string }> } }).body
          .elements[0]?.content,
      ).toBe(text);
    }
    const response = await h.cards.handleVoiceAction(
      "bot",
      cardAction({ value: findVoiceValue(h.sent[0]!.card) }),
    );
    expect(
      (response.card!.data as { body: { elements: Array<{ content?: string }> } }).body.elements[0]
        ?.content,
    ).toBe(text);
  });
  it.each([100, undefined])(
    "does not renew a retained voice binding with expiry %s",
    async (expiresAt) => {
      const getVoiceBinding = vi.fn(() => ({
        actionId: "voice:agent:invocation:turn",
        answerId: "invocation",
        operator: { principal: "ou-user", unionId: null, openId: "ou-user" },
        revision: 0,
        summaryText: "original answer",
        expiresAt,
      }));
      const h = harness({ now: () => 1000, getVoiceBinding });
      await h.cards.publish(binding(), target());
      expect(getVoiceBinding).toHaveBeenCalledWith("voice:agent:invocation:turn");
      expect(h.evaluationService.get(carrierId)?.policySnapshot.larkVoiceExpiresAt).toBe(expiresAt);
    },
  );
});

describe("V2 official voice facts", () => {
  function fact(status: LarkVoiceSummaryJob["status"]): LarkVoiceSummaryJob {
    return {
      actionId: "voice:agent:invocation:turn",
      binding: {
        actionId: "voice:agent:invocation:turn",
        answerId: "invocation",
        revision: 0,
        summaryText: "final answer text",
        operator: { principal: "ou-user", openId: "ou-user", unionId: null },
        expiresAt: 601_000,
      },
      status,
      audioFormat: null,
      audioBytes: null,
      replyTarget: status === "delivered" ? "audio-message" : null,
      error: null,
      updatedAt: 1,
    };
  }
  it.each([
    "registered",
    "summarizing",
    "synthesizing",
    "encoding",
    "unknown",
    "cancelled",
    "failed",
    "unavailable",
  ] as const)("returns the persisted %s fact without claiming generated", async (status) => {
    const h = harness({ now: () => 1000, voiceJob: fact(status) });
    await h.cards.publish(binding(), target());
    const value = findVoiceValue(h.sent[0].card);
    const response = await h.cards.handleVoiceAction("bot", cardAction({ value }));
    expect(response.toast.type).not.toBe("success");
    expect(response.toast.content).not.toContain("已生成");
    expect(h.publishVoice).toHaveBeenCalledTimes(1);
  });
  it("queries and cancels the fixed action after official same-openId unionId verification", async () => {
    const h = harness({ now: () => 1000, voiceJob: fact("unknown") });
    await h.cards.publish(binding(), target());
    const value = findVoiceValue(h.sent[0].card);
    const query = await h.cards.handleVoiceAction(
      "bot",
      cardAction({
        userUnionId: "on-union",
        value: { ...value, operation: "query", actionId: "forged" },
      }),
    );
    expect(query.toast.content).toContain("未知");
    expect(h.getVoiceJob).toHaveBeenCalledWith("voice:agent:invocation:turn");
    const cancelled = await h.cards.handleVoiceAction(
      "bot",
      cardAction({ value: { ...value, operation: "cancel" } }),
    );
    expect(cancelled.toast.content).toContain("未知");
    expect(h.cancelVoice).toHaveBeenCalledWith("voice:agent:invocation:turn");
    expect(h.publishVoice).not.toHaveBeenCalled();
  });
  it.each([
    { appId: "other" },
    { chatId: "other" },
    { userOpenId: "other" },
    { messageId: "other" },
  ])("rejects invalid query and cancel before reading a job: %j", async (overrides) => {
    const h = harness({ now: () => 1000, voiceJob: fact("summarizing") });
    await h.cards.publish(binding(), target());
    const value = findVoiceValue(h.sent[0].card);
    for (const operation of ["query", "cancel"]) {
      expect(
        (
          await h.cards.handleVoiceAction(
            "bot",
            cardAction({ ...overrides, value: { ...value, operation } }),
          )
        ).toast.type,
      ).toBe("error");
    }
    expect(h.getVoiceJob).not.toHaveBeenCalled();
    expect(h.cancelVoice).not.toHaveBeenCalled();
  });
  it("rejects pinned different openId, revoked canonical answer and expired first voice deadline", async () => {
    let now = 1000;
    const wrong = fact("summarizing");
    wrong.binding.operator.openId = "other";
    const h = harness({ now: () => now, voiceJob: wrong });
    await h.cards.publish(binding(), target());
    const value = findVoiceValue(h.sent[0].card);
    expect(
      (
        await h.cards.handleVoiceAction(
          "bot",
          cardAction({ value: { ...value, operation: "cancel" } }),
        )
      ).toast.type,
    ).toBe("error");
    expect(h.cancelVoice).not.toHaveBeenCalled();
    now = 700_000;
    h.getVoiceJob.mockClear();
    await h.cards.handleVoiceAction("bot", cardAction({ value: { ...value, operation: "query" } }));
    expect(h.getVoiceJob).not.toHaveBeenCalled();
  });

  it("only delivered facts report success, and consumed evaluation does not consume voice actions", async () => {
    const h = harness({ now: () => 1000, voiceJob: fact("delivered") });
    await h.cards.publish(binding(), target());
    await h.cards.handleAction(
      "bot",
      cardAction({ value: findBehaviorValue(h.sent[0].card, "positive") }),
    );
    const value = findVoiceValue(h.sent[0].card);
    for (const operation of ["generate", "generate", "query", "cancel"]) {
      const result = await h.cards.handleVoiceAction(
        "bot",
        cardAction({ value: { ...value, operation } }),
      );
      expect(result.toast.type).toBe("success");
      expect(JSON.stringify(result.card?.data)).toContain("已选择：满意");
      expect(JSON.stringify(result.card?.data)).toContain("已生成朗读摘要");
    }
    expect(h.publishVoice).toHaveBeenCalledTimes(2);
  });

  it("rejects changed token, authorization, carrier, bot and expired nonce before read/cancel", async () => {
    const h = harness({ now: () => 1000, voiceJob: fact("summarizing") });
    await h.cards.publish(binding(), target());
    const value = findVoiceValue(h.sent[0].card);
    await h.cards.handleVoiceAction(
      "other",
      cardAction({ value: { ...value, operation: "cancel" } }),
    );
    await h.cards.handleVoiceAction(
      "bot",
      cardAction({ value: { ...value, carrierId: "other", operation: "query" } }),
    );
    h.setAuthorized(false);
    await h.cards.handleVoiceAction(
      "bot",
      cardAction({ value: { ...value, operation: "cancel" } }),
    );
    h.setToken("changed");
    await h.cards.handleVoiceAction("bot", cardAction({ value: { ...value, operation: "query" } }));
    expect(h.getVoiceJob).not.toHaveBeenCalled();
    expect(h.cancelVoice).not.toHaveBeenCalled();
    expect(h.publishVoice).not.toHaveBeenCalled();
  });
  it("rejects a withdrawn canonical answer before sensitive job access", async () => {
    const h = harness({ now: () => 1000, voiceJob: fact("summarizing") });
    await h.cards.publish(binding(), target());
    const value = findVoiceValue(h.sent[0].card);
    vi.spyOn(h.evaluationService, "get").mockReturnValue(null);
    for (const operation of ["generate", "query", "cancel"]) {
      const result = await h.cards.handleVoiceAction(
        "bot",
        cardAction({ value: { ...value, operation } }),
      );
      expect(result.toast.type).toBe("error");
    }
    expect(h.getVoiceJob).not.toHaveBeenCalled();
    expect(h.cancelVoice).not.toHaveBeenCalled();
    expect(h.publishVoice).not.toHaveBeenCalled();
  });
  it("ignores injected card execution settings and freezes the original answer and official operator", async () => {
    const h = harness({ now: () => 1000, voiceJob: fact("summarizing") });
    await h.cards.publish(binding(), target());
    const value = {
      ...findVoiceValue(h.sent[0].card),
      answer: "forged",
      actionId: "forged",
      principal: "forged",
      system: "forged",
      model: "forged",
      tools: ["unsafe"],
      settings: { command: ["unsafe"] },
    };
    const response = await h.cards.handleVoiceAction(
      "bot",
      cardAction({ value, userUnionId: "on-union" }),
    );
    expect(response.toast.type).toBe("info");
    expect(h.publishVoice).toHaveBeenCalledExactlyOnceWith(
      binding(),
      "final answer text",
      "voice:agent:invocation:turn",
      "invocation",
      { principal: "on-union", openId: "ou-user", unionId: "on-union" },
      601_000,
    );
  });
});

function findBehaviorValue(card: Record<string, unknown>, rating: string): Record<string, unknown> {
  const found: Record<string, unknown>[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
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
        if ((value as Record<string, unknown>)["rating"] === rating)
          found.push(value as Record<string, unknown>);
      }
    }
    for (const child of Object.values(record)) walk(child);
  };
  walk(card);
  return found.find((value) => value.operation === "submit") ?? found[0]!;
}

function findVoiceValue(card: Record<string, unknown>): Record<string, unknown> {
  const found: Record<string, unknown>[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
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
        if ((value as Record<string, unknown>)["kind"] === "paseo_voice")
          found.push(value as Record<string, unknown>);
      }
    }
    for (const child of Object.values(record)) walk(child);
  };
  walk(card);
  return found[0]!;
}

describe("LarkAnswerEvaluationCards", () => {
  function blockLedger(filePath: string) {
    const disk = readFileSync(filePath);
    const preserved = path.join(path.dirname(filePath), "preserved-answers.json");
    renameSync(filePath, preserved);
    try {
      mkdirSync(filePath, { mode: 0o700 });
    } catch (error) {
      renameSync(preserved, filePath);
      throw error;
    }
    let blocked = true;
    return {
      disk,
      preserved,
      restore: () => {
        if (!blocked) return;
        rmdirSync(filePath);
        renameSync(preserved, filePath);
        blocked = false;
      },
    };
  }

  it("retries the same nonce after a physical evaluation commit failure without duplicate commits", async () => {
    let now = 1000;
    const filePath = path.join(path.dirname(storePath()), "answers.json");
    const h = harness({ filePath, now: () => now });
    let blocked: ReturnType<typeof blockLedger> | undefined;
    try {
      await h.cards.publish(binding(), target());
      const value = findBehaviorValue(h.sent[0]!.card, "positive");
      const action = cardAction({ userUnionId: "on-union", value });
      const before = h.evaluationService.get(carrierId);
      expect(before).toMatchObject({
        rating: null,
        operatorId: null,
        revision: 0,
        updatedAt: 1000,
      });
      blocked = blockLedger(filePath);
      now = 2000;
      expect(await h.cards.handleAction("bot", action)).toMatchObject({
        toast: { type: "error", content: "评价提交失败，请稍后重试" },
      });
      expect(h.evaluationService.get(carrierId)).toEqual(before);
      expect(h.evaluationService.list()).toEqual([before]);
      expect(statSync(filePath).isDirectory()).toBe(true);
      expect(readFileSync(blocked.preserved)).toEqual(blocked.disk);
      blocked.restore();
      expect(readFileSync(filePath)).toEqual(blocked.disk);
      now = 3000;
      expect(await h.cards.handleAction("bot", action)).toMatchObject({
        toast: { type: "success", content: "感谢你的反馈" },
      });
      const committed = h.evaluationService.get(carrierId);
      expect(committed).toMatchObject({
        rating: "positive",
        operatorId: "on-union",
        revision: 1,
        updatedAt: 3000,
      });
      const committedDisk = readFileSync(filePath);
      expect(JSON.parse(committedDisk.toString()).records).toEqual([committed]);
      expect(statSync(filePath).mode & 0o777).toBe(0o600);
      const restarted = new LarkAnswerEvaluationService({ filePath, now: () => now });
      expect(restarted.get(carrierId)).toEqual(committed);
      expect(readFileSync(filePath)).toEqual(committedDisk);
      for (const duplicate of [action, cardAction({ value: { ...value, rating: "negative" } })]) {
        expect(await h.cards.handleAction("bot", duplicate)).toEqual({
          toast: { type: "error", content: "已提交过评价" },
        });
        expect(h.evaluationService.get(carrierId)).toEqual(committed);
        expect(readFileSync(filePath)).toEqual(committedDisk);
      }
      expect(h.sent).toHaveLength(1);
      expect(h.publishVoice).not.toHaveBeenCalled();
    } finally {
      blocked?.restore();
      h.cards.close();
      rmSync(path.dirname(filePath), { recursive: true, force: true });
    }
  });

  it("does not extend the original nonce expiry after a physical evaluation commit failure", async () => {
    let now = 1000;
    const filePath = path.join(path.dirname(storePath()), "answers.json");
    const h = harness({ filePath, now: () => now });
    let blocked: ReturnType<typeof blockLedger> | undefined;
    try {
      await h.cards.publish(binding(), target());
      const action = cardAction({ value: findBehaviorValue(h.sent[0]!.card, "positive") });
      const before = h.evaluationService.get(carrierId);
      blocked = blockLedger(filePath);
      now = 600_999;
      expect(await h.cards.handleAction("bot", action)).toEqual({
        toast: { type: "error", content: "评价提交失败，请稍后重试" },
      });
      expect(h.evaluationService.get(carrierId)).toEqual(before);
      expect(readFileSync(blocked.preserved)).toEqual(blocked.disk);
      blocked.restore();
      now = 601_000;
      expect(await h.cards.handleAction("bot", action)).toEqual({
        toast: { type: "error", content: "评价已过期或不可用" },
      });
      expect(h.evaluationService.get(carrierId)).toEqual(before);
      expect(readFileSync(filePath)).toEqual(blocked.disk);
      expect(h.sent).toHaveLength(1);
      expect(h.publishVoice).not.toHaveBeenCalled();
    } finally {
      blocked?.restore();
      h.cards.close();
      rmSync(path.dirname(filePath), { recursive: true, force: true });
    }
  });

  it("does not restore revoked authorization after a physical evaluation commit failure", async () => {
    const filePath = path.join(path.dirname(storePath()), "answers.json");
    const h = harness({ filePath, now: () => 1000 });
    let blocked: ReturnType<typeof blockLedger> | undefined;
    try {
      await h.cards.publish(binding(), target());
      const action = cardAction({ value: findBehaviorValue(h.sent[0]!.card, "positive") });
      const before = h.evaluationService.get(carrierId);
      blocked = blockLedger(filePath);
      expect(await h.cards.handleAction("bot", action)).toEqual({
        toast: { type: "error", content: "评价提交失败，请稍后重试" },
      });
      expect(h.evaluationService.get(carrierId)).toEqual(before);
      expect(readFileSync(blocked.preserved)).toEqual(blocked.disk);
      h.setAuthorized(false);
      blocked.restore();
      expect(await h.cards.handleAction("bot", action)).toEqual({
        toast: { type: "error", content: "评价已过期或不可用" },
      });
      expect(h.evaluationService.get(carrierId)).toEqual(before);
      expect(readFileSync(filePath)).toEqual(blocked.disk);
      expect(h.sent).toHaveLength(1);
      expect(h.publishVoice).not.toHaveBeenCalled();
    } finally {
      blocked?.restore();
      h.cards.close();
      rmSync(path.dirname(filePath), { recursive: true, force: true });
    }
  });

  it("does not retain a failed canonical card registration and can republish with real callbacks", async () => {
    const h = harness({
      now: () => 1000,
      voiceJob: deliveredVoiceJob({
        principal: "ou-user",
        openId: "ou-user",
        unionId: null,
      }),
    });
    mkdirSync(h.filePath, { mode: 0o700 });
    await expect(h.cards.publish(binding(), target())).rejects.toThrow();
    expect(h.sent).toEqual([]);
    expect(h.publishVoice).not.toHaveBeenCalled();
    expect(h.evaluationService.get(carrierId)).toBeNull();
    rmSync(h.filePath, { recursive: true });
    await h.cards.publish(binding(), target());
    const first = h.evaluationService.get(carrierId)!;
    expect(
      (
        await h.cards.handleAction(
          "bot",
          cardAction({
            value: findBehaviorValue(h.sent[0].card, "positive"),
          }),
        )
      ).toast.type,
    ).toBe("success");
    expect(
      (
        await h.cards.handleVoiceAction(
          "bot",
          cardAction({
            value: findVoiceValue(h.sent[0].card),
          }),
        )
      ).toast.type,
    ).toBe("success");
    expect(h.evaluationService.get(carrierId)?.policySnapshot).toEqual(first.policySnapshot);
    expect(h.publishVoice).toHaveBeenCalledOnce();
  });

  it("publishes a neutral binding and records a positive rating end-to-end", async () => {
    const h = harness();
    await h.cards.publish(binding(), target());
    const record = h.evaluationService.get(carrierId);
    expect(record).toMatchObject({ rating: null, sessionId: "lark:chat", revision: 0 });
    expect(h.sent).toHaveLength(1);
    const value = findBehaviorValue(h.sent[0]!.card, "positive");
    const result = await h.cards.handleAction(
      "bot",
      cardAction({ userUnionId: "on-union", value }),
    );
    expect(result).toMatchObject({ toast: { type: "success", content: "感谢你的反馈" } });
    expect(h.evaluationService.get(carrierId)).toMatchObject({
      rating: "positive",
      operatorId: "on-union",
      revision: 1,
    });
  });

  it("prefers the trusted union id over the open id as operator", async () => {
    const h = harness();
    await h.cards.publish(binding(), target());
    const value = findBehaviorValue(h.sent[0]!.card, "progress");
    await h.cards.handleAction(
      "bot",
      cardAction({ userUnionId: "on-union", userOpenId: "ou-user", value }),
    );
    expect(h.evaluationService.get(carrierId)).toMatchObject({
      rating: "progress",
      operatorId: "on-union",
    });
  });

  it("falls back to the open id when no union id is present", async () => {
    const h = harness();
    await h.cards.publish(binding(), target());
    const value = findBehaviorValue(h.sent[0]!.card, "positive");
    await h.cards.handleAction("bot", cardAction({ userUnionId: null, value }));
    expect(h.evaluationService.get(carrierId)).toMatchObject({ operatorId: "ou-user" });
  });

  it("collects negative reason and comment from the submitted form", async () => {
    const h = harness();
    await h.cards.publish(binding(), target());
    const opened = await h.cards.handleAction(
      "bot",
      cardAction({ value: findBehaviorValue(h.sent[0]!.card, "negative") }),
    );
    expect(opened).toHaveProperty("card");
    const value = findBehaviorValue(opened.card!.data, "negative");
    const result = await h.cards.handleAction(
      "bot",
      cardAction({ value, formValue: { reason: "答非所问", comment: "请重新回答" } }),
    );
    expect(result).toMatchObject({ toast: { type: "success", content: "感谢你的反馈" } });
    expect(h.evaluationService.get(carrierId)).toMatchObject({
      rating: "negative",
      operatorId: "ou-user",
      reason: "答非所问",
      comment: "请重新回答",
    });
  });

  it("opens a valid Card 2 form without committing a negative rating", async () => {
    const h = harness();
    await h.cards.publish(binding(), target());
    expect(JSON.stringify(h.sent[0].card)).not.toContain('"tag":"form"');
    const opened = await h.cards.handleAction(
      "bot",
      cardAction({ value: findBehaviorValue(h.sent[0].card, "negative") }),
    );
    expect(h.evaluationService.get(carrierId)?.rating).toBeNull();
    const body = opened.card!.data["body"] as Record<string, unknown>;
    const elements = body["elements"] as Array<Record<string, unknown>>;
    const form = elements.find((element) => element["tag"] === "form");
    expect(form).toBeTruthy();
    const fields = form!["elements"] as Array<Record<string, unknown>>;
    expect(fields.map((field) => field["name"])).toEqual(["reason", "comment", "submit"]);
    expect(fields[1]).toMatchObject({ tag: "input", input_type: "multiline_text", width: "fill" });
    const negative = fields.find((field) => field["form_action_type"] === "submit");
    const value = (negative!["behaviors"] as Array<Record<string, unknown>>)[0]!["value"] as {
      rating: string;
    };
    expect(value.rating).toBe("negative");
  });

  it("persists confirmed card delivery, summary and deadline independently of a rating", async () => {
    const h = harness({ now: () => 1000 });
    await h.cards.publish(binding(), target());
    const persisted = JSON.parse(readFileSync(h.filePath, "utf8")).records[0];
    expect(persisted.policySnapshot).toMatchObject({
      larkAnswerPreview: "final answer text",
      larkEvaluationCard: {
        status: "sent",
        messageId: "card-msg",
        expiresAt: 601000,
        updatedAt: 1000,
      },
    });
    expect(persisted.rating).toBeNull();
    expect(persisted.revision).toBe(0);
  });

  it.each([
    [
      new LarkApiError("permission denied", { code: 99991679, logId: null, retryAfterMs: null }),
      "failed",
    ],
    [new Error("network timeout with private content"), "unknown"],
    [new LarkApiError("internal", { code: 2200, logId: null, retryAfterMs: null }), "unknown"],
    [
      new LarkApiError("unrecognized", { code: 123456, logId: null, retryAfterMs: null }),
      "unknown",
    ],
    [new LarkApiError("invalid card", { code: 230099, logId: null, retryAfterMs: null }), "failed"],
  ])(
    "records safe delivery failure without mistaking uncertainty for rejection",
    async (error, status) => {
      const h = harness({ sendError: error });
      await expect(h.cards.publish(binding(), target())).rejects.toBe(error);
      const metadata = h.evaluationService.get(carrierId)?.policySnapshot.larkEvaluationCard;
      expect(metadata).toMatchObject({ status, messageId: null });
      expect(readFileSync(h.filePath, "utf8")).not.toContain("private content");
      if (status === "unknown") {
        await h.cards.publish(binding(), target());
        expect(h.sent).toHaveLength(1);
      }
    },
  );

  it("returns a confirmation card with no rating buttons after committing feedback", async () => {
    const h = harness();
    await h.cards.publish(binding(), target());
    const response = await h.cards.handleAction(
      "bot",
      cardAction({ value: findBehaviorValue(h.sent[0].card, "positive") }),
    );
    expect(response.card?.type).toBe("raw");
    expect(JSON.stringify(response.card?.data)).toContain("已选择：满意");
    expect(JSON.stringify(response.card?.data)).not.toContain('"kind":"paseo_answer"');
    expect(JSON.stringify(response.card?.data)).toContain('"kind":"paseo_voice"');
  });

  it("shows a delivered card as unavailable after the bot connection closes", async () => {
    const h = harness();
    await h.cards.publish(binding(), target());
    h.cards.closeBot("bot");
    expect(h.cards.listEvaluations()[0].policySnapshot.larkEvaluationCard).toMatchObject({
      status: "unavailable",
      messageId: "card-msg",
    });
    expect(h.evaluationService.get(carrierId)?.policySnapshot.larkEvaluationCard).toMatchObject({
      status: "sent",
    });
  });

  it("rejects an unknown nonce", async () => {
    const h = harness();
    await h.cards.publish(binding(), target());
    const result = await h.cards.handleAction(
      "bot",
      cardAction({
        value: { kind: "paseo_answer", nonce: "missing", carrierId, rating: "positive" },
      }),
    );
    expect(result).toEqual({ toast: { type: "error", content: "评价已过期或不可用" } });
  });

  it("rejects an expired evaluation", async () => {
    let now = 1000;
    const h = harness({ now: () => now });
    await h.cards.publish(binding(), target());
    now = 1000 + 11 * 60_000;
    const value = findBehaviorValue(h.sent[0]!.card, "positive");
    const result = await h.cards.handleAction("bot", cardAction({ value }));
    expect(result).toEqual({ toast: { type: "error", content: "评价已过期或不可用" } });
  });

  it("rejects a callback from a different conversation", async () => {
    const h = harness();
    await h.cards.publish(binding(), target());
    const value = findBehaviorValue(h.sent[0]!.card, "positive");
    const result = await h.cards.handleAction("bot", cardAction({ userOpenId: "ou-other", value }));
    expect(result).toEqual({ toast: { type: "error", content: "评价不属于当前会话" } });
  });

  it("ignores repeated clicks without bumping the revision", async () => {
    const h = harness();
    await h.cards.publish(binding(), target());
    const value = findBehaviorValue(h.sent[0]!.card, "positive");
    const first = await h.cards.handleAction("bot", cardAction({ userUnionId: "on-union", value }));
    expect(first).toMatchObject({ toast: { type: "success", content: "感谢你的反馈" } });
    const second = await h.cards.handleAction(
      "bot",
      cardAction({ userUnionId: "on-union", value }),
    );
    expect(second).toEqual({ toast: { type: "error", content: "已提交过评价" } });
    expect(h.evaluationService.get(carrierId)?.revision).toBe(1);
  });

  it("deduplicates repeated publishes for the same carrier", async () => {
    const h = harness();
    await h.cards.publish(binding(), target());
    await h.cards.publish(binding(), target());
    expect(h.sent).toHaveLength(1);
    expect(h.evaluationService.list()).toHaveLength(1);
  });

  it("registers the first voice deadline without an active card token", async () => {
    const h = harness({ token: undefined });
    await h.cards.publish(binding(), target());
    expect(h.sent).toHaveLength(0);
    expect(h.evaluationService.list()).toHaveLength(1);
    expect(h.evaluationService.list()[0].policySnapshot.larkVoiceExpiresAt).toEqual(
      expect.any(Number),
    );
  });

  it("skips publishing when the binding is no longer authorized", async () => {
    const h = harness({ authorized: false });
    await h.cards.publish(binding(), target());
    expect(h.sent).toHaveLength(0);
    expect(h.evaluationService.list()).toHaveLength(0);
  });

  it("renders default voice buttons with the paseo_voice callback value", async () => {
    const h = harness();
    await h.cards.publish(binding(), target());
    const json = JSON.stringify(h.sent[0]!.card);
    expect(json).toContain("生成朗读摘要");
    expect(json).toContain("查询语音状态");
    expect(json).toContain("取消语音任务");
    const value = findVoiceValue(h.sent[0]!.card);
    expect(value).toMatchObject({ kind: "paseo_voice", carrierId, operation: "generate" });
  });

  it("routes a voice click through publishVoice and returns a success toast", async () => {
    const h = harness({
      now: () => 1000,
      voiceJob: deliveredVoiceJob({
        principal: "on-union",
        unionId: "on-union",
        openId: "ou-user",
      }),
    });
    await h.cards.publish(binding(), target());
    const value = findVoiceValue(h.sent[0]!.card);
    const result = await h.cards.handleVoiceAction(
      "bot",
      cardAction({ userUnionId: "on-union", value }),
    );
    expect(result).toMatchObject({ toast: { type: "success", content: "已生成朗读摘要" } });
    expect(h.publishVoice).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ botId: "bot", agentId: "agent" }),
      "final answer text",
      "voice:agent:invocation:turn",
      "invocation",
      { principal: "on-union", unionId: "on-union", openId: "ou-user" },
      expect.any(Number),
    );
  });

  it("does not manufacture an expiry for a legacy evaluation or trust a button expiry", async () => {
    const h = harness();
    const b = binding();
    const a = target();
    h.evaluationService.registerAnswer({
      agentId: a.agentId,
      sessionId: "lark:chat",
      invocationId: a.invocationId,
      turnId: a.turnId,
      source: { botId: b.botId, appId: b.appId, chatId: b.chatId, messageId: b.sourceMessageId! },
      delivery: a.delivery,
      carrierId: a.carrierId,
      policySnapshot: {},
    });
    await h.cards.publish(b, a);
    const value = { ...findVoiceValue(h.sent[0].card), expiresAt: Date.now() + 60_000 };
    expect(await h.cards.handleVoiceAction("bot", cardAction({ value }))).toMatchObject({
      toast: { type: "error" },
    });
    expect(h.publishVoice).not.toHaveBeenCalled();
    expect(h.evaluationService.get(carrierId)?.policySnapshot).not.toHaveProperty(
      "larkVoiceExpiresAt",
    );
  });

  it("does not extend the original voice action expiry when an answer card is republished", async () => {
    let now = 1000;
    const h = harness({ now: () => now });
    await h.cards.publish(binding(), target());
    const first = findVoiceValue(h.sent[0]!.card);
    await h.cards.handleVoiceAction("bot", cardAction({ value: first }));
    expect(h.publishVoice).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      601000,
    );
    h.publishVoice.mockClear();
    now = 601001;
    await h.cards.publish(binding(), target());
    const renewed = findVoiceValue(h.sent[1]!.card);
    expect(await h.cards.handleVoiceAction("bot", cardAction({ value: renewed }))).toMatchObject({
      toast: { type: "error" },
    });
    expect(h.publishVoice).not.toHaveBeenCalled();
  });

  it("falls back to the open id as operator when no union id is present", async () => {
    const h = harness({
      now: () => 1000,
      voiceJob: deliveredVoiceJob({ principal: "ou-user", unionId: null, openId: "ou-user" }),
    });
    await h.cards.publish(binding(), target());
    const value = findVoiceValue(h.sent[0]!.card);
    const result = await h.cards.handleVoiceAction("bot", cardAction({ userUnionId: null, value }));
    expect(result).toMatchObject({ toast: { type: "success", content: "已生成朗读摘要" } });
    expect(h.publishVoice).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      "final answer text",
      "voice:agent:invocation:turn",
      "invocation",
      { principal: "ou-user", unionId: null, openId: "ou-user" },
      expect.any(Number),
    );
  });

  it("rejects a non-voice kind with an error toast", async () => {
    const h = harness();
    await h.cards.publish(binding(), target());
    const result = await h.cards.handleVoiceAction(
      "bot",
      cardAction({
        value: { kind: "paseo_answer", nonce: "missing", carrierId, rating: "positive" },
      }),
    );
    expect(result).toEqual({ toast: { type: "error", content: "语音总结已过期或不可用" } });
    expect(h.publishVoice).not.toHaveBeenCalled();
  });

  it("rejects an unknown nonce with an error toast", async () => {
    const h = harness();
    await h.cards.publish(binding(), target());
    const result = await h.cards.handleVoiceAction(
      "bot",
      cardAction({ value: { kind: "paseo_voice", nonce: "missing", carrierId } }),
    );
    expect(result).toEqual({ toast: { type: "error", content: "语音总结已过期或不可用" } });
    expect(h.publishVoice).not.toHaveBeenCalled();
  });

  it("rejects a voice action without a trusted operator identity", async () => {
    const h = harness();
    await h.cards.publish(binding({ userOpenId: "" }), target());
    const value = findVoiceValue(h.sent[0]!.card);
    const result = await h.cards.handleVoiceAction(
      "bot",
      cardAction({ userUnionId: null, userOpenId: "", value }),
    );
    expect(result).toEqual({ toast: { type: "error", content: "无法确认操作者身份" } });
    expect(h.publishVoice).not.toHaveBeenCalled();
  });
});

describe("Scheduled result notification cards", () => {
  const botConfig = {
    enabled: true,
    appId: "app",
    appSecret: "s",
    encryptKey: null,
    verificationToken: null,
    domain: "feishu" as const,
    target: {
      kind: "workspace" as const,
      provider: null,
      model: null,
      cwd: null,
      workspaceId: null,
    },
    substitute: { enabled: false, openId: null, name: null },
  };
  function scheduledTarget(overrides: Record<string, unknown> = {}) {
    return {
      scheduleId: "s1",
      runId: "r1",
      agentId: "agent-1" as string | null,
      botId: "bot",
      appId: "app",
      chatId: "chat",
      text: "定时结果：巡检完成",
      actions: [
        { id: "ok", type: "rating" as const, rating: "positive" as const, label: "满意" },
        { id: "docs", type: "link" as const, label: "查看文档", url: "https://example.com/docs" },
        {
          id: "voice",
          type: "voice" as const,
          operation: "generate" as const,
          label: "生成朗读摘要",
        },
      ],
      config: botConfig,
      ...overrides,
    };
  }
  function callbackValue(card: Record<string, unknown>) {
    const found: { kind?: string; nonce?: string; carrierId?: string } = {};
    const walk = (value: unknown) => {
      if (!value || typeof value !== "object") return;
      if (
        "kind" in value &&
        (value as { kind?: string }).kind === "paseo_answer" &&
        "nonce" in value
      ) {
        Object.assign(found, value);
        return;
      }
      for (const child of Object.values(value)) walk(child);
    };
    walk(card);
    return found;
  }
  it("binds rating and snapshot to schedule/run without requiring an initiating user", async () => {
    const h = harness();
    const sent: Record<string, unknown>[] = [];
    const sendCard = vi.fn(async (card: Record<string, unknown>) => {
      sent.push(card);
      return { messageId: "sched-msg", threadId: null };
    });
    await expect(h.cards.publishScheduled(scheduledTarget(), sendCard)).resolves.toEqual({
      messageId: "sched-msg",
    });
    expect(sendCard).toHaveBeenCalledTimes(1);
    const json = JSON.stringify(sent[0]);
    expect(json).toContain("定时结果：巡检完成");
    expect(json).toContain("[查看文档](https://example.com/docs)");
    expect(json).not.toContain("paseo_voice");
    expect(json).not.toContain("只有发起人");
    const value = callbackValue(sent[0]!);
    expect(value.carrierId).toBe("schedule:s1:r1");
    // 目标会话不匹配时拒绝。
    expect(
      await h.cards.handleAction(
        "bot",
        cardAction({
          chatId: "other",
          messageId: "sched-msg",
          value: { ...value, kind: "paseo_answer", rating: "positive" },
        }),
      ),
    ).toMatchObject({ toast: { type: "error" } });
    // 定时通知没有发起人，允许目标会话内的其他操作者评价，并记录官方身份。
    expect(
      await h.cards.handleAction(
        "bot",
        cardAction({
          userOpenId: "ou-other",
          messageId: "sched-msg",
          value: { ...value, kind: "paseo_answer", rating: "positive" },
        }),
      ),
    ).toMatchObject({ toast: { type: "success" } });
    expect(h.evaluationService.get("schedule:s1:r1")).toMatchObject({
      agentId: "agent-1",
      schedule: { scheduleId: "s1", runId: "r1", agentId: "agent-1" },
      source: { botId: "bot", appId: "app", chatId: "chat", messageId: "" },
      rating: "positive",
      operatorId: "ou-other",
    });
    // 重复回调保持一次性。
    expect(
      await h.cards.handleAction(
        "bot",
        cardAction({
          userOpenId: "ou-other",
          messageId: "sched-msg",
          value: { ...value, kind: "paseo_answer", rating: "positive" },
        }),
      ),
    ).toMatchObject({ toast: { type: "error" } });
  });

  it("keeps run snapshots isolated and refuses to resend an unknown scheduled card", async () => {
    const h = harness();
    const first: Record<string, unknown>[] = [];
    await h.cards.publishScheduled(scheduledTarget({ runId: "r1" }), async (card) => {
      first.push(card);
      return { messageId: "msg-1", threadId: null };
    });
    const second: Record<string, unknown>[] = [];
    await h.cards.publishScheduled(
      scheduledTarget({
        runId: "r2",
        agentId: null,
        actions: [
          { id: "bad", type: "rating" as const, rating: "negative" as const, label: "不满意" },
        ],
      }),
      async (card) => {
        second.push(card);
        return { messageId: "msg-2", threadId: null };
      },
    );
    const firstValue = callbackValue(first[0]!);
    // 后续运行修改按钮不影响旧卡片：旧卡片只有满意按钮，新卡片不提供满意按钮。
    expect(
      await h.cards.handleAction(
        "bot",
        cardAction({
          messageId: "msg-1",
          value: { ...firstValue, kind: "paseo_answer", rating: "negative" },
        }),
      ),
    ).toMatchObject({ toast: { type: "error" } });
    const secondValue = callbackValue(second[0]!);
    expect(
      await h.cards.handleAction(
        "bot",
        cardAction({
          messageId: "msg-1",
          value: { ...secondValue, kind: "paseo_answer", rating: "negative" },
        }),
      ),
    ).toMatchObject({ toast: { type: "error" } });
    expect(h.evaluationService.get("schedule:s1:r2")?.schedule).toMatchObject({
      scheduleId: "s1",
      runId: "r2",
      agentId: null,
    });

    const sendAttempt = vi.fn(async () => {
      throw new Error("socket hang up");
    });
    await expect(
      h.cards.publishScheduled(scheduledTarget({ runId: "r3" }), sendAttempt),
    ).rejects.toThrow("socket hang up");
    const retry = vi.fn(async () => ({ messageId: "msg-3", threadId: null }));
    await expect(h.cards.publishScheduled(scheduledTarget({ runId: "r3" }), retry)).rejects.toThrow(
      "unknown",
    );
    expect(sendAttempt).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
  });
});
