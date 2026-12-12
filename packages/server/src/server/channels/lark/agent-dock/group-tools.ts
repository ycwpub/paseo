import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { capabilityKey } from "./ledger.js";

export interface LarkGroupToolBinding {
  invocationId: string;
  agentId: string;
  botId: string;
  appId: string;
  chatId: string;
  scope: "topic" | "chat" | "unresolved";
  threadId: string | null;
  rootMessageId: string | null;
  enabled: boolean;
  allowSend: boolean;
}
export interface LarkGroupToolMessage {
  messageId: string;
  chatId: string;
  threadId?: string | null;
  rootMessageId?: string | null;
  createdAt: number;
  text: string;
}
export interface LarkGroupToolPage {
  items: LarkGroupToolMessage[];
  nextCursor: string | null;
}
export interface LarkGroupToolHost {
  /** Must use readLarkInvocationContext and the existing agent local identity credential, never caller-provided bot/chat ids. */
  resolve(agentId: string, invocationId: string): Promise<LarkGroupToolBinding>;
  members(
    binding: LarkGroupToolBinding,
  ): Promise<{ id: string; kind: "user" | "bot"; name?: string }[]>;
  peers(
    binding: LarkGroupToolBinding,
  ): Promise<{ memberId: string; appId: string; name?: string }[]>;
  history(
    binding: LarkGroupToolBinding,
    query: { limit?: number; cursor?: string },
  ): Promise<LarkGroupToolPage>;
  message(binding: LarkGroupToolBinding, messageId: string): Promise<LarkGroupToolMessage | null>;
  /** Must route through LarkDeliveryService with the binding's original authority. */
  deliver(
    binding: LarkGroupToolBinding,
    input: { text: string; deliveryId: string; replyMessageId?: string },
  ): Promise<{ messageId: string }>;
}
const HistoryQuery = z
  .object({
    limit: z.number().int().min(1).max(50).optional(),
    cursor: z.string().max(8192).optional(),
  })
  .strict();
const SendQuery = z
  .object({ text: z.string().min(1).max(16000), requestId: z.string().min(1).max(256) })
  .strict();
const ReplyQuery = SendQuery.extend({ messageId: z.string().min(1).max(256) });
export class LarkSessionGroupTools {
  constructor(private readonly host: LarkGroupToolHost) {}
  private async binding(agentId: string, invocationId: string, sending = false) {
    const binding = await this.host.resolve(agentId, invocationId);
    if (binding.agentId !== agentId || binding.invocationId !== invocationId)
      throw new Error("Lark group tool owner mismatch");
    if (!binding.botId || !binding.appId || !binding.chatId || binding.scope === "unresolved")
      throw new Error("Lark group tool scope unresolved");
    if (!binding.enabled || (sending && !binding.allowSend))
      throw new Error("Lark group tools disabled");
    return binding;
  }
  private async recheck(binding: LarkGroupToolBinding, sending = false) {
    const current = await this.binding(binding.agentId, binding.invocationId, sending);
    if (JSON.stringify(current) !== JSON.stringify(binding))
      throw new Error("Lark group tool authority changed");
  }
  private inScope(binding: LarkGroupToolBinding, message: LarkGroupToolMessage) {
    if (message.chatId !== binding.chatId) return false;
    if (binding.scope === "chat") return true;
    return Boolean(
      (binding.threadId && message.threadId === binding.threadId) ||
      (binding.rootMessageId &&
        (message.messageId === binding.rootMessageId ||
          message.rootMessageId === binding.rootMessageId)),
    );
  }
  async members(agentId: string, invocationId: string) {
    const binding = await this.binding(agentId, invocationId);
    const items = await this.host.members(binding);
    await this.recheck(binding);
    return items;
  }
  async peers(agentId: string, invocationId: string) {
    const binding = await this.binding(agentId, invocationId);
    const [members, peers] = await Promise.all([
      this.host.members(binding),
      this.host.peers(binding),
    ]);
    await this.recheck(binding);
    return peers.filter((peer) =>
      members.some((member) => member.kind === "bot" && member.id === peer.memberId),
    );
  }
  async history(agentId: string, invocationId: string, query: { limit?: number; cursor?: string }) {
    const input = HistoryQuery.parse(query);
    const binding = await this.binding(agentId, invocationId);
    const page = await this.host.history(binding, input);
    await this.recheck(binding);
    if (page.items.some((message) => !this.inScope(binding, message)))
      throw new Error("Lark group history returned messages outside scope");
    return { ...page, items: page.items.slice(0, input.limit ?? 20) };
  }
  async wait(
    agentId: string,
    invocationId: string,
    query: { timeoutMs?: number; limit?: number; cursor?: string; signal?: AbortSignal },
  ) {
    const timeoutMs = z
      .number()
      .int()
      .min(0)
      .max(30000)
      .parse(query.timeoutMs ?? 30000);
    const started = performance.now();
    while (true) {
      query.signal?.throwIfAborted();
      const page = await this.history(agentId, invocationId, {
        limit: query.limit,
        cursor: query.cursor,
      });
      if (page.items.length) return { ...page, timedOut: false };
      const remaining = timeoutMs - (performance.now() - started);
      if (remaining <= 0) return { ...page, timedOut: true };
      await delay(Math.min(1000, remaining), undefined, { signal: query.signal });
    }
  }
  async send(agentId: string, invocationId: string, query: { text: string; requestId: string }) {
    const input = SendQuery.parse(query);
    const binding = await this.binding(agentId, invocationId, true);
    if (binding.scope === "topic")
      throw new Error("Use reply for a topic-bound session; main-stream send is forbidden");
    await this.recheck(binding, true);
    return this.host.deliver(binding, {
      text: input.text,
      deliveryId: `group-tool:${capabilityKey([binding.agentId, binding.invocationId, "send", input.requestId])}`,
    });
  }
  async reply(
    agentId: string,
    invocationId: string,
    query: { messageId: string; text: string; requestId: string },
  ) {
    const input = ReplyQuery.parse(query);
    const binding = await this.binding(agentId, invocationId, true);
    const message = await this.host.message(binding, input.messageId);
    if (!message || message.messageId !== input.messageId || !this.inScope(binding, message))
      throw new Error("Lark reply target outside scope");
    await this.recheck(binding, true);
    return this.host.deliver(binding, {
      text: input.text,
      replyMessageId: input.messageId,
      deliveryId: `group-tool:${capabilityKey([binding.agentId, binding.invocationId, "reply", input.requestId])}`,
    });
  }
}
