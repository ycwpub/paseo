import type { LarkThreadReplyResult } from "./lark-client-adapter.js";

export interface LarkCardStreamPorts {
  create(): Promise<string>;
  send(cardId: string | null): Promise<LarkThreadReplyResult>;
  content(cardId: string, text: string, sequence: number): Promise<void>;
  finalize(cardId: string, sequence: number, summary: string): Promise<void>;
  patch(messageId: string, text: string): Promise<void>;
  revoke(): Promise<void>;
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

  private constructor(
    private readonly ports: LarkCardStreamPorts,
    readonly cardId: string | null,
    readonly messageId: string,
    readonly threadId: string | null,
    private readonly maxBytes: number,
    private readonly onClosed: () => void,
  ) {
    this.native = cardId !== null;
  }

  static async start(
    ports: LarkCardStreamPorts,
    options: { maxBytes?: number; onClosed?: () => void } = {},
  ): Promise<LarkCardStream> {
    let cardId: string | null = null;
    try {
      cardId = await ports.create();
    } catch {
      /* CardKit capability fallback before send. */
    }
    const result = await ports.send(cardId);
    if (!result.messageId) throw new Error("Lark stream is missing message_id");
    return new LarkCardStream(
      ports,
      cardId,
      result.messageId,
      result.threadId,
      options.maxBytes ?? 28_000,
      options.onClosed ?? (() => {}),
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

  private async pump(): Promise<void> {
    if (this.pumping || this.failure || this.state === "closed") return;
    const task = (async () => {
      while (this.pending !== null && this.state !== "closed") {
        const text = this.pending;
        this.pending = null;
        if (this.native && this.cardId) {
          try {
            await this.ports.content(this.cardId, text, ++this.sequence);
          } catch {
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
        if (this.pending !== null) await this.pump();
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
          if (this.cardId && this.state !== "closed") {
            try {
              await this.ports.finalize(this.cardId, ++this.sequence, text.slice(0, 100));
            } catch {
              await this.ports.patch(this.messageId, text);
            }
          }
        } finally {
          this.state = "closed";
          this.onClosed();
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
      await inFlight?.catch(() => {});
      await this.ports.revoke();
      this.onClosed();
    })();
    return this.revocation;
  }

  async halt(): Promise<void> {
    this.state = "closed";
    this.pending = null;
    await (this.terminal ?? this.pumping)?.catch(() => {});
    this.onClosed();
  }
}
