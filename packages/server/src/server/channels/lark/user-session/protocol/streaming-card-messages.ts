import type { LarkIncomingMessage } from "./proto.js";

type Publish = (message: LarkIncomingMessage) => Promise<boolean | void>;

/** Streaming updates share a bounded polling queue; unrelated messages never wait for it. */
export class LarkStreamingCardMessages {
  private readonly pending = new Map<string, { message: LarkIncomingMessage; publish: Publish }>();
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private stopped = false;

  constructor(private readonly enrich: (messages: LarkIncomingMessage[]) => Promise<void>) {}

  start(): void {
    this.stopped = false;
  }

  stop(): void {
    this.stopped = true;
    this.generation++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.pending.clear();
  }

  async accept(message: LarkIncomingMessage, publish: Publish): Promise<boolean | void> {
    if (this.stopped) return false;
    const key = `${message.chatId}:${message.messageId}`;
    if (message.raw.cardStreaming !== true) {
      this.pending.delete(key);
      return publish(message);
    }
    if (!this.pending.has(key) && this.pending.size >= 1000)
      throw new Error("流式卡片等待队列已满，将从原游标重试");
    this.pending.set(key, { message: structuredClone(message), publish });
    this.schedule();
    return false;
  }

  private schedule(): void {
    if (this.stopped || this.timer || !this.pending.size) return;
    const generation = this.generation;
    this.timer = setTimeout(() => {
      void this.poll(generation).finally(() => {
        if (generation !== this.generation) return;
        this.timer = undefined;
        this.schedule();
      });
    }, 2000);
    this.timer.unref();
  }

  private async poll(generation: number): Promise<void> {
    const entries = [...this.pending.entries()];
    for (let offset = 0; offset < entries.length; offset += 100) {
      if (this.stopped || generation !== this.generation) return;
      const batch = entries.slice(offset, offset + 100);
      const messages = batch.map(([, entry]) => structuredClone(entry.message));
      try {
        await this.enrich(messages);
      } catch {
        continue; // Keep snapshots for the next poll after transient resource failures.
      }
      for (let index = 0; index < batch.length; index++) {
        if (this.stopped || generation !== this.generation) return;
        const [key, entry] = batch[index]!;
        const message = messages[index]!;
        if (this.pending.get(key) !== entry || message.raw.cardStreaming === true) continue;
        try {
          await entry.publish(message);
          if (this.pending.get(key) === entry) this.pending.delete(key);
        } catch {
          // Retry only the observation. Delivery deduplication is owned by the task store.
        }
      }
    }
  }
}
