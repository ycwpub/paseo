import type { LarkQueuedMessage } from "@getpaseo/protocol/messages";

interface QueuedRelay {
  botId: string;
  agentId: string;
  nowIso: string;
  event: { messageId: string; text: string; createTime: number | null };
}

// Project only display data. Relay inputs also contain credentials and routing context.
export function snapshotLarkRelayQueue(
  queues: ReadonlyMap<string, readonly QueuedRelay[]>,
): LarkQueuedMessage[] {
  return Array.from(queues.values()).flatMap((queue) =>
    queue.map((relay) => {
      const createdAt = new Date(relay.event.createTime ?? relay.nowIso);
      return {
        agentId: relay.agentId,
        botId: relay.botId,
        messageId: relay.event.messageId,
        text: relay.event.text,
        createdAt: Number.isFinite(createdAt.getTime()) ? createdAt.toISOString() : relay.nowIso,
      };
    }),
  );
}
