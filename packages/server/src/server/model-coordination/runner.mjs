#!/usr/bin/env node
/**
 * Paseo standalone model coordination service.
 *
 * Dependency-free long-lived process providing shared per-model TPM token
 * buckets and counted model concurrency locks for Paseo daemons and the
 * transparent model aggregator. It runs independently of the Paseo daemon.
 *
 * runtime.json: { host, port, secret }
 */

import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RUNTIME_FILE = process.env.MODEL_COORDINATOR_RUNTIME || path.join(__dirname, "runtime.json");

const QUOTA_ACQUIRE_PATH = "/__paseo/quota/acquire";
const QUOTA_SETTLE_PATH = "/__paseo/quota/settle";
const QUOTA_RELEASE_PATH = "/__paseo/quota/release";
const QUOTA_HEALTH_PATH = "/__paseo/quota/health";
const LOCK_ACQUIRE_PATH = "/__paseo/locks/acquire";
const LOCK_RENEW_PATH = "/__paseo/locks/renew";
const LOCK_RELEASE_PATH = "/__paseo/locks/release";
const LOCK_HEALTH_PATH = "/__paseo/locks/health";

const QUOTA_WINDOW_MS = 60_000;
const QUOTA_LEASE_TTL_MS = 600_000;
const MAX_SLICE_TIMEOUT_MS = 300_000;

function log(event) {
  try {
    process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), ...event }) + "\n");
  } catch {
    /* ignore logging failures */
  }
}

function sendJson(res, status, payload) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

let currentSnapshot = null;
let snapshotMtimeMs = 0;

async function loadSnapshot(force = false) {
  try {
    const info = await stat(RUNTIME_FILE);
    if (!force && currentSnapshot && info.mtimeMs === snapshotMtimeMs) return currentSnapshot;
    const parsed = JSON.parse(await readFile(RUNTIME_FILE, "utf8"));
    if (!parsed || typeof parsed !== "object") throw new Error("invalid runtime snapshot");
    currentSnapshot = parsed;
    snapshotMtimeMs = info.mtimeMs;
    return currentSnapshot;
  } catch (error) {
    if (!currentSnapshot) throw error;
    log({
      level: "warn",
      msg: "using last good snapshot after reload failure",
      error: String(error?.message || error),
    });
    return currentSnapshot;
  }
}

function secretsMatch(provided, expected) {
  const a = Buffer.from(String(provided || ""), "utf8");
  const b = Buffer.from(String(expected || ""), "utf8");
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}

function isAuthorized(req, snapshot) {
  const expected = typeof snapshot?.secret === "string" ? snapshot.secret : "";
  if (!expected) return false;
  const header = String(req.headers.authorization || "");
  const provided = header.startsWith("Bearer ") ? header.slice(7) : "";
  return secretsMatch(provided, expected);
}

/* --------------------------------- quota --------------------------------- */

class QuotaLedger {
  constructor() {
    this.groups = new Map();
    this.leaseIndex = new Map();
    this.counter = 0;
    this.timer = null;
    this.closed = false;
  }

  _group(groupId) {
    let group = this.groups.get(groupId);
    if (!group) {
      group = { entries: new Map(), waiters: [] };
      this.groups.set(groupId, group);
    }
    return group;
  }

  _prune(group, now) {
    for (const [leaseId, entry] of group.entries) {
      if (entry.expiresAt <= now) {
        group.entries.delete(leaseId);
        this.leaseIndex.delete(leaseId);
      }
    }
  }

  _used(group) {
    let used = 0;
    for (const entry of group.entries.values()) used += entry.tokens;
    return used;
  }

  _newLeaseId() {
    this.counter += 1;
    return `q_${Date.now().toString(36)}_${this.counter}_${Math.random().toString(36).slice(2, 8)}`;
  }

  _grant(group, groupId, tokens, now) {
    const leaseId = this._newLeaseId();
    const entry = { tokens, expiresAt: now + QUOTA_LEASE_TTL_MS, pending: true };
    group.entries.set(leaseId, entry);
    this.leaseIndex.set(leaseId, { groupId, leaseId, entry });
    return leaseId;
  }

