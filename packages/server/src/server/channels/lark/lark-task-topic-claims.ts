import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { writePrivateFileAtomic } from "../../private-files.js";

const ownerSchema = z.object({
  kind: z.enum(["substitute", "group"]),
  taskId: z.string(),
  accountId: z.string(),
  chatId: z.string(),
  rootId: z.string(),
  messageId: z.string(),
});
export type LarkTopicOwner = z.infer<typeof ownerSchema>;
const snapshotSchema = z.object({
  winners: z.record(z.string(), ownerSchema),
  topics: z.record(z.string(), ownerSchema),
  conflicts: z.record(z.string(), z.array(ownerSchema)).default({}),
  messageConflicts: z.record(z.string(), z.array(ownerSchema)).default({}),
});
const messageKey = (owner: LarkTopicOwner) =>
  JSON.stringify([owner.accountId, owner.chatId, owner.messageId]);
const topicKey = (owner: LarkTopicOwner) =>
  JSON.stringify([owner.accountId, owner.chatId, owner.rootId]);

/** Durable first-winner records; active leases are reconciled against the real task stores. */
export class LarkTaskTopicClaims {
  private state: z.infer<typeof snapshotSchema> = {
    winners: {},
    topics: {},
    conflicts: {},
    messageConflicts: {},
  };
  private tail: Promise<unknown>;
  private readonly ready: Promise<void>;
  readonly filePath: string;
  constructor(
    home: string,
    private readonly recover?: () => LarkTopicOwner[],
    private readonly recoverMessageWinners?: () => LarkTopicOwner[],
  ) {
    this.filePath = path.join(home, "channels", "lark-task-topic-claims.json");
    this.ready = this.load();
    this.tail = this.ready.catch(() => undefined);
  }
  private async load() {
    try {
      this.state = snapshotSchema.parse(JSON.parse(await readFile(this.filePath, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const owners = this.recover?.() ?? [];
    const historical = this.recoverMessageWinners?.() ?? [];
    if (!owners.length && !historical.length) return;
    const next = structuredClone(this.state);
    this.restoreMessageWinners(next, historical);
    const topics = new Map<string, LarkTopicOwner[]>();
    for (const owner of owners) {
      const key = topicKey(owner);
      const occupants = topics.get(key) ?? [];
      if (!occupants.some((item) => item.kind === owner.kind && item.taskId === owner.taskId))
        occupants.push(owner);
      topics.set(key, occupants);
    }
    for (const [key, occupants] of topics) {
      const previous = occupants.flatMap((owner) => {
        const winner = next.winners[messageKey(owner)];
        return winner &&
          !occupants.some((item) => item.kind === winner.kind && item.taskId === winner.taskId)
          ? [winner]
          : [];
      });
      if (occupants.length > 1 || previous.length) {
        next.conflicts[key] = [...occupants, ...previous];
        continue;
      }
      const owner = occupants[0]!;
      next.winners[messageKey(owner)] ??= owner;
      next.topics[key] = owner;
    }
    await this.persist(next);
  }
  private restoreMessageWinners(
    next: z.infer<typeof snapshotSchema>,
    historical: LarkTopicOwner[],
  ) {
    // Interrupted tasks keep message ownership, but no longer hold an active topic lease.
    const messages = new Map<string, LarkTopicOwner[]>();
    for (const owner of historical) {
      const key = messageKey(owner);
      if (next.winners[key]) continue;
      const candidates = messages.get(key) ?? [];
      candidates.push(owner);
      messages.set(key, candidates);
    }
    for (const [key, candidates] of messages) {
      if (candidates.length === 1) next.winners[key] = candidates[0]!;
      else next.messageConflicts[key] = candidates;
    }
  }
  initialize() {
    return this.ready;
  }
  async claim(
    owner: LarkTopicOwner,
    active: (owner: LarkTopicOwner) => boolean,
    unresolved = active,
  ) {
    const operation = this.tail.then(async () => {
      await this.ready;
      const next = structuredClone(this.state);
      const messageConflict = next.messageConflicts[messageKey(owner)];
      if (messageConflict?.length)
        return { allowed: false, winner: messageConflict[0]!, conflict: messageConflict };
      const conflict = next.conflicts[topicKey(owner)];
      if (conflict) {
        const occupants = conflict.filter(unresolved);
        if (occupants.length > 1)
          return { allowed: false, winner: occupants[0]!, conflict: occupants };
        if (occupants.length === 1 && occupants[0]!.taskId !== owner.taskId)
          return { allowed: false, winner: occupants[0]! };
        delete next.conflicts[topicKey(owner)];
      }
      const previous = next.winners[messageKey(owner)];
      if (previous && previous.taskId !== owner.taskId) return { allowed: false, winner: previous };
      const lease = next.topics[topicKey(owner)];
      if (lease && lease.taskId !== owner.taskId && active(lease)) {
        next.winners[messageKey(owner)] ??= lease;
        // oxlint-disable-next-line promise/no-callback-in-promise -- Persist is an awaited atomic write, not a callback API.
        await this.persist(next);
        return { allowed: false, winner: lease };
      }
      next.winners[messageKey(owner)] = owner;
      next.topics[topicKey(owner)] = owner;
      // oxlint-disable-next-line promise/no-callback-in-promise -- Persist is an awaited atomic write, not a callback API.
      await this.persist(next);
      return { allowed: true, winner: owner };
    });
    this.tail = operation.catch(() => undefined);
    return operation;
  }
  owns(owner: LarkTopicOwner) {
    return (
      !this.state.conflicts[topicKey(owner)] &&
      !this.state.messageConflicts[messageKey(owner)] &&
      this.state.winners[messageKey(owner)]?.taskId === owner.taskId &&
      this.state.topics[topicKey(owner)]?.taskId === owner.taskId
    );
  }

  /**
   * 只读查询某个账号/会话/话题当前唯一绑定的任务归属。
   * 话题存在多任务冲突记录时返回 null，避免在歧义话题里错误续聊。
   */
  topicOwner(accountId: string, chatId: string, rootId: string): LarkTopicOwner | null {
    const key = JSON.stringify([accountId, chatId, rootId]);
    if (this.state.conflicts[key]) return null;
    return this.state.topics[key] ?? null;
  }
  private async persist(next: z.infer<typeof snapshotSchema>) {
    await writePrivateFileAtomic(this.filePath, JSON.stringify(next));
    this.state = next;
  }
}
