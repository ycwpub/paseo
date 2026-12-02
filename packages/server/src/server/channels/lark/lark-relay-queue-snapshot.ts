import type { LarkQueuedMessage } from "@getpaseo/protocol/messages";

interface QueuedRelay {
  botId: string;
  agentId: string;
  nowIso: string;
  event: { messageId: string; text: string; createTime: number | null };
}

// Project only display data. Relay inputs also contain credentials and routing context.
export function snapshotLarkRelayQueue<T extends QueuedRelay>(
  queues: ReadonlyMap<string, readonly T[]>,
  isEditing: (relay: T) => boolean = () => false,
): LarkQueuedMessage[] {
  return Array.from(queues.values()).flatMap((queue) =>
    queue.map((relay) => {
      const createdAt = new Date(relay.event.createTime ?? relay.nowIso);
      return {
        agentId: relay.agentId,
        botId: relay.botId,
        messageId: relay.event.messageId,
        text: relay.event.text,
        ...(isEditing(relay) ? { editing: true } : {}),
        createdAt: Number.isFinite(createdAt.getTime()) ? createdAt.toISOString() : relay.nowIso,
      };
    }),
  );
}