  acquire({ groupId, limitTokens, tokens, timeoutMs, signal }) {
    const normalized = {
      groupId: String(groupId || ""),
      limit: Math.max(1, Math.floor(Number(limitTokens) || 0)),
      tokens: Math.max(1, Math.ceil(Number(tokens) || 0)),
      timeoutMs: Math.max(0, Math.floor(Number(timeoutMs) || 0)),
    };
    normalized.tokens = Math.min(normalized.tokens, normalized.limit);
    if (!normalized.groupId) return Promise.resolve({ status: "invalid" });
    if (signal?.aborted) return Promise.resolve({ status: "cancelled" });
    const group = this._group(normalized.groupId);
    const now = Date.now();
    this._prune(group, now);
    const available = Math.max(0, normalized.limit - this._used(group));
    if (normalized.tokens <= available) {
      const leaseId = this._grant(group, normalized.groupId, normalized.tokens, now);
      return Promise.resolve({ status: "granted", leaseId, waitedMs: 0 });
    }
    if (normalized.timeoutMs <= 0) return Promise.resolve({ status: "timeout", waitedMs: 0 });
    return new Promise((resolve) => {
      const waiter = {
        tokens: normalized.tokens,
        limit: normalized.limit,
        startedAt: now,
        deadline: now + normalized.timeoutMs,
        settled: false,
        finish: (result) => {
          if (waiter.settled) return;
          waiter.settled = true;
          waiter.cleanup?.();
          const index = group.waiters.indexOf(waiter);
          if (index >= 0) group.waiters.splice(index, 1);
          resolve(result);
        },
      };
      if (signal) {
        const onAbort = () =>
          waiter.finish({ status: "cancelled", waitedMs: Date.now() - waiter.startedAt });
        signal.addEventListener("abort", onAbort, { once: true });
        waiter.cleanup = () => signal.removeEventListener("abort", onAbort);
      }
      group.waiters.push(waiter);
      log({
        level: "info",
        msg: "quota wait",
        groupId: normalized.groupId,
        tokens: normalized.tokens,
        limitTokens: normalized.limit,
        timeoutMs: normalized.timeoutMs,
      });
      this._refresh();
    });
  }

  settle(leaseId, actualTokens) {
    const key = String(leaseId || "");
    const record = this.leaseIndex.get(key);
    if (!record) return false;
    const now = Date.now();
    const numeric = Number(actualTokens);
    if (Number.isFinite(numeric)) record.entry.tokens = Math.max(0, Math.ceil(numeric));
    record.entry.pending = false;
    record.entry.expiresAt = now + QUOTA_WINDOW_MS;
    const group = this.groups.get(record.groupId);
    if (group && record.entry.tokens === 0) {
      group.entries.delete(key);
      this.leaseIndex.delete(key);
    }
    this._refresh();
    return true;
  }

  release(leaseId) {
    const key = String(leaseId || "");
    const record = this.leaseIndex.get(key);
    if (!record) return false;
    const group = this.groups.get(record.groupId);
    if (group) group.entries.delete(key);
    this.leaseIndex.delete(key);
    this._refresh();
    return true;
  }

  _refresh() {
    if (this.closed) return;
    const now = Date.now();
    for (const [groupId, group] of this.groups) {
      this._prune(group, now);
      for (let i = 0; i < group.waiters.length; ) {
        const waiter = group.waiters[i];
        if (waiter.deadline <= now) {
          group.waiters.splice(i, 1);
          waiter.finish({ status: "timeout", waitedMs: now - waiter.startedAt });
          continue;
        }
        i += 1;
      }
      let used = this._used(group);
      for (let i = 0; i < group.waiters.length; ) {
        const waiter = group.waiters[i];
        const available = Math.max(0, waiter.limit - used);
        if (waiter.tokens <= available) {
          group.waiters.splice(i, 1);
          const leaseId = this._grant(group, groupId, waiter.tokens, now);
          used += waiter.tokens;
          waiter.finish({ status: "granted", leaseId, waitedMs: now - waiter.startedAt });
          continue;
        }
        i += 1;
      }
    }
    this._schedule(now);
  }

