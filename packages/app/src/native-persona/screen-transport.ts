/**
 * The bounded screen/control transport the native host adopts once the parent
 * media channel is wired. It owns backpressure and authorization only; the
 * ScreenCaptureKit / CGEvent / AX adapters live in the native targets and push
 * framed packets here. It never opens an unbounded queue.
 */
export type ScreenOperation = "screen.capture" | "screen.input" | "screen.phoneBridge";

export interface ScreenPacketFrame {
  key: string;
  bytes: Uint8Array;
}

export class ScreenTransport {
  private readonly queue: ScreenPacketFrame[] = [];
  private queueBytes = 0;
  constructor(
    readonly input: {
      authorize(operation: ScreenOperation): boolean;
      sink(frame: ScreenPacketFrame): Promise<void>;
      readonly maxBytes?: number;
      readonly maxFrames?: number;
    },
  ) {}

  get maxBytes(): number {
    return this.input.maxBytes ?? 4 * 1024 * 1024;
  }
  get maxFrames(): number {
    return this.input.maxFrames ?? 16;
  }

  /** Synchronous, bounded enqueue; throws when the channel would grow unbounded. */
  enqueue(operation: ScreenOperation, key: string, bytes: Uint8Array): void {
    if (!this.input.authorize(operation)) throw new Error("Screen authority is absent or revoked");
    if (bytes.byteLength === 0 || bytes.byteLength > this.maxBytes)
      throw new Error("Screen packet exceeds the bounded media channel");
    if (
      this.queue.length >= this.maxFrames ||
      this.queueBytes + bytes.byteLength > this.maxBytes * this.maxFrames
    )
      throw new Error("Screen media channel is full; apply backpressure");
    this.queue.push({ key, bytes });
    this.queueBytes += bytes.byteLength;
  }

  async flush(): Promise<void> {
    while (this.queue.length > 0) {
      const frame = this.queue.shift()!;
      this.queueBytes -= frame.bytes.byteLength;
      await this.input.sink(frame);
    }
  }

  get pendingBytes(): number {
    return this.queueBytes;
  }
}
