import { describe, expect, it } from "vitest";
import {
  WECOM_STREAM_MAX_UTF8_BYTES,
  parseWecomFrame,
  resolveWecomConversationKey,
  resolveWecomMessageId,
  validateWecomCardEvent,
  wecomStreamExceedsLimit,
} from "./wecom-protocol.js";
import { WecomAckQueue, WecomConnectionState, WecomMessageDedupe } from "./wecom-connection.js";

function frame(cmd: string, reqId = "r1", body: Record<string, unknown> = {}): unknown {
  return { cmd, headers: { req_id: reqId }, body };
}

describe("Wecom frame protocol", () => {
  it("parses a valid frame and rejects malformed ones", () => {
    expect(parseWecomFrame(frame("msg", "r1", { msgid: "m1" }))).toMatchObject({
      cmd: "msg",
      headers: { req_id: "r1" },
    });
    expect(parseWecomFrame({ headers: { req_id: "r1" }, body: {} })).toBeNull();
    expect(parseWecomFrame({ cmd: "msg", headers: {}, body: {} })).toBeNull();
    expect(
      parseWecomFrame({ cmd: "msg", headers: { req_id: "r1" }, body: {}, errcode: "x" }),
    ).toBeNull();
  });

  it("enforces the stream UTF-8 byte limit", () => {
    expect(wecomStreamExceedsLimit("a".repeat(WECOM_STREAM_MAX_UTF8_BYTES))).toBe(false);
    expect(wecomStreamExceedsLimit("a".repeat(WECOM_STREAM_MAX_UTF8_BYTES + 1))).toBe(true);
    // Multi-byte characters count as bytes, not code units.
    expect(wecomStreamExceedsLimit("中".repeat(WECOM_STREAM_MAX_UTF8_BYTES / 3 + 1))).toBe(true);
  });

  it("validates card events with aibotid, task_id and event_key", () => {
    expect(validateWecomCardEvent({ aibotid: "a", task_id: "t", event_key: "e" })).toBe(true);
    expect(validateWecomCardEvent({ aibotid: "a", task_id: "t" })).toBe(false);
    expect(validateWecomCardEvent({ aibotid: "a", task_id: "t", event_key: "" })).toBe(false);
  });

  it("resolves the conversation key as chatid for groups and from.userid for singles", () => {
    expect(resolveWecomConversationKey({ chatid: "chat-1" })).toBe("chat-1");
    expect(resolveWecomConversationKey({ from: { userid: "user-1" } })).toBe("user-1");
    expect(resolveWecomConversationKey({ from: {} })).toBeNull();
  });

  it("resolves the dedup id from msgid", () => {
    expect(resolveWecomMessageId({ msgid: "m1" })).toBe("m1");
    expect(resolveWecomMessageId({})).toBeNull();
  });
});

describe("Wecom ACK queue", () => {
  it("serializes a single pending entry per req_id and acks once", () => {
    const queue = new WecomAckQueue({ now: () => 100 });
    const first = queue.register("r1");
    const second = queue.register("r1");
    expect(second.status).toBe("pending");
    expect(second.createdAt).toBe(first.createdAt);
    expect(queue.ack("r1")).toMatchObject({ status: "acked" });
    expect(queue.ack("r1")).toMatchObject({ status: "acked" });
  });

  it("rejects a late ACK after the req_id times out to uncertain", () => {
    let now = 100;
    const queue = new WecomAckQueue({ now: () => now, timeoutMs: 10 });
    queue.register("r1");
    now = 111;
    expect(queue.expire().map((entry) => entry.reqId)).toEqual(["r1"]);
    expect(queue.get("r1")?.status).toBe("uncertain");
    expect(() => queue.ack("r1")).toThrow("after timeout");
  });

  it("rejects an ACK for an unknown req_id", () => {
    const queue = new WecomAckQueue({ now: () => 100 });
    expect(() => queue.ack("missing")).toThrow("unknown req_id");
  });

  it("recycles terminal ACK entries past retention so the queue cannot grow unbounded", () => {
    let now = 100;
    const queue = new WecomAckQueue({ now: () => now, maxEntries: 1, retentionMs: 1000 });
    queue.register("r1");
    queue.ack("r1");
    now = 2000;
    expect(queue.register("r2")).toMatchObject({ reqId: "r2", status: "pending" });
  });
});

