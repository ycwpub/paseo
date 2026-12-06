import type { LarkSubstituteMode } from "@getpaseo/protocol/messages";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { drainTasks } from "../async-storage.js";

interface PendingSubstituteMessage {
  taskId: string;
  timer: ReturnType<typeof setTimeout>;
  latestEvent: NormalizedLarkMessageEvent;
  bufferedEvents: NormalizedLarkMessageEvent[];
}

export interface DebouncedLarkSubstituteMessage {
  latestEvent: NormalizedLarkMessageEvent;
  bufferedEvents: NormalizedLarkMessageEvent[];
}

function getPendingKey(mode: LarkSubstituteMode, event: NormalizedLarkMessageEvent): string {
  if (event.chatType?.toLowerCase() === "p2p") {
    return `${mode.id}:${event.chatId}:private`;
  }
  return `${mode.id}:${event.chatId}:group`;
}

export class LarkSubstituteDebouncer {
  private readonly pending = new Map<string, PendingSubstituteMessage>();
  private readonly executing = new Set<Promise<void>>();

  schedule(
    mode: LarkSubstituteMode,
    event: NormalizedLarkMessageEvent,
    taskId: string,
    handler: (message: DebouncedLarkSubstituteMessage) => Promise<void>,
  ): boolean {
    if (mode.delaySeconds <= 0) return false;
    const key = getPendingKey(mode, event);
    const existing = this.pending.get(key);
    if (existing) clearTimeout(existing.timer);
    const bufferedEvents = existing ? [...existing.bufferedEvents, event] : [event];
    const timer = setTimeout(() => {
      const latest = this.pending.get(key);
      if (!latest) return;
      this.pending.delete(key);
      const execution = Promise.resolve().then(() =>
        handler({
          latestEvent: latest.latestEvent,
          bufferedEvents: latest.bufferedEvents,
        }),
      );
      this.executing.add(execution);
      void execution.then(
        () => this.executing.delete(execution),
        () => undefined,
      );
    }, mode.delaySeconds * 1_000);
    this.pending.set(key, { taskId, timer, latestEvent: event, bufferedEvents });
    return true;
  }

  cancelTask(taskId: string): void {
    for (const [key, pending] of this.pending) {
      if (pending.taskId !== taskId) continue;
      clearTimeout(pending.timer);
      this.pending.delete(key);
    }
  }

  hasTask(taskId: string): boolean {
    return [...this.pending.values()].some((pending) => pending.taskId === taskId);
  }

  cancelMode(modeId: string): void {
    for (const [key, pending] of this.pending) {
      if (!key.startsWith(`${modeId}:`)) continue;
      clearTimeout(pending.timer);
      this.pending.delete(key);
    }
  }

  async settled(): Promise<void> {
    const executions = [...this.executing];
    try {
      await drainTasks(executions);
    } finally {
      for (const execution of executions) this.executing.delete(execution);
    }
  }

  async clear(): Promise<void> {
    for (const pending of this.pending.values()) clearTimeout(pending.timer);
    this.pending.clear();
    await this.settled();
  }
}