  _schedule(now) {
    let next = Infinity;
    for (const group of this.groups.values()) {
      if (group.waiters.length === 0) continue;
      for (const entry of group.entries.values()) {
        if (entry.expiresAt < next) next = entry.expiresAt;
      }
      for (const waiter of group.waiters) {
        if (waiter.deadline < next) next = waiter.deadline;
      }
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (next === Infinity) return;
    const delay = Math.max(0, Math.min(next - now, 2_147_483_647));
    this.timer = setTimeout(() => {
      this.timer = null;
      this._refresh();
    }, delay);
    this.timer.unref?.();
  }

  close() {
    this.closed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    for (const group of this.groups.values()) {
      for (const waiter of group.waiters) waiter.finish({ status: "cancelled" });
    }
  }
}

/* --------------------------------- locks --------------------------------- */

class LockManager {
  constructor() {
    this.keys = new Map();
    this.leaseIndex = new Map();
    this.counter = 0;
    this.timer = null;
    this.closed = false;
  }

  _state(key) {
    let state = this.keys.get(key);
    if (!state) {
      state = { leases: new Map(), waiters: [] };
      this.keys.set(key, state);
    }
    return state;
  }

  _prune(state, now) {
    for (const [token, lease] of state.leases) {
      if (lease.expiresAt <= now) {
        state.leases.delete(token);
        this.leaseIndex.delete(token);
      }
    }
  }

  _newToken() {
    this.counter += 1;
    return `l_${Date.now().toString(36)}_${this.counter}_${Math.random().toString(36).slice(2, 10)}`;
  }

  _grant(state, key, ttlMs, now) {
    const token = this._newToken();
    const lease = { key, expiresAt: now + ttlMs };
    state.leases.set(token, lease);
    this.leaseIndex.set(token, { key, lease });
    return { token, expiresAt: lease.expiresAt };
  }

  acquire({ key, limit, ttlMs, timeoutMs, signal }) {
    const normalized = {
      key: String(key || "").slice(0, 256),
      limit: Math.max(1, Math.floor(Number(limit) || 0)),
      ttlMs: Math.max(1000, Math.floor(Number(ttlMs) || 600_000)),
      timeoutMs: Math.max(0, Math.floor(Number(timeoutMs) || 0)),
    };
    if (!normalized.key || !Number.isFinite(Number(limit))) {
      return Promise.resolve({ status: "invalid" });
    }
    if (signal?.aborted) return Promise.resolve({ status: "cancelled" });
    const state = this._state(normalized.key);
    const now = Date.now();
    this._prune(state, now);
    if (state.leases.size < normalized.limit) {
      return Promise.resolve({
        status: "granted",
        ...this._grant(state, normalized.key, normalized.ttlMs, now),
      });
    }
    return new Promise((resolve) => {
      const waiter = {
        key: normalized.key,
        limit: normalized.limit,
        ttlMs: normalized.ttlMs,
        startedAt: now,
        deadline: normalized.timeoutMs > 0 ? now + normalized.timeoutMs : Infinity,
        settled: false,
        finish: (result) => {
          if (waiter.settled) return;
          waiter.settled = true;
          waiter.cleanup?.();
          const index = state.waiters.indexOf(waiter);
          if (index >= 0) state.waiters.splice(index, 1);
          resolve(result);
        },
      };
      if (signal) {
        const onAbort = () => waiter.finish({ status: "cancelled" });
        signal.addEventListener("abort", onAbort, { once: true });
        waiter.cleanup = () => signal.removeEventListener("abort", onAbort);
      }
      state.waiters.push(waiter);
      log({
        level: "info",
        msg: "lock wait",
        key: normalized.key,
        limit: normalized.limit,
        timeoutMs: normalized.timeoutMs,
      });
      this._refresh();
    });
  }

  renew(key, token, ttlMs) {
    const record = this.leaseIndex.get(String(token || ""));
    if (!record || record.key !== key) return undefined;
    const now = Date.now();
    record.lease.expiresAt = now + Math.max(1000, Math.floor(Number(ttlMs) || 600_000));
    this._refresh();
    return record.lease.expiresAt;
  }

  release(key, token) {
    const tokenKey = String(token || "");
    const record = this.leaseIndex.get(tokenKey);
    if (!record || record.key !== key) return false;
    const state = this.keys.get(key);
    if (state) state.leases.delete(tokenKey);
    this.leaseIndex.delete(tokenKey);
    this._refresh();
    return true;
  }

