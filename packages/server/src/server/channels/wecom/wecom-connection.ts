import { z } from "zod";
import {
  WECOM_ACK_TIMEOUT_MS,
  WECOM_AUTH_TIMEOUT_MS,
  WECOM_HEARTBEAT_INTERVAL_MS,
  WECOM_MAX_MISSED_PONGS,
  WECOM_MAX_RECONNECTS,
} from "./wecom-protocol.js";

/**
 * B13 企业微信长连接运行时原语：串行 ACK 队列、msgid 去重、连接状态机。
 *
 * 每个 req_id 串行 ACK：同一 req_id 只保留一个 pending，超时后置为 uncertain，
 * 迟到 ACK 被拒绝（不得推进）；msgid 为去重 ID（单聊/群聊复用同一去重键），有界。
 * 连接状态机：鉴权成功进入 connected，心跳间隔漏 pong 达到上限则重连，重连次数
 * 耗尽或替换/鉴权失败直接终止，不无限重试。
 */

export type WecomAckStatus = "pending" | "acked" | "uncertain";

export interface WecomAckEntry {
  reqId: string;
  status: WecomAckStatus;
  createdAt: number;
  ackedAt: number | null;
  terminalAt: number | null;
}

/** Serial per-req_id ACK queue with timeout → uncertain and late-ACK rejection. */
export class WecomAckQueue {
  private readonly entries = new Map<string, WecomAckEntry>();
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly maxEntries: number;
  private readonly retentionMs: number;

  constructor(
    options: {
      now?: () => number;
      timeoutMs?: number;
      maxEntries?: number;
      retentionMs?: number;
    } = {},
  ) {
    this.now = options.now ?? Date.now;
    this.timeoutMs = z
      .number()
      .int()
      .positive()
      .parse(options.timeoutMs ?? WECOM_ACK_TIMEOUT_MS);
    this.maxEntries = z
      .number()
      .int()
      .min(1)
      .max(5000)
      .parse(options.maxEntries ?? 5000);
    this.retentionMs = z
      .number()
      .int()
      .positive()
      .parse(options.retentionMs ?? 7 * 86400_000);
  }

  register(reqId: string): WecomAckEntry {
    this.prune();
    const existing = this.entries.get(reqId);
    if (existing && existing.status === "pending") return { ...existing };
    if (!existing && this.entries.size >= this.maxEntries) {
      throw new Error("Wecom ACK queue limit reached");
    }
    const entry: WecomAckEntry = {
      reqId,
      status: "pending",
      createdAt: this.now(),
      ackedAt: null,
      terminalAt: null,
    };
    this.entries.set(reqId, entry);
    return { ...entry };
  }

  ack(reqId: string): WecomAckEntry {
    const entry = this.entries.get(reqId);
    if (!entry) throw new Error(`Wecom ACK for unknown req_id: ${reqId}`);
    if (entry.status === "acked") return { ...entry };
    if (entry.status === "uncertain") {
      throw new Error(`Wecom ACK arrived after timeout for req_id: ${reqId}`);
    }
    entry.status = "acked";
    entry.ackedAt = this.now();
    entry.terminalAt = this.now();
    return { ...entry };
  }

  /** Promote any pending entry older than the timeout to uncertain (invalidated). */
  expire(): WecomAckEntry[] {
    const cutoff = this.now() - this.timeoutMs;
    const uncertain: WecomAckEntry[] = [];
    for (const entry of this.entries.values()) {
      if (entry.status === "pending" && entry.createdAt <= cutoff) {
        entry.status = "uncertain";
        entry.terminalAt = this.now();
        uncertain.push({ ...entry });
      }
    }
    return uncertain;
  }

  get(reqId: string): WecomAckEntry | null {
    const entry = this.entries.get(reqId);
    return entry ? { ...entry } : null;
  }

  /** Recycle terminal (acked/uncertain) entries past retention so the queue cannot grow unbounded. */
  private prune(): void {
    const cutoff = this.now() - this.retentionMs;
    for (const [reqId, entry] of this.entries) {
      if (entry.status !== "pending" && entry.terminalAt !== null && entry.terminalAt <= cutoff) {
        this.entries.delete(reqId);
      }
    }
  }
}

/** Bounded msgid dedup shared across single/group conversations. */
export class WecomMessageDedupe {
  private readonly seenIds = new Map<string, number>();
  private readonly now: () => number;
  private readonly maxEntries: number;
  private readonly retentionMs: number;

  constructor(options: { now?: () => number; maxEntries?: number; retentionMs?: number } = {}) {
    this.now = options.now ?? Date.now;
    this.maxEntries = z
      .number()
      .int()
      .min(1)
      .max(5000)
      .parse(options.maxEntries ?? 5000);
    this.retentionMs = z
      .number()
      .int()
      .positive()
      .parse(options.retentionMs ?? 7 * 86400_000);
  }

