import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LarkConversationTransport } from "./lark-conversation-transport.js";
import type { LarkConversationBinding } from "./lark-conversation-transport.js";
import type { LarkDispatchIntent } from "./lark-dispatch-service.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import type {
  LarkCardAction,
  LarkCardActionResult,
  LarkSendMessageInput,
} from "./lark-transport-types.js";

const directories: string[] = [];
afterEach(() =>
  directories.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })),
);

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
const intent: LarkDispatchIntent = {
  source: { principal: "union-reporter", sessionId: "session-a", returnAddress: "chat-a" },
  target: { botId: "bot", appId: "app", chatId: "chat", deliveryId: "task-a" },
  taskId: "task-1",
};

async function harness(options: { withDispatch?: boolean } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "lark-dispatch-transport-"));
  directories.push(dir);
  let onCardAction!: (action: LarkCardAction) => Promise<LarkCardActionResult>;
  const sent: LarkSendMessageInput[] = [];
  const api = {
    startEvents: vi.fn(
      async (
        _config: StoredLarkChannelConfig,
        _handler: unknown,
        cardHandlers?: { onCardAction: (action: LarkCardAction) => Promise<LarkCardActionResult> },
      ) => {
        onCardAction = cardHandlers!.onCardAction;
        return { close: vi.fn() };
      },
    ),
    sendMessage: vi.fn(async (_config: StoredLarkChannelConfig, input: LarkSendMessageInput) => {
      sent.push(input);
      return { messageId: "om-dispatch", threadId: null };
    }),
  };
  const manager = {
    subscribe: vi.fn(() => () => {}),
    getPendingPermissions: () => [],
    respondToPermission: vi.fn(),
    getAgent: () => null,
    tryRunOutOfBand: () => false,
    hasInFlightRun: () => false,
    replaceAgentRun: vi.fn(),
    steerOrReplaceActiveTurn: vi.fn(),
    streamAgent: vi.fn(),
  };
  const transport = await LarkConversationTransport.open({
    adapter: api,
    agentManager: manager,
    logger: pino({ level: "silent" }),
    receiptsPath: path.join(dir, "receipts.json"),
    dispatchesPath: options.withDispatch ? path.join(dir, "dispatches.json") : undefined,
    dispatchSecretPath: options.withDispatch ? path.join(dir, "secret") : undefined,
    resolveBindings: () => [binding],
  });
  return { transport, sent, onCardAction: () => onCardAction };
}

function dispatchValue(input: LarkSendMessageInput): Record<string, unknown> {
  const card = JSON.parse(input.content) as { body: { elements: unknown[] } };
  const walk = (node: unknown): Record<string, unknown> | undefined => {
    if (!node || typeof node !== "object") return undefined;
    if (Array.isArray(node)) {
      for (const child of node) {
        const hit = walk(child);
        if (hit) return hit;
      }
      return undefined;
    }
    const record = node as Record<string, unknown>;
    const behaviors = record["behaviors"];
    if (Array.isArray(behaviors)) {
      for (const behavior of behaviors) {
        if (!behavior || typeof behavior !== "object") continue;
        const value = (behavior as Record<string, unknown>)["value"];
        if (
          value &&
          typeof value === "object" &&
          (value as Record<string, unknown>)["kind"] === "paseo_dispatch"
        )
          return value as Record<string, unknown>;
      }
    }
    for (const child of Object.values(record)) {
      const hit = walk(child);
      if (hit) return hit;
    }
    return undefined;
  };
  return walk(card.body.elements)!;
}

describe("Lark conversation dispatch wiring", () => {
  it("publishes a dispatch card and routes paseo_dispatch to the dispatch handler", async () => {
    const h = await harness({ withDispatch: true });
    // 先启动 bot 事件以建立 botToken，再发布派单任务卡。
    await h.transport.startBotEvents("bot", config, async () => {});
    const result = await h.transport.publishDispatch(binding, intent);
    expect(result).toMatchObject({
      dispatchId: expect.any(String),
      capability: expect.any(String),
    });
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ msgType: "interactive" });
    const value = dispatchValue(h.sent[0]!);
    expect(value["dispatchId"]).toBe(result!.dispatchId);
    const toast = await h.onCardAction()({
      appId: "app",
      chatId: "chat",
      userOpenId: "ou-user",
      messageId: "om-dispatch",
      value,
      formValue: {},
    });
    expect(toast).toEqual({ toast: { type: "success", content: "已确认处理" } });
    await h.transport.close();
  });

  it("returns null and falls through to interactions without dispatch paths", async () => {
    const h = await harness({ withDispatch: false });
    await h.transport.startBotEvents("bot", config, async () => {});
    expect(await h.transport.publishDispatch(binding, intent)).toBeNull();
    expect(h.sent).toHaveLength(0);
    const toast = await h.onCardAction()({
      appId: "app",
      chatId: "chat",
      userOpenId: "ou-user",
      messageId: "om-dispatch",
      value: { kind: "paseo_dispatch", nonce: "nope", dispatchId: "d", operation: "confirm" },
      formValue: {},
    });
    expect(toast.toast.type).toBe("error");
    await h.transport.close();
  });
});
