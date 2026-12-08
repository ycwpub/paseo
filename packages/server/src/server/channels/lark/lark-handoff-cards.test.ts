import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  LarkHumanHandoffService,
  type LarkHandoffSnapshot,
  type LarkHandoffTarget,
} from "./lark-human-handoff-service.js";
import { LarkHandoffCards, type LarkHandoffCardBinding } from "./lark-handoff-cards.js";
import type { LarkCardAction } from "./lark-transport-types.js";

const directories: string[] = [];
afterEach(() =>
  directories.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })),
);

function storePath(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "lark-handoff-cards-"));
  directories.push(dir);
  return path.join(dir, "handoffs.json");
}

function binding(overrides: Partial<LarkHandoffCardBinding> = {}): LarkHandoffCardBinding {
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

function snapshot(overrides: Partial<LarkHandoffSnapshot> = {}): LarkHandoffSnapshot {
  return {
    agentId: "agent",
    sessionId: "lark:chat",
    invocationId: "invocation",
    turnId: "turn",
    source: { botId: "bot", appId: "app", chatId: "chat", messageId: "om-source" },
    answerText: "frozen conversation snapshot",
    ...overrides,
  };
}

const oncall: LarkHandoffTarget = { kind: "oncall", url: "https://oncall.example/new" };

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

function harness(options: { now?: () => number; token?: string; authorized?: boolean } = {}) {
  const filePath = storePath();
  const handoffService = new LarkHumanHandoffService({ filePath });
  let token: string | undefined = "token" in options ? options.token : "tok";
  let authorized = options.authorized ?? true;
  const sent: Array<{ card: Record<string, unknown> }> = [];
  const cards = new LarkHandoffCards({
    handoffService,
    token: () => token,
    isAuthorized: () => authorized,
    send: async (_binding, card) => {
      sent.push({ card: card as Record<string, unknown> });
      return { messageId: "card-msg" };
    },
    now: options.now,
  });
  return {
    handoffService,
    cards,
    sent,
    setToken: (value: string | undefined) => {
      token = value;
    },
    setAuthorized: (value: boolean) => {
      authorized = value;
    },
  };
}

function findBehaviorValue(
  card: Record<string, unknown>,
  operation: string,
): Record<string, unknown> {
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
        if ((value as Record<string, unknown>)["operation"] === operation)
          found.push(value as Record<string, unknown>);
      }
    }
    for (const child of Object.values(record)) walk(child);
  };
  walk(card);
  return found[0]!;
}

describe("LarkHandoffCards", () => {
  it("publishes a prepared intent and confirms it end-to-end", async () => {
    const h = harness();
    await h.cards.publish(binding(), snapshot(), oncall);
    expect(h.sent).toHaveLength(1);
    const value = findBehaviorValue(h.sent[0]!.card, "confirm");
    const handoffId = value["handoffId"] as string;
    expect(h.handoffService.get(handoffId)).toMatchObject({ status: "prepared" });
    const result = await h.cards.handleAction(
      "bot",
      cardAction({ userUnionId: "on-union", value }),
    );
    expect(result).toEqual({ toast: { type: "success", content: "已为你转接人工" } });
    expect(h.handoffService.get(handoffId)).toMatchObject({
      status: "confirmed",
      operatorId: "on-union",
    });
  });

  it("prefers the trusted union id over the open id as operator", async () => {
    const h = harness();
    await h.cards.publish(binding(), snapshot(), oncall);
    const value = findBehaviorValue(h.sent[0]!.card, "confirm");
    await h.cards.handleAction(
      "bot",
      cardAction({ userUnionId: "on-union", userOpenId: "ou-user", value }),
    );
    expect(h.handoffService.get(value["handoffId"] as string)).toMatchObject({
      operatorId: "on-union",
    });
  });

  it("falls back to the open id when no union id is present", async () => {
    const h = harness();
    await h.cards.publish(binding(), snapshot(), oncall);
    const value = findBehaviorValue(h.sent[0]!.card, "confirm");
    await h.cards.handleAction("bot", cardAction({ userUnionId: null, value }));
    expect(h.handoffService.get(value["handoffId"] as string)).toMatchObject({
      operatorId: "ou-user",
    });
  });

  it("cancels a prepared intent", async () => {
    const h = harness();
    await h.cards.publish(binding(), snapshot(), oncall);
    const value = findBehaviorValue(h.sent[0]!.card, "cancel");
    const result = await h.cards.handleAction("bot", cardAction({ value }));
    expect(result).toEqual({ toast: { type: "success", content: "已取消转人工" } });
    expect(h.handoffService.get(value["handoffId"] as string)).toMatchObject({
      status: "cancelled",
    });
  });

  it("rejects an unknown nonce", async () => {
    const h = harness();
    await h.cards.publish(binding(), snapshot(), oncall);
    const result = await h.cards.handleAction(
      "bot",
      cardAction({
        value: { kind: "paseo_handoff", nonce: "missing", handoffId: "x", operation: "confirm" },
      }),
    );
    expect(result).toEqual({ toast: { type: "error", content: "转人工请求已过期或不可用" } });
  });

  it("rejects an expired request", async () => {
    let now = 1000;
    const h = harness({ now: () => now });
    await h.cards.publish(binding(), snapshot(), oncall);
    now = 1000 + 11 * 60_000;
    const value = findBehaviorValue(h.sent[0]!.card, "confirm");
    const result = await h.cards.handleAction("bot", cardAction({ value }));
    expect(result).toEqual({ toast: { type: "error", content: "转人工请求已过期或不可用" } });
  });

  it("rejects a callback from a different conversation", async () => {
    const h = harness();
    await h.cards.publish(binding(), snapshot(), oncall);
    const value = findBehaviorValue(h.sent[0]!.card, "confirm");
    const result = await h.cards.handleAction("bot", cardAction({ userOpenId: "ou-other", value }));
    expect(result).toEqual({ toast: { type: "error", content: "转人工请求不属于当前会话" } });
  });

  it("rejects a repeated confirm", async () => {
    const h = harness();
    await h.cards.publish(binding(), snapshot(), oncall);
    const value = findBehaviorValue(h.sent[0]!.card, "confirm");
    const first = await h.cards.handleAction("bot", cardAction({ userUnionId: "on-union", value }));
    expect(first).toEqual({ toast: { type: "success", content: "已为你转接人工" } });
    const second = await h.cards.handleAction(
      "bot",
      cardAction({ userUnionId: "on-union", value }),
    );
    expect(second).toEqual({ toast: { type: "error", content: "已处理过转人工请求" } });
    expect(h.handoffService.get(value["handoffId"] as string)).toMatchObject({
      status: "confirmed",
    });
  });

  it("skips publishing without an active token", async () => {
    const h = harness({ token: undefined });
    await h.cards.publish(binding(), snapshot(), oncall);
    expect(h.sent).toHaveLength(0);
  });

  it("skips publishing when the binding is no longer authorized", async () => {
    const h = harness({ authorized: false });
    await h.cards.publish(binding(), snapshot(), oncall);
    expect(h.sent).toHaveLength(0);
  });
});