  /** Returns true on first sight, false on duplicate. Evicts expired and oldest-over-cap entries. */
  claim(msgid: string): boolean {
    const now = this.now();
    const cutoff = now - this.retentionMs;
    for (const [id, at] of this.seenIds) {
      if (at <= cutoff) this.seenIds.delete(id);
    }
    if (this.seenIds.has(msgid)) return false;
    this.seenIds.set(msgid, now);
    if (this.seenIds.size > this.maxEntries) {
      const oldest = [...this.seenIds.entries()].sort((a, b) => a[1] - b[1])[0];
      if (oldest) this.seenIds.delete(oldest[0]);
    }
    return true;
  }
}

export type WecomConnectionPhase = "idle" | "authenticating" | "connected" | "terminated";

export interface WecomConnectionSnapshot {
  phase: WecomConnectionPhase;
  missedPongs: number;
  reconnectCount: number;
  lastPongAt: number | null;
  terminatedReason: string | null;
}

/** Heartbeat/reconnect/terminate state machine; replace/auth failure terminates. */
export class WecomConnectionState {
  private phase: WecomConnectionPhase = "idle";
  private missedPongs = 0;
  private reconnectCount = 0;
  private lastPongAt: number | null = null;
  private authStartedAt: number | null = null;
  private terminatedReason: string | null = null;
  private readonly now: () => number;
  private readonly heartbeatIntervalMs: number;
  private readonly maxMissedPongs: number;
  private readonly maxReconnects: number;
  private readonly authTimeoutMs: number;

  constructor(
    options: {
      now?: () => number;
      heartbeatIntervalMs?: number;
      maxMissedPongs?: number;
      maxReconnects?: number;
      authTimeoutMs?: number;
    } = {},
  ) {
    this.now = options.now ?? Date.now;
    this.heartbeatIntervalMs = z
      .number()
      .int()
      .positive()
      .parse(options.heartbeatIntervalMs ?? WECOM_HEARTBEAT_INTERVAL_MS);
    this.maxMissedPongs = z
      .number()
      .int()
      .positive()
      .parse(options.maxMissedPongs ?? WECOM_MAX_MISSED_PONGS);
    this.maxReconnects = z
      .number()
      .int()
      .positive()
      .parse(options.maxReconnects ?? WECOM_MAX_RECONNECTS);
    this.authTimeoutMs = z
      .number()
      .int()
      .positive()
      .parse(options.authTimeoutMs ?? WECOM_AUTH_TIMEOUT_MS);
  }

  snapshot(): WecomConnectionSnapshot {
    return {
      phase: this.phase,
      missedPongs: this.missedPongs,
      reconnectCount: this.reconnectCount,
      lastPongAt: this.lastPongAt,
      terminatedReason: this.terminatedReason,
    };
  }

  beginAuth(now = this.now()): void {
    if (this.phase === "terminated") return;
    this.phase = "authenticating";
    this.authStartedAt = now;
  }

  onAuthSuccess(now = this.now()): void {
    if (this.phase === "terminated") return;
    this.phase = "connected";
    this.missedPongs = 0;
    this.lastPongAt = now;
    this.authStartedAt = null;
  }

  /**
   * Auth timeout guard: if still authenticating past the deadline, terminate.
   * Returns "terminate" when the deadline passed.
   */
  checkAuthTimeout(now = this.now()): "none" | "terminate" {
    if (this.phase !== "authenticating" || this.authStartedAt === null) return "none";
    if (now - this.authStartedAt < this.authTimeoutMs) return "none";
    this.terminate("auth timeout");
    return "terminate";
  }

  /** Replace or auth failure terminates the connection without retrying. */
  terminate(reason: string): void {
    this.phase = "terminated";
    this.terminatedReason = reason;
  }

  onPong(now = this.now()): void {
    if (this.phase !== "connected") return;
    this.missedPongs = 0;
    this.lastPongAt = now;
  }

  /**
   * Heartbeat tick. When connected and a full interval passed since the last pong,
   * count one missed pong; at the cap trigger reconnect (until the reconnect limit)
   * or terminate.
   */
  heartbeatTick(now = this.now()): "none" | "reconnect" | "terminate" {
    if (this.phase !== "connected") return "none";
    if (this.lastPongAt === null) return "none";
    if (now - this.lastPongAt < this.heartbeatIntervalMs) return "none";
    this.missedPongs += 1;
    if (this.missedPongs < this.maxMissedPongs) return "none";
    if (this.reconnectCount < this.maxReconnects) {
      this.reconnectCount += 1;
      this.missedPongs = 0;
      this.phase = "authenticating";
      this.authStartedAt = now;
      return "reconnect";
    }
    this.terminate("reconnect limit reached");
    return "terminate";
  }

  get isTerminated(): boolean {
    return this.phase === "terminated";
  }

  get isConnected(): boolean {
    return this.phase === "connected";
  }
}
