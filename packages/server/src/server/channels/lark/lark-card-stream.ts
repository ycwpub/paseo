import type { LarkThreadReplyResult } from "./lark-client-adapter.js";
import { LarkCardPreparationError } from "./lark-delivery-service.js";

export interface LarkCardStreamPorts {
  create(signal?: AbortSignal): Promise<string>;
  send(cardId: string | null, signal?: AbortSignal): Promise<LarkThreadReplyResult>;
  content(cardId: string, text: string, sequence: number, signal?: AbortSignal): Promise<void>;
  finalize(cardId: string, sequence: number, summary: string, signal?: AbortSignal): Promise<void>;
  patch(messageId: string, text: string, signal?: AbortSignal): Promise<void>;
  revoke(): Promise<void>;
}

function bounded<T>(controller: AbortController, operation: () => Promise<T>): Promise<T> {
  const signal = controller.signal;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const abort = () => {
      cleanup();
      reject(signal.reason);
    };
    const timer = setTimeout(
      () => controller.abort(new Error("Lark stream request timed out")),
      60_000,
    );
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    };
    signal.addEventListener("abort", abort, { once: true });
    let task: Promise<T>;
    try {
      signal.throwIfAborted();
      task = operation();
    } catch (error) {
      cleanup();
      reject(error);
      return;
    }
    void task.then(
      (value) => {
        cleanup();
        if (signal.aborted) return reject(signal.reason);
        return resolve(value);
      },
      (error) => {
        cleanup();
        reject(error);
      },
    );
  });
}

/** Constant queue size: one active write and one replaceable full-content snapshot. */
export class LarkCardStream {
  private pending: string | null = null;
  private pumping: Promise<void> | null = null;
  private terminal: Promise<void> | null = null;
  private revocation: Promise<void> | null = null;
  private sequence = 0;
  private state: "open" | "finishing" | "closed" = "open";
  private native = true;
  private failure: unknown;
  private lastText = "";
  private closedNotified = false;

  private constructor(
    private readonly ports: LarkCardStreamPorts,
    readonly cardId: string | null,
    readonly messageId: string,
    readonly threadId: string | null,
    private readonly maxBytes: number,
    private readonly onClosed: () => void,
    private readonly controller: AbortController,
  ) {
    this.native = cardId !== null;
  }

  static async start(
    ports: LarkCardStreamPorts,
    options: { maxBytes?: number; onClosed?: () => void; controller?: AbortController } = {},
  ): Promise<LarkCardStream> {
    const controller = options.controller ?? new AbortController();
    const signal = controller.signal;
    const guarded: LarkCardStreamPorts = {
      create: () => bounded(controller, () => ports.create(signal)),
      send: (id) => bounded(controller, () => ports.send(id, signal)),
      content: (id, text, seq) => bounded(controller, () => ports.content(id, text, seq, signal)),
      finalize: (id, seq, text) => bounded(controller, () => ports.finalize(id, seq, text, signal)),
      patch: (id, text) => bounded(controller, () => ports.patch(id, text, signal)),
      revoke: () => ports.revoke(),
    };
    let cardId: string | null = null;
    try {
      cardId = await guarded.create();
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof LarkCardPreparationError) throw error;
      /* CardKit capability fallback before send. */
    }
    const result = await guarded.send(cardId);
    if (!result.messageId) throw new Error("Lark stream is missing message_id");
    return new LarkCardStream(
      guarded,
      cardId,
      result.messageId,
      result.threadId,
      options.maxBytes ?? 28_000,
      options.onClosed ?? (() => {}),
      controller,
    );
  }

  async setText(text: string): Promise<void> {
    if (this.state !== "open") throw new Error("Lark stream closed");
    this.validateText(text);
    this.lastText = text;
    this.pending = text;
    await this.pump();
  }

  private validateText(text: string): void {
    if (Buffer.byteLength(text) > this.maxBytes)
      throw new Error("Lark stream content limit exceeded");
  }

  private isClosed(): boolean {
    return this.state === "closed";
  }

  private close(): void {
    this.state = "closed";
    this.pending = null;
    if (this.closedNotified) return;
    this.closedNotified = true;
    this.onClosed();
  }

  private pump(): void {
    if (this.pumping || this.failure || this.state === "closed") return;
    const task = (async () => {
      while (this.pending !== null && this.state !== "closed") {
        const text = this.pending;
        this.pending = null;
        if (this.native && this.cardId) {
          try {
            await this.ports.content(this.cardId, text, ++this.sequence);
          } catch {
            this.controller.signal.throwIfAborted();
            if (this.isClosed()) return;
            this.native = false;
          }
        }
        if (!this.native) await this.ports.patch(this.messageId, text);
      }
    })();
    this.pumping = task;
    void task
      .catch((error) => {
        this.failure = error;
      })
      .finally(async () => {
        this.pumping = null;
        if (this.failure) this.close();
        else if (this.pending !== null) this.pump();
      });
  }

  async finish(text = this.lastText): Promise<void> {
    if (this.terminal) return this.terminal;
    if (this.state === "closed") return Promise.reject(new Error("Lark stream closed"));
    this.validateText(text);
    this.state = "finishing";
    this.lastText = text;
    this.pending = text;
    await this.pump();
    this.terminal = (async () => {
      try {
        while (this.pumping || this.pending !== null) {
          await this.pump();
          await this.pumping;
          if (this.failure) throw this.failure;
        }
      } finally {
        try {
          if (this.cardId && this.state !== "closed" && !this.controller.signal.aborted) {
            try {
              await this.ports.finalize(this.cardId, ++this.sequence, text.slice(0, 100));
            } catch {
              this.controller.signal.throwIfAborted();
              await this.ports.patch(this.messageId, text);
            }
          }
        } finally {
          this.close();
        }
      }
    })();
    return this.terminal;
  }

  async revoke(): Promise<void> {
    if (this.revocation) return this.revocation;
    const inFlight = this.terminal ?? this.pumping;
    this.state = "closed";
    this.pending = null;
    this.revocation = (async () => {
      try {
        await inFlight?.catch(() => {});
        await this.ports.revoke();
      } finally {
        this.close();
      }
    })();
    return this.revocation;
  }

  async halt(): Promise<void> {
    this.state = "closed";
    this.pending = null;
    this.controller.abort(new Error("Lark stream closed"));
    await (this.terminal ?? this.pumping)?.catch(() => {});
    this.close();
  }
}
