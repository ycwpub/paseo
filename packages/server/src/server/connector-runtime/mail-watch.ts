import { setTimeout as sleep } from "node:timers/promises";
import type { ManagedConnector } from "./configured-sources.js";

export type MailWatchState = "idle" | "watching" | "stopped" | "failed";
export interface MailWatchLifecycleOptions {
  connector: ManagedConnector;
  onChange: () => Promise<void>;
  pollIntervalMs?: number;
  onError?: (error: unknown) => void;
}
/** Production caller owns reconnection/backoff; this only fences start/stop and records failure. */
export class MailWatchLifecycle {
  private controller?: AbortController;
  private running?: Promise<void>;
  private current: MailWatchState = "idle";
  private failure?: unknown;
  constructor(private readonly options: MailWatchLifecycleOptions) {}
  get state(): MailWatchState {
    return this.current;
  }
  get error(): unknown {
    return this.failure;
  }
  start(): void {
    if (this.running) throw new Error("Mail watch already started");
    this.controller = new AbortController();
    this.failure = undefined;
    this.current = "watching";
    const signal = this.controller.signal;
    const loop = this.options.connector.watch
      ? this.options.connector.watch(this.options.onChange, signal)
      : this.poll(this.options.connector, signal);
    this.running = loop
      .then(() => {
        if (this.current === "watching") this.current = "stopped";
        return undefined;
      })
      .catch((error) => {
        this.failure = error;
        this.current = "failed";
        this.options.onError?.(error);
      });
  }
  async stop(): Promise<void> {
    this.controller?.abort();
    const running = this.running;
    this.running = undefined;
    await running?.catch(() => {});
    if (this.current !== "failed") this.current = "stopped";
  }
  private async poll(connector: ManagedConnector, signal: AbortSignal): Promise<void> {
    const interval = this.options.pollIntervalMs ?? 15000;
    if (!Number.isInteger(interval) || interval < 1000 || interval > 300000)
      throw new Error("Mail watch poll interval denied");
    let cursor: string | null = null;
    while (!signal.aborted) {
      signal.throwIfAborted();
      const page = await connector.readPage({ cursor, limit: 200, signal });
      await this.options.onChange();
      if (!page.hasMore) break;
      cursor = page.cursor;
      await sleep(interval, undefined, { signal }).catch((error) => {
        if (!signal.aborted) throw error;
      });
    }
  }
}
