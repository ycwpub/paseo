import { z } from "zod";
import type { ProviderEvent, ProviderTimelineItem } from "@getpaseo/plugin/server/provider";
import {
  defaultTranscriptReaderRegistry,
  TranscriptFileTailer,
  type TranscriptNormalizedEvent,
  type TranscriptReadContext,
  type TranscriptSidecarAdapter,
} from "./transcript-sidecar.js";

export const nativeIdSchema = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (id) => !/[\\/]/.test(id) && !id.includes(String.fromCharCode(0)) && id !== "." && id !== "..",
  );
function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export class HerdrSidecar {
  private tailer?: TranscriptFileTailer;
  private sequence = 0;
  private nativeSessionId?: string;
  private pendingHistory = false;
  private lastTitle?: string;
  private lostIdentity = false;
  constructor(
    private readonly adapter: TranscriptSidecarAdapter,
    private readonly context: TranscriptReadContext,
    private readonly emit: (event: ProviderEvent) => void,
    private readonly metrics: boolean = false,
    private readonly titles: boolean = false,
  ) {}
  static async create(
    context: TranscriptReadContext,
    fresh: boolean,
    emit: (event: ProviderEvent) => void,
    metrics = false,
    titles = false,
  ): Promise<HerdrSidecar | undefined> {
    const adapter = defaultTranscriptReaderRegistry.getForAgent(context.agentKind);
    if (!adapter) return undefined;
    if (fresh)
      context.excludeFiles = new Set((await adapter.snapshotExistingFiles?.(context)) ?? []);
    return new HerdrSidecar(adapter, context, emit, metrics, titles);
  }
  get attached(): boolean {
    return !!this.tailer;
  }
  async initialize(nativeId: unknown, replay: boolean): Promise<void> {
    this.pendingHistory = !replay;
    this.updateIdentity(nativeId);
    await this.attach();
    this.pendingHistory = false;
    if (replay) await this.poll(nativeId);
  }
  private updateIdentity(nativeId: unknown) {
    const id = nativeIdSchema.safeParse(nativeId);
    if (!id.success) {
      if (this.nativeSessionId) {
        this.nativeSessionId = undefined;
        this.context.nativeSessionId = undefined;
        this.tailer = undefined;
        this.lostIdentity = true;
      }
      return;
    }
    if (this.nativeSessionId === id.data) return;
    this.lostIdentity = false;
    this.lastTitle = undefined;
    if (this.nativeSessionId) this.tailer = undefined;
    this.nativeSessionId = id.data;
    this.context.nativeSessionId = id.data;
  }
  private async attach() {
    if (this.tailer || this.lostIdentity) return;
    const path = await this.adapter.discoverFile(this.context);
    if (!path) return;
    this.tailer = new TranscriptFileTailer(path, this.adapter);
    if (this.pendingHistory) {
      await this.tailer.seekToEnd();
      this.pendingHistory = false;
    }
  }
  async poll(nativeId?: unknown, turnId?: string): Promise<boolean> {
    this.updateIdentity(nativeId);
    await this.attach();
    for (const event of (await this.tailer?.poll()) ?? []) this.publish(event, turnId);
    return this.attached;
  }
  private publish(event: TranscriptNormalizedEvent, turnId?: string) {
    const sessionId = this.context.agentId;
    const data = event.data;
    if (event.type === "turn_usage") {
      this.emit({
        type: "session.usage",
        sessionId,
        turnId,
        usage: {
          inputTokens: count(data.inputTokens),
          outputTokens: count(data.outputTokens),
          cachedInputTokens: count(data.cacheReadTokens),
        },
      });
      this.publishUsageMetrics(data);
      return;
    }
    if (event.type === "session_title") {
      this.publishTitle(data.title);
      return;
    }
    const id = `herdr-sidecar-${this.context.agentId}-${this.sequence++}`;
    let item: ProviderTimelineItem | undefined;
    if ((event.type === "text" || event.type === "thinking") && text(data.text))
      item = {
        type: event.type === "text" ? "assistant_message" : "reasoning",
        id,
        text: text(data.text)!,
      };
    else if (event.type === "tool_call" || event.type === "tool_result") {
      const callId = text(data.id) ?? id;
      const failed = data.status === "failed";
      const detail = {
        type: "plain_text" as const,
        label: text(data.name) ?? "Tool",
        text: JSON.stringify(
          event.type === "tool_result" ? (data.output ?? data) : (data.input ?? {}),
        ),
      };
      const base = {
        type: "tool_call" as const,
        id: `herdr-tool-${callId}`,
        callId,
        name: text(data.name) ?? "Tool",
        detail,
      };
      item = failed
        ? { ...base, status: "failed", error: text(data.output) ?? "Native tool failed" }
        : {
            ...base,
            status:
              data.status === "completed" || event.type === "tool_result" ? "completed" : "running",
            error: null,
          };
    }
    if (item) this.emit({ type: "timeline.item", sessionId, item });
  }
  private publishTitle(title: unknown) {
    if (
      typeof title !== "string" ||
      !title.trim() ||
      title.trim().length > 4096 ||
      title.trim() === this.lastTitle
    )
      return;
    this.lastTitle = title.trim();
    if (this.titles) {
      this.emit({ type: "session.title", sessionId: this.context.agentId, title: this.lastTitle });
      return;
    }
    if (typeof title === "string" && title.trim())
      this.emit({
        type: "session.notice",
        sessionId: this.context.agentId,
        notice: {
          id: "herdr-transcript-title",
          severity: "info",
          title,
          description: "Native transcript session title",
        },
      });
  }
  private publishUsageMetrics(data: Record<string, unknown>) {
    if (!this.metrics) return;
    const labels = {
      inputTokens: "Input tokens",
      outputTokens: "Output tokens",
      cacheReadTokens: "Cache read tokens",
      cacheWriteTokens: "Cache write tokens",
      thoughtTokens: "Reasoning tokens",
      totalTokens: "Total tokens",
    };
    this.emit({
      type: "session.metrics",
      sessionId: this.context.agentId,
      metrics: Object.entries(labels).flatMap(([key, label]) => {
        const value = count(data[key]);
        return value === undefined ? [] : [{ label, value: String(value) }];
      }),
    });
  }
}