describe("Wecom message dedupe", () => {
  it("deduplicates by msgid and evicts the oldest entry past the cap", () => {
    const dedupe = new WecomMessageDedupe({ maxEntries: 2 });
    expect(dedupe.claim("m1")).toBe(true);
    expect(dedupe.claim("m1")).toBe(false);
    expect(dedupe.claim("m2")).toBe(true);
    expect(dedupe.claim("m3")).toBe(true);
    expect(dedupe.claim("m1")).toBe(true);
  });
});

describe("Wecom connection state", () => {
  it("moves from auth to connected and resets missed pongs on pong", () => {
    const conn = new WecomConnectionState({ now: () => 1000 });
    conn.beginAuth();
    expect(conn.snapshot().phase).toBe("authenticating");
    conn.onAuthSuccess(1000);
    expect(conn.isConnected).toBe(true);
    conn.onPong(1500);
    expect(conn.snapshot()).toMatchObject({ missedPongs: 0, lastPongAt: 1500 });
  });

  it("reconnects after the missed pong cap and terminates at the reconnect limit", () => {
    const conn = new WecomConnectionState({
      now: () => 0,
      heartbeatIntervalMs: 30_000,
      maxMissedPongs: 2,
      maxReconnects: 1,
    });
    conn.onAuthSuccess(1000);
    expect(conn.heartbeatTick(31_000)).toBe("none");
    expect(conn.snapshot().missedPongs).toBe(1);
    expect(conn.heartbeatTick(61_000)).toBe("reconnect");
    expect(conn.snapshot()).toMatchObject({ phase: "authenticating", reconnectCount: 1 });
    conn.onAuthSuccess(61_000);
    conn.heartbeatTick(91_000);
    expect(conn.heartbeatTick(121_000)).toBe("terminate");
    expect(conn.snapshot()).toMatchObject({
      phase: "terminated",
      terminatedReason: "reconnect limit reached",
    });
  });

  it("terminates on replace or auth failure and ignores further transitions", () => {
    const conn = new WecomConnectionState({ now: () => 0 });
    conn.onAuthSuccess(1000);
    conn.terminate("auth failed");
    expect(conn.isTerminated).toBe(true);
    conn.beginAuth();
    conn.onAuthSuccess(2000);
    expect(conn.snapshot().phase).toBe("terminated");
  });

  it("applies the auth timeout after a heartbeat reconnect", () => {
    let now = 0;
    const conn = new WecomConnectionState({
      now: () => now,
      heartbeatIntervalMs: 30_000,
      maxMissedPongs: 2,
      maxReconnects: 10,
      authTimeoutMs: 1000,
    });
    conn.onAuthSuccess(1000);
    conn.heartbeatTick(31_000);
    expect(conn.heartbeatTick(61_000)).toBe("reconnect");
    now = 61_500;
    expect(conn.checkAuthTimeout(now)).toBe("none");
    now = 62_000;
    expect(conn.checkAuthTimeout(now)).toBe("terminate");
    expect(conn.snapshot().terminatedReason).toBe("auth timeout");
  });

  it("terminates when auth does not complete within the timeout", () => {
    let now = 100;
    const conn = new WecomConnectionState({ now: () => now, authTimeoutMs: 1000 });
    conn.beginAuth(100);
    expect(conn.checkAuthTimeout(1000)).toBe("none");
    now = 1101;
    expect(conn.checkAuthTimeout(now)).toBe("terminate");
    expect(conn.snapshot()).toMatchObject({
      phase: "terminated",
      terminatedReason: "auth timeout",
    });
  });
});
