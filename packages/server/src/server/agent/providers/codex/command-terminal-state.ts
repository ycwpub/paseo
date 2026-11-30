const MAX_RETAINED_COMMANDS = 512;
export const MAX_RETAINED_CODEX_TURN_MAPPINGS = 64;
const COMMAND_COMPLETION_GRACE_MS = 100;

export interface CodexCommandState {
  callId: string;
  threadId: string | null;
  turnId: string | null;
  started: boolean;
  completed: boolean;
  itemCompleted: boolean;
  outputDeltas: string[];
}

export class CodexCommandLedger {
  private readonly states = new Map<string, CodexCommandState>();

  values(): IterableIterator<CodexCommandState> {
    return this.states.values();
  }

  clear(): void {
    this.states.clear();
  }

  attachTurn(threadId: string | null, turnId: string): void {
    // Identification owns earlier unfinished activity even without another command event.
    for (const state of this.states.values()) {
      if (state.threadId === threadId && !state.turnId && !state.completed) {
        this.resolve(state.callId, threadId, turnId, null);
      }
    }
  }

  resolve(
    callId: string | null | undefined,
    threadId: string | null,
    turnId: string | null,
    fallbackTurnId: string | null,
  ): CodexCommandState | null {
    if (!callId) return null;
    // Every turn-less command event needs the same ownership decision before
    // buffering, starting, or completing; the current turn cannot break a tie.
    if (!turnId) {
      const retained = [...this.states.values()].filter(
        (state) => state.threadId === threadId && state.callId === callId,
      );
      if (retained.length > 1) return null;
      if (retained.length === 1 && (retained[0].turnId || retained[0].completed)) {
        return retained[0];
      }
    }
    const resolvedTurnId = turnId ?? fallbackTurnId;
    const key = JSON.stringify([threadId, resolvedTurnId, callId]);
    const existing = this.states.get(key);
    if (existing) return existing;

    // Only unfinished unscoped activity can acquire a turn ID.
    const unscopedKey = JSON.stringify([threadId, null, callId]);
    const unscoped = resolvedTurnId ? this.states.get(unscopedKey) : undefined;
    if (unscoped && !unscoped.completed) {
      this.states.delete(unscopedKey);
      unscoped.turnId = resolvedTurnId;
      this.states.set(key, unscoped);
      return unscoped;
    }
    const state: CodexCommandState = {
      callId,
      threadId,
      turnId: resolvedTurnId,
      started: false,
      completed: false,
      itemCompleted: false,
      outputDeltas: [],
    };
    this.states.set(key, state);
    const oldestKey = this.states.keys().next().value;
    if (this.states.size > MAX_RETAINED_COMMANDS && oldestKey !== undefined) {
      this.states.delete(oldestKey);
    }
    return state;
  }
}

interface PendingCompletion<T> {
  notification: T;
  timer: ReturnType<typeof setTimeout>;
}

export class CodexCommandTurnCompletions<T> {
  private readonly pending = new Map<string, PendingCompletion<T>>();
  private readonly completed = new Set<string>();

  constructor(private readonly finish: (notification: T) => void) {}

  *pendingNotifications(): IterableIterator<T> {
    for (const { notification } of this.pending.values()) yield notification;
  }

  prefer(key: string, notification: T, shouldReplace: (previous: T) => boolean): void {
    const previous = this.pending.get(key);
    if (previous && shouldReplace(previous.notification)) previous.notification = notification;
  }

  defer(key: string, notification: T): boolean {
    if (this.wasCompleted(key)) return false;
    if (this.pending.has(key)) return true;
    // Unified exec can publish a turn terminal before the command terminal.
    // Wait briefly without inferring the command's exit from the turn status.
    const timer = setTimeout(() => this.release(key), COMMAND_COMPLETION_GRACE_MS);
    timer.unref();
    this.pending.set(key, { notification, timer });
    return true;
  }

  flush(hasPendingCommands: (notification: T) => boolean): void {
    for (const [key, { notification }] of this.pending) {
      if (!hasPendingCommands(notification)) this.release(key);
    }
  }

  clearPending(): void {
    for (const { timer } of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
  }

  clear(): void {
    this.clearPending();
    this.completed.clear();
  }

  wasCompleted(key: string): boolean {
    return this.completed.has(key);
  }

  record(key: string): boolean {
    if (this.wasCompleted(key)) return false;
    this.completed.add(key);
    const oldestKey = this.completed.values().next().value;
    if (this.completed.size > MAX_RETAINED_CODEX_TURN_MAPPINGS && oldestKey !== undefined) {
      this.completed.delete(oldestKey);
    }
    return true;
  }

  private release(key: string): void {
    const pending = this.pending.get(key);
    if (!pending) return;
    this.pending.delete(key);
    clearTimeout(pending.timer);
    this.finish(pending.notification);
  }
}
