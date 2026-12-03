import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type pino from "pino";
import type { LarkSubstituteMode } from "@getpaseo/protocol/messages";
import { writePrivateFileAtomicSync } from "../../private-files.js";
import { isLarkBotAuthoredMessage } from "./lark-substitute-bot-loop-guard.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";

const INTERVAL_MS = 30_000;
const OVERLAP_MS = 5 * 60_000;
const MAX_RECOVERY_MS = 24 * 60 * 60_000;
const MAX_WINDOW_MS = 30 * 60_000;
interface Options {
  paseoHome: string;
  logger: pino.Logger;
  getAppId(botId: string): string | null;
  getAuthorizedUserOpenId(botId: string): string | null;
  search(
    botId: string,
    window: { start: Date; end: Date },
    openId: string,
  ): Promise<NormalizedLarkMessageEvent[]>;
  onMessage(botId: string, event: NormalizedLarkMessageEvent): Promise<void>;
  onFailure(botIds: string[], error: string): void;
}
interface Subscription {
  appId: string;
  botIds: string[];
  timer: ReturnType<typeof setInterval>;
}

/** Continuous user source; groupScan remains an independent historical backfill. */
export class LarkSubstituteUserMentionPoller {
  private readonly subscriptions = new Map<string, Subscription>();
  private readonly running = new Set<string>();
  private readonly cursors = new Map<string, number>();
  private readonly filePath: string;

  constructor(private readonly options: Options) {
    this.filePath = path.join(options.paseoHome, "channels", "lark-user-mention-cursors.json");
    if (existsSync(this.filePath)) {
      try {
        const data: unknown = JSON.parse(readFileSync(this.filePath, "utf8"));
        this.loadCursors(data);
      } catch {
        options.logger.warn("Lark mention cursor unavailable; starting with a recent window");
      }
    }
  }

  private loadCursors(data: unknown): void {
    if (!data || typeof data !== "object" || Array.isArray(data)) return;
    for (const [key, value] of Object.entries(data)) {
      if (typeof value === "number" && Number.isFinite(value)) this.cursors.set(key, value);
    }
  }

  sync(modes: readonly LarkSubstituteMode[]): void {
    const active = new Map<string, string[]>();
    for (const mode of modes) {
      if (!mode.enabled) continue;
      const appId = this.options.getAppId(mode.botId);
      if (!appId) continue;
      const bots = active.get(appId) ?? [];
      if (!bots.includes(mode.botId)) bots.push(mode.botId);
      active.set(appId, bots);
    }
    for (const [appId, sub] of this.subscriptions) {
      const botIds = active.get(appId);
      if (botIds) sub.botIds = botIds;
      else {
        clearInterval(sub.timer);
        this.subscriptions.delete(appId);
      }
    }
    for (const [appId, botIds] of active) {
      if (this.subscriptions.has(appId)) continue;
      const sub: Subscription = {
        appId,
        botIds,
        timer: setInterval(() => void this.run(sub), INTERVAL_MS),
      };
      this.subscriptions.set(appId, sub);
      void this.run(sub);
    }
  }

  stop(): void {
    for (const sub of this.subscriptions.values()) clearInterval(sub.timer);
    this.subscriptions.clear();
    // In-flight work retains its lock until it settles; it cannot write after stop.
  }

  async runBot(botId: string): Promise<void> {
    const appId = this.options.getAppId(botId);
    const sub = appId ? this.subscriptions.get(appId) : null;
    if (sub) await this.run(sub);
  }

  private live(sub: Subscription, openId: string): boolean {
    return (
      this.subscriptions.get(sub.appId) === sub &&
      this.options.getAppId(sub.botIds[0]!) === sub.appId &&
      this.options.getAuthorizedUserOpenId(sub.botIds[0]!) === openId
    );
  }

  private async run(sub: Subscription): Promise<void> {
    if (this.running.has(sub.appId)) return;
    this.running.add(sub.appId);
    try {
      const botId = sub.botIds[0]!;
      const openId = this.options.getAuthorizedUserOpenId(botId);
      if (!openId) throw new Error("飞书用户 OAuth 未授权，无法持续发现群内 @ 消息");
      const key = `${sub.appId}:${openId}`;
      const now = Date.now();
      let cursor = this.cursors.get(key);
      if (cursor === undefined) {
        cursor = now;
        this.cursors.set(key, cursor);
        writePrivateFileAtomicSync(this.filePath, JSON.stringify(Object.fromEntries(this.cursors)));
      }
      const start = Math.max(now - MAX_RECOVERY_MS, Math.min(cursor, now) - OVERLAP_MS);
      const end = Math.min(now, Math.max(start, cursor) + MAX_WINDOW_MS);
      const events = await this.options.search(
        botId,
        { start: new Date(start), end: new Date(end) },
        openId,
      );
      if (!this.live(sub, openId)) return;
      await this.dispatchEvents(sub, openId, events);
      if (!this.live(sub, openId)) return;
      const next = new Map(this.cursors);
      next.set(key, end);
      // Keep only active identities; the cursor is progress, not a message archive.
      for (const other of next.keys()) {
        if (other !== key && other.startsWith(`${sub.appId}:`)) next.delete(other);
      }
      writePrivateFileAtomicSync(this.filePath, JSON.stringify(Object.fromEntries(next)));
      this.cursors.clear();
      for (const entry of next) this.cursors.set(...entry);
    } catch (error) {
      if (this.subscriptions.get(sub.appId) !== sub) return;
      this.options.onFailure(
        sub.botIds,
        error instanceof Error ? error.message : "群 @ 消息发现失败",
      );
    } finally {
      this.running.delete(sub.appId);
    }
  }

  private async dispatchEvents(
    sub: Subscription,
    openId: string,
    events: NormalizedLarkMessageEvent[],
  ): Promise<void> {
    events.sort((a, b) => (a.createTime ?? 0) - (b.createTime ?? 0));
    for (const event of events) {
      if (
        event.chatType?.toLowerCase() !== "group" ||
        isLarkBotAuthoredMessage(event) ||
        !event.mentions?.some((mention) => mention.openId === openId)
      )
        continue;
      // A subscription can change across the awaited dispatch.
      for (const receivingBotId of Array.from(sub.botIds)) {
        if (!this.live(sub, openId)) return;
        if (!sub.botIds.includes(receivingBotId)) continue;
        await this.options.onMessage(receivingBotId, {
          ...event,
          eventId: `user-mention:${event.messageId}`,
        });
      }
    }
  }
}
