import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LarkDispatchCards, type LarkDispatchCardBinding } from "./lark-dispatch-cards.js";
import { LarkDispatchService, type LarkDispatchIntent } from "./lark-dispatch-service.js";
import type { LarkCardAction } from "./lark-transport-types.js";

const directories: string[] = [];
afterEach(() =>
  directories.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })),
);

function storePaths(): { filePath: string; secretPath: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "lark-dispatch-cards-"));
  directories.push(dir);
  return { filePath: path.join(dir, "dispatches.json"), secretPath: path.join(dir, "secret") };
}

function binding(overrides: Partial<LarkDispatchCardBinding> = {}): LarkDispatchCardBinding {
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

function intent(overrides: Partial<LarkDispatchIntent> = {}): LarkDispatchIntent {
  return {
    source: { principal: "union-reporter", sessionId: "session-a", returnAddress: "chat-a" },
    target: { botId: "bot", appId: "app", chatId: "chat", deliveryId: "task-a" },
    taskId: "task-1",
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

function harness(options: { now?: () => number; token?: string; authorized?: boolean } = {}) {
  const dispatchService = new LarkDispatchService(storePaths());
  let token: string | undefined = "token" in options ? options.token : "tok";
  let authorized = options.authorized ?? true;
  const sent: Array<{ card: Record<string, unknown> }> = [];
  const cards = new LarkDispatchCards({
    dispatchService,
    token: () => token,
    isAuthorized: () => authorized,
    send: async (_binding, card) => {
      sent.push({ card: card as Record<string, unknown> });
      return { messageId: "card-msg" };
    },
    now: options.now,
  });
  return {
    dispatchService,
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

function findDispatchValue(card: Record<string, unknown>): Record<string, unknown> {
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
        if ((value as Record<string, unknown>)["kind"] === "paseo_dispatch")
          found.push(value as Record<string, unknown>);
      }
    }
    for (const child of Object.values(record)) walk(child);
  };
  walk(card);
  return found[0]!;
}

describe("LarkDispatchCards", () => {
  it("registers, delivers and returns the reporter capability", async () => {
    const h = harness();
    const result = await h.cards.publish(binding(), intent());
    expect(h.sent).toHaveLength(1);
    expect(result).toMatchObject({
      dispatchId: expect.any(String),
      capability: expect.any(String),
    });
    const record = h.dispatchService.get(result!.dispatchId);
    expect(record).toMatchObject({ status: "delivered", messageId: "card-msg" });
    const value = findDispatchValue(h.sent[0]!.card);
    expect(value["dispatchId"]).toBe(result!.dispatchId);
    expect(value["kind"]).toBe("paseo_dispatch");
  });

  it("is idempotent for a repeated publish of the same task", async () => {
    const h = harness();
    const first = await h.cards.publish(binding(), intent());
    const second = await h.cards.publish(binding(), intent());
    expect(h.sent).toHaveLength(1);
    expect(second).toEqual(first);
    expect(h.dispatchService.listActive()).toHaveLength(1);
  });

  it("records the human confirmation receipt without driving the state machine", async () => {
    const h = harness();
    const result = await h.cards.publish(binding(), intent());
    const value = findDispatchValue(h.sent[0]!.card);
    const toast = await h.cards.handleAction("bot", cardAction({ userUnionId: "on-union", value }));
    expect(toast).toEqual({ toast: { type: "success", content: "已确认处理" } });
    // 卡片确认只做人类回执，不改派单状态：记录仍是 delivered，未进入 accepted/completed。
    expect(h.dispatchService.get(result!.dispatchId)).toMatchObject({ status: "delivered" });
    const repeated = await h.cards.handleAction(
      "bot",
      cardAction({ userUnionId: "on-union", value }),
    );
    expect(repeated).toEqual({ toast: { type: "error", content: "已处理过派单请求" } });
  });

  it("rejects an unknown nonce", async () => {
    const h = harness();
    await h.cards.publish(binding(), intent());
    const toast = await h.cards.handleAction(
      "bot",
      cardAction({
        value: { kind: "paseo_dispatch", nonce: "missing", dispatchId: "x", operation: "confirm" },
      }),
    );
    expect(toast).toEqual({ toast: { type: "error", content: "派单请求已过期或不可用" } });
  });

  it("rejects an expired request", async () => {
    let now = 1000;
    const h = harness({ now: () => now });
    await h.cards.publish(binding(), intent());
    now = 1000 + 11 * 60_000;
    const value = findDispatchValue(h.sent[0]!.card);
    const toast = await h.cards.handleAction("bot", cardAction({ value }));
    expect(toast).toEqual({ toast: { type: "error", content: "派单请求已过期或不可用" } });
  });

  it("rejects a callback from a different bot or chat", async () => {
    const h = harness();
    await h.cards.publish(binding(), intent());
    const value = findDispatchValue(h.sent[0]!.card);
    expect(await h.cards.handleAction("other-bot", cardAction({ value }))).toEqual({
      toast: { type: "error", content: "派单请求不属于当前会话" },
    });
    expect(await h.cards.handleAction("bot", cardAction({ chatId: "other-chat", value }))).toEqual({
      toast: { type: "error", content: "派单请求不属于当前会话" },
    });
  });

  it("cleans up on closeBot", async () => {
    const h = harness();
    await h.cards.publish(binding(), intent());
    h.cards.closeBot("bot");
    const value = findDispatchValue(h.sent[0]!.card);
    expect(await h.cards.handleAction("bot", cardAction({ value }))).toEqual({
      toast: { type: "error", content: "派单请求已过期或不可用" },
    });
  });

  it("cleans up on closeMessage", async () => {
    const h = harness();
    await h.cards.publish(binding(), intent());
    h.cards.closeMessage("bot", "app", "chat", "card-msg");
    const value = findDispatchValue(h.sent[0]!.card);
    expect(await h.cards.handleAction("bot", cardAction({ value }))).toEqual({
      toast: { type: "error", content: "派单请求已过期或不可用" },
    });
  });

  it("cleans up on close", async () => {
    const h = harness();
    await h.cards.publish(binding(), intent());
    h.cards.close();
    const value = findDispatchValue(h.sent[0]!.card);
    expect(await h.cards.handleAction("bot", cardAction({ value }))).toEqual({
      toast: { type: "error", content: "派单请求已过期或不可用" },
    });
  });

  it("skips publishing without an active token", async () => {
    const h = harness({ token: undefined });
    expect(await h.cards.publish(binding(), intent())).toBeNull();
    expect(h.sent).toHaveLength(0);
  });

  it("skips publishing when the binding is no longer authorized", async () => {
    const h = harness({ authorized: false });
    expect(await h.cards.publish(binding(), intent())).toBeNull();
    expect(h.sent).toHaveLength(0);
  });
});