  _refresh() {
    if (this.closed) return;
    const now = Date.now();
    for (const [key, state] of this.keys) {
      this._prune(state, now);
      for (let i = 0; i < state.waiters.length; ) {
        const waiter = state.waiters[i];
        if (waiter.deadline <= now) {
          state.waiters.splice(i, 1);
          waiter.finish({ status: "timeout" });
          continue;
        }
        i += 1;
      }
      for (let i = 0; i < state.waiters.length; ) {
        const waiter = state.waiters[i];
        if (state.leases.size < waiter.limit) {
          state.waiters.splice(i, 1);
          waiter.finish({
            status: "granted",
            ...this._grant(state, key, waiter.ttlMs, now),
          });
          continue;
        }
        i += 1;
      }
    }
    this._schedule(now);
  }

  _schedule(now) {
    let next = Infinity;
    for (const state of this.keys.values()) {
      if (state.waiters.length === 0) continue;
      for (const lease of state.leases.values()) {
        if (lease.expiresAt < next) next = lease.expiresAt;
      }
      for (const waiter of state.waiters) {
        if (waiter.deadline < next) next = waiter.deadline;
      }
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (next === Infinity) return;
    const delay = Math.max(0, Math.min(next - now, 2_147_483_647));
    this.timer = setTimeout(() => {
      this.timer = null;
      this._refresh();
    }, delay);
    this.timer.unref?.();
  }

  close() {
    this.closed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    for (const state of this.keys.values()) {
      for (const waiter of state.waiters) waiter.finish({ status: "cancelled" });
    }
  }
}

const quotaLedger = new QuotaLedger();
const lockManager = new LockManager();

async function readPayload(req, res) {
  try {
    const raw = await readBody(req, 64 * 1024);
    const parsed = raw.length ? JSON.parse(raw.toString("utf8")) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    sendJson(res, 400, { error: { message: "invalid JSON body" } });
    return undefined;
  }
}

function abortOnClose(res) {
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) controller.abort();
  });
  return controller;
}

async function handleQuotaAcquire(req, res, payload) {
  const groupId = typeof payload.groupId === "string" ? payload.groupId.slice(0, 256) : "";
  const limitTokens = Number(payload.limitTokens);
  const tokens = Number(payload.tokens);
  const timeoutMs = Number(payload.timeoutMs);
  if (
    !groupId ||
    !Number.isFinite(limitTokens) ||
    limitTokens <= 0 ||
    !Number.isFinite(tokens) ||
    tokens <= 0 ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs < 0 ||
    timeoutMs > MAX_SLICE_TIMEOUT_MS
  ) {
    sendJson(res, 400, { error: { message: "invalid acquire payload" } });
    return;
  }
  const controller = abortOnClose(res);
  const result = await quotaLedger.acquire({
    groupId,
    limitTokens,
    tokens,
    timeoutMs,
    signal: controller.signal,
  });
  if (res.writableEnded || res.destroyed || controller.signal.aborted) return;
  if (result.status === "granted") {
    sendJson(res, 200, { status: "granted", leaseId: result.leaseId });
    return;
  }
  if (result.status === "timeout") {
    sendJson(res, 200, { status: "timeout" });
    return;
  }
  sendJson(res, 400, { status: "invalid" });
}

async function handleLockAcquire(req, res, payload) {
  const key = typeof payload.key === "string" ? payload.key.slice(0, 256) : "";
  const limit = Number(payload.limit);
  const ttlMs = Number(payload.ttlMs);
  const timeoutMs = Number(payload.timeoutMs ?? 0);
  if (
    !key ||
    !Number.isFinite(limit) ||
    limit <= 0 ||
    !Number.isFinite(ttlMs) ||
    ttlMs < 1000 ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs < 0 ||
    timeoutMs > MAX_SLICE_TIMEOUT_MS
  ) {
    sendJson(res, 400, { error: { message: "invalid lock acquire payload" } });
    return;
  }
  const controller = abortOnClose(res);
  const result = await lockManager.acquire({
    key,
    limit,
    ttlMs,
    timeoutMs,
    signal: controller.signal,
  });
  if (res.writableEnded || res.destroyed || controller.signal.aborted) return;
  if (result.status === "granted") {
    sendJson(res, 200, {
      status: "granted",
      token: result.token,
      expiresAt: result.expiresAt,
    });
    return;
  }
  if (result.status === "timeout") {
    sendJson(res, 200, { status: "timeout" });
    return;
  }
  sendJson(res, 400, { status: "invalid" });
}

function handleLockRenew(res, payload) {
  const key = typeof payload.key === "string" ? payload.key : "";
  const token = typeof payload.token === "string" ? payload.token : "";
  const ttlMs = Number(payload.ttlMs);
  if (!key || !token) {
    sendJson(res, 400, { error: { message: "missing key or token" } });
    return;
  }
  const expiresAt = lockManager.renew(key, token, ttlMs);
  sendJson(res, 200, expiresAt === undefined ? { renewed: false } : { renewed: true, expiresAt });
}

function handleLockRelease(res, payload) {
  const key = typeof payload.key === "string" ? payload.key : "";
  const token = typeof payload.token === "string" ? payload.token : "";
  if (!key || !token) {
    sendJson(res, 400, { error: { message: "missing key or token" } });
    return;
  }
  sendJson(res, 200, { ok: lockManager.release(key, token) });
}

function handleAuthorizedGet(res, pathname) {
  if (pathname === QUOTA_HEALTH_PATH) {
    sendJson(res, 200, { ok: true, service: "paseo-quota-coordinator" });
    return true;
  }
  if (pathname === LOCK_HEALTH_PATH) {
    sendJson(res, 200, { ok: true, service: "paseo-model-lock-coordinator" });
    return true;
  }
  return false;
}

function handleQuotaLeaseAction(res, payload, action) {
  const leaseId = typeof payload.leaseId === "string" ? payload.leaseId : "";
  if (!leaseId) {
    sendJson(res, 400, { error: { message: "missing leaseId" } });
    return;
  }
  if (action === "settle") {
    const tokens = Number(payload.tokens);
    sendJson(res, 200, {
      ok: quotaLedger.settle(leaseId, Number.isFinite(tokens) ? tokens : undefined),
    });
    return;
  }
  sendJson(res, 200, { ok: quotaLedger.release(leaseId) });
}

async function handlePostRequest(req, res, pathname, payload) {
  if (pathname === QUOTA_ACQUIRE_PATH) {
    await handleQuotaAcquire(req, res, payload);
    return;
  }
  if (pathname === QUOTA_SETTLE_PATH || pathname === QUOTA_RELEASE_PATH) {
    handleQuotaLeaseAction(res, payload, pathname === QUOTA_SETTLE_PATH ? "settle" : "release");
    return;
  }
  if (pathname === LOCK_ACQUIRE_PATH) {
    await handleLockAcquire(req, res, payload);
    return;
  }
  if (pathname === LOCK_RENEW_PATH) {
    handleLockRenew(res, payload);
    return;
  }
  if (pathname === LOCK_RELEASE_PATH) {
    handleLockRelease(res, payload);
    return;
  }
  sendJson(res, 404, { error: { message: "not found" } });
}

async function handleRequest(req, res) {
  const snapshot = await loadSnapshot();
  const url = new URL(req.url || "/", "http://coordinator.local");
  const pathname = url.pathname;
  if (req.method === "GET" && pathname === "/healthz") {
    sendJson(res, 200, { ok: true, service: "paseo-model-coordination" });
    return;
  }
  if (!isAuthorized(req, snapshot)) {
    sendJson(res, 401, { error: { message: "unauthorized" } });
    return;
  }
  if (req.method === "GET" && handleAuthorizedGet(res, pathname)) return;
  if (req.method !== "POST") {
    sendJson(res, 404, { error: { message: "not found" } });
    return;
  }
  const payload = await readPayload(req, res);
  if (!payload) return;
  await handlePostRequest(req, res, pathname, payload);
}

await loadSnapshot(true);
const PORT = Number(process.env.MODEL_COORDINATOR_PORT || currentSnapshot?.port || 8792);
const HOST = process.env.MODEL_COORDINATOR_HOST || currentSnapshot?.host || "127.0.0.1";

const server = http.createServer((req, res) => {
  void handleRequest(req, res).catch((error) => {
    log({
      level: "error",
      msg: "coordination request failed",
      error: String(error?.stack || error),
    });
    if (!res.headersSent) sendJson(res, 500, { error: { message: "coordination error" } });
    else res.destroy();
  });
});
server.requestTimeout = 0;
server.headersTimeout = 0;
server.timeout = 0;
server.keepAliveTimeout = 65_000;
server.on("error", (error) => {
  log({ level: "error", msg: "coordination server error", error: String(error?.message || error) });
});
server.listen(PORT, HOST, () => {
  log({ msg: "listening", host: HOST, port: PORT, runtime: RUNTIME_FILE });
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    quotaLedger.close();
    lockManager.close();
    server.close(() => process.exit(0));
  });
}
