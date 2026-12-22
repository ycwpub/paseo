#!/usr/bin/env node
/**
 * Paseo built-in transparent model aggregator runtime.
 *
 * This file is intentionally dependency-free and self-contained so it can be
 * installed into a private directory and keep running independently of Paseo.
 * It is a protocol-preserving reverse proxy; cross-protocol requests are
 * delegated to an on-demand installed LiteLLM child process on this same port.
 *
 * Configuration is a private runtime snapshot (runtime.json, mode 0600):
 * {
 *   host, port, maxBodyBytes,
 *   targets: [{ id, name, baseUrl, auth: { type, headerName?, valuePrefix?, secret? } }],
 *   routes:  [{ id, name, enabled, match, pattern, priority, targetId, modelOverride? }],
 *   defaultTargetId?
 * }
 *
 * The snapshot is re-read when its mtime changes, so routing edits apply to new
 * requests without restarting. Changing host/port requires restarting the process.
 */

import http from "node:http";
import https from "node:https";
import { spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { access, chmod, readFile, stat, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { fileURLToPath } from "node:url";
import path from "node:path";

const RUNNER_FILE = fileURLToPath(import.meta.url);
const __dirname = path.dirname(RUNNER_FILE);
const RUNTIME_FILE = process.env.AGGREGATOR_RUNTIME || path.join(__dirname, "runtime.json");
// Hash of the running script so Paseo can detect a service still running an
// older runner or reading another directory's runtime snapshot.
const RUNNER_HASH = await readFile(RUNNER_FILE)
  .then((source) => createHash("sha256").update(source).digest("hex"))
  .catch(() => undefined);

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

function log(event) {
  try {
    process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), ...event }) + "\n");
  } catch {
    /* ignore logging failures */
  }
}

function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

/* ----------------------------- routing (mirrors routing.ts) ------------- */

function wildcardToRegExp(pattern) {
  let source = "^";
  for (const char of pattern) {
    if (char === "*") source += ".*";
    else if (char === "?") source += ".";
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(source + "$");
}

function routeMatches(route, model) {
  if (!route.enabled) return false;
  if (route.match === "exact") return route.pattern === model;
  if (route.match === "prefix") return model.startsWith(route.pattern);
  if (route.match === "wildcard") return wildcardToRegExp(route.pattern).test(model);
  return false;
}

function mapUpstreamModelId(target, upstreamId) {
  const mapping = target.modelMapping;
  if (!mapping) return upstreamId;
  const renamed = (mapping.renames && mapping.renames[upstreamId]) || upstreamId;
  return `${mapping.prefix || ""}${renamed}`;
}

function resolveUpstreamModelId(target, exposedId) {
  const mapping = target.modelMapping;
  if (!mapping) return exposedId;
  let current = exposedId;
  const prefix = mapping.prefix || "";
  let stripped = false;
  if (prefix && current.startsWith(prefix)) {
    current = current.slice(prefix.length);
    stripped = true;
  }
  for (const [upstream, exposed] of Object.entries(mapping.renames || {})) {
    if (exposed === current) return upstream;
  }
  return stripped ? current : exposedId;
}

function orderedRoutes(routes) {
  return routes
    .map((route, index) => ({ route, index }))
    .filter(({ route }) => route.enabled)
    .sort((a, b) => b.route.priority - a.route.priority || a.index - b.index)
    .map(({ route }) => route);
}

function isTargetEnabled(target) {
  return !(target && target.match && target.match.enabled === false);
}

function fallbackTargetRoutes(snapshot) {
  const routes = [];
  (snapshot.targets || []).forEach((target, index) => {
    const match = target && target.match;
    if (!match || !isTargetEnabled(target)) return;
    routes.push({
      id: `target_match_${target.id}`,
      name: `${target.name || target.id} 匹配条件`,
      enabled: match.enabled !== false,
      match: match.match,
      pattern: match.pattern,
      priority: Number.isFinite(Number(match.priority)) ? Number(match.priority) : 1000 - index,
      targetId: target.id,
      ...(match.modelOverride ? { modelOverride: match.modelOverride } : {}),
      ...(match.quotaTpm ? { quotaTpm: match.quotaTpm } : {}),
      ...(match.quotaMaxConcurrency ? { quotaMaxConcurrency: match.quotaMaxConcurrency } : {}),
    });
  });
  return routes;
}

function effectiveRoutes(snapshot) {
  return [...(snapshot.routes || []), ...fallbackTargetRoutes(snapshot)];
}

function resolveRoute(snapshot, model) {
  if (typeof model === "string" && model.length > 0) {
    for (const route of orderedRoutes(effectiveRoutes(snapshot))) {
      if (!routeMatches(route, model)) continue;
      const target = (snapshot.targets || []).find((item) => item.id === route.targetId);
      if (!target || !isTargetEnabled(target)) continue;
      const upstreamModel = route.modelOverride || resolveUpstreamModelId(target, model);
      return { route, target, upstreamModel, modelChanged: upstreamModel !== model };
    }
    return null;
  }
  if (snapshot.defaultTargetId) {
    const target = (snapshot.targets || []).find((item) => item.id === snapshot.defaultTargetId);
    if (target && isTargetEnabled(target))
      return {
        route: { id: "__default__", name: "默认目标" },
        target,
        upstreamModel: "",
        modelChanged: false,
      };
  }
  return null;
}

const WIRE_API_PATHS = {
  ferry: {
    responses: "/responses",
    chat_completions: "/chat/completions",
    messages: "/messages",
  },
  ark: {
    responses: "/v3/responses",
    chat_completions: "/v3/chat/completions",
    messages: "/compatible/v1/messages",
  },
  custom: {
    responses: "/responses",
    chat_completions: "/chat/completions",
    messages: "/messages",
  },
};
const WIRE_APIS = new Set(["responses", "chat_completions", "messages"]);
const AGENT_TYPES = new Set(["codex", "claude", "traecli", "opencode"]);

function targetWireApis(target) {
  const list = Array.isArray(target?.wireApis)
    ? target.wireApis.filter((item) => WIRE_APIS.has(item))
    : [];
  const unique = [...new Set(list)];
  if (unique.length) return unique;
  if (target?.wireApi && WIRE_APIS.has(target.wireApi)) return [target.wireApi];
  return ["responses"];
}

function normalizeSourceBasePath(sourceType, basePath) {
  let pathname = String(basePath || "").replace(/\/+$/u, "");
  if (sourceType === "ark") {
    if (pathname.endsWith("/v3")) pathname = pathname.slice(0, -3);
    else if (pathname.endsWith("/compatible/v1"))
      pathname = pathname.slice(0, -"/compatible/v1".length);
  }
  return pathname.replace(/\/+$/u, "");
}

function resolveSourceTargetUrl(target, wireApi, search) {
  if (!target || !target.sourceType) return null;
  const mapping = WIRE_API_PATHS[target.sourceType];
  if (!mapping) return null;
  const protocol = wireApi && mapping[wireApi] ? wireApi : "responses";
  const base = new URL(target.baseUrl);
  const basePath = normalizeSourceBasePath(target.sourceType, base.pathname);
  const out = new URL(base.origin);
  out.pathname = `${basePath}${mapping[protocol]}` || "/";
  out.search = search || "";
  return out;
}

function resolveForwardTargetUrl(target, inboundWireApi, incomingUrl, upstreamPathname) {
  const upstreamWireApi = inboundWireApi || targetWireApis(target)[0] || "responses";
  return (
    resolveSourceTargetUrl(target, upstreamWireApi, incomingUrl.search) ||
    buildUpstreamUrl(target.baseUrl, upstreamPathname || incomingUrl.pathname, incomingUrl.search)
  );
}

function buildUpstreamUrl(baseUrl, incomingPathname, search) {
  const base = new URL(baseUrl);
  const basePath = base.pathname.replace(/\/+$/, "");
  let suffix = incomingPathname;
  if (suffix === "/v1") suffix = "/";
  else if (suffix.startsWith("/v1/")) suffix = suffix.slice(3);
  if (!suffix.startsWith("/")) suffix = "/" + suffix;
  const out = new URL(base.origin);
  out.pathname = basePath + suffix || "/";
  out.search = search || "";
  return out;
}

/* ----------------------------- snapshot loading ------------------------- */

let currentSnapshot = null;
let snapshotMtimeMs = 0;
let snapshotRevision = 0;

async function loadSnapshot(force = false) {
  try {
    const info = await stat(RUNTIME_FILE);
    if (!force && currentSnapshot && info.mtimeMs === snapshotMtimeMs) return currentSnapshot;
    const raw = await readFile(RUNTIME_FILE, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.targets) || !Array.isArray(parsed.routes)) {
      throw new Error("runtime snapshot missing targets/routes");
    }
    currentSnapshot = parsed;
    snapshotMtimeMs = info.mtimeMs;
    snapshotRevision += 1;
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

/* --------------------------------- quota --------------------------------- */

const QUOTA_WINDOW_MS = Number(process.env.AGGREGATOR_QUOTA_WINDOW_MS || 60_000);
const QUOTA_LEASE_TTL_MS = Number(process.env.AGGREGATOR_QUOTA_LEASE_TTL_MS || 600_000);
const LOCK_LEASE_TTL_MS = Number(process.env.AGGREGATOR_LOCK_TTL_MS || 600_000);
const DEFAULT_UPSTREAM_IDLE_TIMEOUT_MS = 120_000;
const UPSTREAM_IDLE_TIMEOUT_MS = (() => {
  const configured = Number(process.env.AGGREGATOR_UPSTREAM_IDLE_TIMEOUT_MS);
  return Number.isFinite(configured) && configured >= 0
    ? Math.floor(configured)
    : DEFAULT_UPSTREAM_IDLE_TIMEOUT_MS;
})();
const COORDINATION_CONTROL_PREFIX = "/model/control";
const QUOTA_COORDINATOR_PATHS = {
  acquire: `${COORDINATION_CONTROL_PREFIX}/quota/acquire`,
  settle: `${COORDINATION_CONTROL_PREFIX}/quota/settle`,
  release: `${COORDINATION_CONTROL_PREFIX}/quota/release`,
  health: `${COORDINATION_CONTROL_PREFIX}/quota/health`,
};
const LOCK_COORDINATOR_PATHS = {
  acquire: `${COORDINATION_CONTROL_PREFIX}/locks/acquire`,
  renew: `${COORDINATION_CONTROL_PREFIX}/locks/renew`,
  release: `${COORDINATION_CONTROL_PREFIX}/locks/release`,
  health: `${COORDINATION_CONTROL_PREFIX}/locks/health`,
};
const CONCURRENCY_COORDINATOR_PATH = `${COORDINATION_CONTROL_PREFIX}/concurrency`;
const USAGE_BUCKET_MS = (() => {
  const configured = Number(process.env.AGGREGATOR_USAGE_BUCKET_MS);
  return Number.isFinite(configured) && configured > 0 ? Math.floor(configured) : 60_000;
})();
const USAGE_RECENT_WINDOW_MS = (() => {
  const configured = Number(process.env.AGGREGATOR_USAGE_RECENT_WINDOW_MS);
  return Number.isFinite(configured) && configured > 0 ? Math.floor(configured) : 60_000;
})();
const USAGE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** Per-model settled token history used by dynamic concurrency tiers. */
class ModelUsageTracker {
  constructor() {
    this.buckets = new Map();
  }

  record(groupId, tokens) {
    const id = String(groupId || "");
    const value = Number(tokens);
    if (!id || !Number.isFinite(value) || value <= 0) return;
    const now = Date.now();
    let bucket = this.buckets.get(id);
    if (!bucket) {
      bucket = { samples: new Map(), recent: [] };
      this.buckets.set(id, bucket);
    }
    const slot = Math.floor(now / USAGE_BUCKET_MS) * USAGE_BUCKET_MS;
    bucket.samples.set(slot, (bucket.samples.get(slot) || 0) + value);
    bucket.recent.push({ at: now, tokens: value });
    const recentCutoff = now - USAGE_RECENT_WINDOW_MS;
    while (bucket.recent.length && bucket.recent[0].at <= recentCutoff) bucket.recent.shift();
    const retentionCutoff = now - USAGE_RETENTION_MS;
    for (const at of bucket.samples.keys()) {
      if (at <= retentionCutoff) bucket.samples.delete(at);
    }
  }

  recentTokens(groupId) {
    const bucket = this.buckets.get(String(groupId || ""));
    if (!bucket) return 0;
    const cutoff = Date.now() - USAGE_RECENT_WINDOW_MS;
    while (bucket.recent.length && bucket.recent[0].at <= cutoff) bucket.recent.shift();
    let total = 0;
    for (const entry of bucket.recent) total += entry.tokens;
    return total;
  }

  percentileRate(groupId, { from, to, percentile, limitTokens }) {
    const bucket = this.buckets.get(String(groupId || ""));
    if (!bucket || !Number.isFinite(limitTokens) || limitTokens <= 0) return 0;
    const rates = [];
    for (const [at, tokens] of bucket.samples) {
      if (at + USAGE_BUCKET_MS <= from || at > to) continue;
      if (tokens > 0) rates.push(tokens / limitTokens);
    }
    if (!rates.length) return 0;
    rates.sort((a, b) => a - b);
    const rank = Math.min(
      rates.length - 1,
      Math.max(0, Math.ceil((percentile / 100) * rates.length) - 1),
    );
    return rates[rank] || 0;
  }
}
const modelUsageTracker = new ModelUsageTracker();

function normalizeCoordinatorPathname(pathname) {
  if (pathname.startsWith(`${COORDINATION_CONTROL_PREFIX}/`)) return pathname;
  // Legacy coordination routes served before control endpoints moved under /model/control.
  if (pathname.startsWith("/__paseo/")) {
    return `${COORDINATION_CONTROL_PREFIX}/${pathname.slice("/__paseo/".length)}`;
  }
  return pathname;
}
const MAX_SLICE_TIMEOUT_MS = 300_000;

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

  _grant(group, groupId, tokens, now, limitTokens) {
    const leaseId = this._newLeaseId();
    const entry = {
      tokens,
      limitTokens: Number.isFinite(limitTokens) && limitTokens > 0 ? limitTokens : 0,
      expiresAt: now + QUOTA_LEASE_TTL_MS,
      pending: true,
      settled: false,
    };
    group.entries.set(leaseId, entry);
    this.leaseIndex.set(leaseId, { groupId, leaseId, entry });
    return leaseId;
  }

  usageTokens(groupId) {
    const group = this.groups.get(String(groupId || ""));
    if (!group) return 0;
    this._prune(group, Date.now());
    return this._used(group);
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
      const leaseId = this._grant(
        group,
        normalized.groupId,
        normalized.tokens,
        now,
        normalized.limit,
      );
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
        const onAbort = () => {
          waiter.finish({
            status: "cancelled",
            waitedMs: Date.now() - waiter.startedAt,
          });
          this._refresh();
        };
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
    if (Number.isFinite(numeric)) {
      record.entry.tokens = Math.max(0, Math.ceil(numeric));
    }
    if (!record.entry.settled) {
      record.entry.settled = true;
      modelUsageTracker.record(record.groupId, record.entry.tokens);
    }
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
          const leaseId = this._grant(group, groupId, waiter.tokens, now, waiter.limit);
          used += waiter.tokens;
          waiter.finish({
            status: "granted",
            leaseId,
            waitedMs: now - waiter.startedAt,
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
      for (const waiter of group.waiters) {
        waiter.finish({ status: "cancelled" });
      }
    }
  }
}

class LockManager {
  constructor() {
    this.keys = new Map();
    this.leaseIndex = new Map();
    this.limits = new Map();
    this.counter = 0;
    this.timer = null;
    this.closed = false;
  }

  setLimit(key, limit) {
    const id = String(key || "").slice(0, 256);
    const value = Math.floor(Number(limit));
    if (!id || !Number.isFinite(value) || value <= 0) return;
    const previous = this.limits.get(id);
    if (previous === value) return;
    this.limits.set(id, value);
    this._refresh();
  }

  _effectiveLimit(key, requestedLimit) {
    const current = this.limits.get(key);
    return Number.isFinite(current) && current > 0
      ? Math.min(requestedLimit, current)
      : requestedLimit;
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

  acquire({ key, limit, ttlMs, timeoutMs, priority, signal }) {
    const normalized = {
      key: String(key || "").slice(0, 256),
      limit: Math.max(1, Math.floor(Number(limit) || 0)),
      ttlMs: Math.max(1000, Math.floor(Number(ttlMs) || 600_000)),
      timeoutMs: Math.max(0, Math.floor(Number(timeoutMs) || 0)),
      priority: Math.max(0, Math.floor(Number(priority) || 0)),
    };
    if (!normalized.key || !Number.isFinite(Number(limit))) {
      return Promise.resolve({ status: "invalid" });
    }
    if (signal?.aborted) return Promise.resolve({ status: "cancelled" });
    const state = this._state(normalized.key);
    const now = Date.now();
    this._prune(state, now);
    const effectiveLimit = this._effectiveLimit(normalized.key, normalized.limit);
    if (state.leases.size < effectiveLimit) {
      return Promise.resolve({
        status: "granted",
        ...this._grant(state, normalized.key, normalized.ttlMs, now),
      });
    }
    return new Promise((resolve) => {
      this.counter += 1;
      const waiter = {
        key: normalized.key,
        limit: normalized.limit,
        ttlMs: normalized.ttlMs,
        priority: normalized.priority,
        seq: this.counter,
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
      state.waiters.sort((a, b) => b.priority - a.priority || a.seq - b.seq);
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
        if (state.leases.size < this._effectiveLimit(key, waiter.limit)) {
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

function estimateRequestTokens(body, outputReserveTokens) {
  const raw = body.toString("utf8");
  // Image payloads can be huge but cost a bounded number of tokens; strip them
  // so the estimator does not over-reserve the entire window for one image.
  const stripped = raw
    .replace(/data:[^"\\\s]+/g, "data:blob")
    .replace(/[A-Za-z0-9+/=]{4096,}/g, "");
  let cjk = 0;
  let other = 0;
  for (const char of stripped) {
    const codePoint = char.codePointAt(0) || 0;
    if (codePoint >= 0x2e80) cjk += 1;
    else other += 1;
  }
  const inputTokens = Math.max(1, cjk + Math.ceil(other / 4));
  const cap =
    Number.isFinite(Number(outputReserveTokens)) && Number(outputReserveTokens) >= 0
      ? Math.floor(Number(outputReserveTokens))
      : 4096;
  let requested;
  try {
    const json = JSON.parse(raw);
    if (json && typeof json === "object") {
      requested =
        json.max_output_tokens ?? json.max_completion_tokens ?? json.max_tokens ?? undefined;
    }
  } catch {
    /* non-JSON request: keep the configured reserve */
  }
  const outputReserveTokensResolved =
    typeof requested === "number" && requested > 0 ? Math.min(Math.floor(requested), cap) : cap;
  return { inputTokens, outputReserveTokens: outputReserveTokensResolved };
}

function numberOrZero(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function extractUsageTotal(usage) {
  if (!usage || typeof usage !== "object") return undefined;
  const input =
    numberOrZero(usage.input_tokens) +
    numberOrZero(usage.cache_creation_input_tokens) +
    numberOrZero(usage.cache_read_input_tokens);
  const output = numberOrZero(usage.output_tokens);
  const prompt = numberOrZero(usage.prompt_tokens);
  const completion = numberOrZero(usage.completion_tokens);
  const total = numberOrZero(usage.total_tokens);
  if (total > 0) return total;
  if (input > 0 || output > 0) return input + output;
  if (prompt > 0 || completion > 0) return prompt + completion;
  return undefined;
}

function messagesUsageFrom(usage) {
  if (!usage || typeof usage !== "object") return undefined;
  return {
    input:
      numberOrZero(usage.input_tokens) +
      numberOrZero(usage.cache_creation_input_tokens) +
      numberOrZero(usage.cache_read_input_tokens),
    output: numberOrZero(usage.output_tokens),
  };
}

function isResponseCompletionType(type) {
  return (
    type === "response.completed" || type === "response.incomplete" || type === "response.failed"
  );
}

function recordResponseUsage(state, obj) {
  let usage;
  if (isResponseCompletionType(obj.type)) usage = obj.response?.usage ?? obj.usage;
  if (obj.object === "response") usage = obj.usage;
  if (!usage) return;
  const total = extractUsageTotal(usage);
  if (total !== undefined) state.responseTotal = total;
}

function recordMessagesUsage(state, obj) {
  const type = obj.type;
  if (type === "message_start" || type === "message") {
    const usage = messagesUsageFrom(type === "message_start" ? obj.message?.usage : obj.usage);
    if (!usage) return;
    state.sawMessages = true;
    state.messagesInput = usage.input;
    state.messagesOutput = Math.max(state.messagesOutput, usage.output);
    return;
  }
  if (type === "message_delta") {
    const usage = messagesUsageFrom(obj.usage);
    if (usage) state.messagesOutput = Math.max(state.messagesOutput, usage.output);
  }
}

function isChatUsageObject(obj) {
  if (!obj.usage || typeof obj.usage !== "object") return false;
  return (
    obj.object === "chat.completion" ||
    obj.object === "chat.completion.chunk" ||
    Array.isArray(obj.choices)
  );
}

function recordChatUsage(state, obj) {
  if (!isChatUsageObject(obj)) return;
  const total = extractUsageTotal(obj.usage);
  if (total !== undefined) state.chatTotal = total;
}

function inspectUsageFrame(state, obj) {
  if (!obj || typeof obj !== "object") return;
  recordResponseUsage(state, obj);
  recordMessagesUsage(state, obj);
  recordChatUsage(state, obj);
}

function createUsageCollector(contentType) {
  const isSse = String(contentType || "")
    .toLowerCase()
    .includes("text/event-stream");
  let buffer = "";
  let jsonText = "";
  const state = {
    responseTotal: undefined,
    chatTotal: undefined,
    messagesInput: 0,
    messagesOutput: 0,
    sawMessages: false,
  };

  function inspectDataLine(line) {
    const trimmed = line.endsWith("\r") ? line.slice(0, -1) : line;
    if (!trimmed.startsWith("data:")) return;
    const data = trimmed.slice(5).trim();
    if (!data || data === "[DONE]") return;
    try {
      inspectUsageFrame(state, JSON.parse(data));
    } catch {
      /* ignore keepalive or malformed frames */
    }
  }

  return {
    feed(chunk) {
      const text = chunk.toString("utf8");
      if (!isSse) {
        if (jsonText.length < 2_000_000) jsonText += text;
        return;
      }
      buffer += text;
      let newlineIndex = buffer.indexOf("\n");
      while (newlineIndex >= 0) {
        inspectDataLine(buffer.slice(0, newlineIndex));
        buffer = buffer.slice(newlineIndex + 1);
        newlineIndex = buffer.indexOf("\n");
      }
      if (buffer.length > 1_000_000) buffer = buffer.slice(-1000);
    },
    finish() {
      if (isSse) {
        if (buffer.trim()) inspectDataLine(buffer);
      } else if (jsonText) {
        try {
          inspectUsageFrame(state, JSON.parse(jsonText));
        } catch {
          /* ignore non-JSON bodies */
        }
      }
      if (state.sawMessages && (state.messagesInput > 0 || state.messagesOutput > 0)) {
        return state.messagesInput + state.messagesOutput;
      }
      if (state.responseTotal !== undefined) return state.responseTotal;
      if (state.chatTotal !== undefined) return state.chatTotal;
      return undefined;
    },
  };
}

function quotaSettings(snapshot, source) {
  const quota = snapshot?.quota || {};
  const coordination = snapshot?.coordination || {};
  const safetyRatio =
    Number.isFinite(Number(quota.safetyRatio)) && Number(quota.safetyRatio) > 0
      ? Number(quota.safetyRatio)
      : 0.85;
  const outputReserveTokens = Number.isFinite(Number(quota.outputReserveTokens))
    ? Math.max(0, Math.floor(Number(quota.outputReserveTokens)))
    : 4096;
  const modelWaitMs = Number(coordination.tpmWaitMs);
  const configuredWaitMs = Number(quota.maxWaitMs);
  const defaultWaitMs = 24 * 60 * 60 * 1000;
  const configured =
    Number.isFinite(configuredWaitMs) && configuredWaitMs >= 0
      ? Math.floor(configuredWaitMs)
      : defaultWaitMs;
  const model =
    Number.isFinite(modelWaitMs) && modelWaitMs >= 0 ? Math.floor(modelWaitMs) : configured;
  const maxWaitMs = source === "model" ? model : configured;
  return { safetyRatio, outputReserveTokens, maxWaitMs };
}

function resolveModelQuota(snapshot, resolved, body, incomingModel) {
  const limits = Array.isArray(snapshot?.modelLimits) ? snapshot.modelLimits : [];
  if (!limits.length) return undefined;
  const names = new Set();
  if (typeof resolved?.upstreamModel === "string" && resolved.upstreamModel)
    names.add(resolved.upstreamModel);
  if (typeof incomingModel === "string" && incomingModel) names.add(incomingModel);
  if (!names.size) return undefined;
  for (const limit of limits) {
    if (!limit || typeof limit !== "object") continue;
    const models = Array.isArray(limit.models) ? limit.models : [];
    if (!models.some((name) => typeof name === "string" && names.has(name))) continue;
    const tpm = Number(limit.tokensPerMinute);
    if (!Number.isFinite(tpm) || tpm <= 0) continue;
    const settings = quotaSettings(snapshot, "model");
    const limitTokens = Math.max(1, Math.floor(tpm * settings.safetyRatio));
    const maxWaitMs =
      Number.isFinite(Number(limit.maxWaitMs)) && Number(limit.maxWaitMs) >= 0
        ? Math.floor(Number(limit.maxWaitMs))
        : settings.maxWaitMs;
    const estimate = estimateRequestTokens(body, settings.outputReserveTokens);
    const tokens = Math.min(
      limitTokens,
      Math.max(1, estimate.inputTokens + estimate.outputReserveTokens),
    );
    return {
      source: "model",
      groupId: String(limit.key || `model:${[...names][0]}`),
      limitTokens,
      maxWaitMs,
      tokens,
      estimate,
    };
  }
  return undefined;
}

function modelQuotaBucketId(target, upstreamModel) {
  const targetId = String(target?.id || "target");
  const baseUrl = String(target?.baseUrl || "").replace(/\/+$/u, "");
  const model = String(upstreamModel || "__default__");
  const digest = createHash("sha256")
    .update(`${targetId}\n${baseUrl}\n${model}`)
    .digest("hex")
    .slice(0, 24);
  return `model:${targetId.slice(0, 96)}:${digest}`;
}

function resolveTargetModelQuota(snapshot, resolved, body, incomingModel) {
  const target = resolved?.target;
  if (!target) return undefined;
  const upstreamModel =
    (typeof resolved.upstreamModel === "string" && resolved.upstreamModel) || incomingModel || "";
  const quotas =
    target.modelQuotas && typeof target.modelQuotas === "object" ? target.modelQuotas : {};
  let tpm = upstreamModel ? Number(quotas[upstreamModel]) : Number.NaN;
  if (!Number.isFinite(tpm) || tpm <= 0) {
    tpm = Number(resolved?.route?.quotaTpm);
  }
  if (!Number.isFinite(tpm) || tpm <= 0) return undefined;
  const settings = quotaSettings(snapshot, "target-model");
  const limitTokens = Math.max(1, Math.floor(tpm * settings.safetyRatio));
  const estimate = estimateRequestTokens(body, settings.outputReserveTokens);
  const tokens = Math.min(
    limitTokens,
    Math.max(1, estimate.inputTokens + settings.outputReserveTokens),
  );
  return {
    source: "target-model",
    groupId: modelQuotaBucketId(target, upstreamModel),
    limitTokens,
    maxWaitMs: settings.maxWaitMs,
    tokens,
    estimate,
  };
}

function concurrencyLockId(target, upstreamModel) {
  return modelQuotaBucketId(target, upstreamModel).replace(/^model:/u, "lock:");
}

function coordinationLockTimeoutMs(snapshot) {
  const coordination = snapshot?.coordination || {};
  const configured = Number(coordination.lockWaitMs);
  return Number.isFinite(configured) && configured >= 0
    ? Math.floor(configured)
    : 24 * 60 * 60 * 1000;
}

const DEFAULT_DYNAMIC_CONCURRENCY_TIERS = [
  { usageRatePercent: 10, concurrency: 5 },
  { usageRatePercent: 20, concurrency: 3 },
  { usageRatePercent: 30, concurrency: 2 },
  { usageRatePercent: 100, concurrency: 1 },
];

function dynamicConcurrencyConfig(raw) {
  if (!raw || raw.enabled !== true) return null;
  const clampInt = (value, fallback, min, max) => {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return fallback;
    return Math.max(min, Math.min(max, Math.floor(numeric)));
  };
  const updateIntervalMs = clampInt(
    raw.updateIntervalMs,
    60 * 60 * 1000,
    1000,
    7 * 24 * 60 * 60 * 1000,
  );
  const windowMs = clampInt(raw.windowMs, 60 * 60 * 1000, 1000, 7 * 24 * 60 * 60 * 1000);
  const percentile = clampInt(raw.percentile, 90, 1, 100);
  const tiers = [];
  for (const tier of Array.isArray(raw.tiers) ? raw.tiers : []) {
    const usageRatePercent = Number(tier?.usageRatePercent);
    const concurrency = Math.floor(Number(tier?.concurrency));
    if (
      Number.isFinite(usageRatePercent) &&
      usageRatePercent >= 0 &&
      usageRatePercent <= 100 &&
      Number.isFinite(concurrency) &&
      concurrency >= 1
    ) {
      tiers.push({ usageRatePercent, concurrency });
    }
  }
  tiers.sort((a, b) => a.usageRatePercent - b.usageRatePercent);
  for (let index = 1; index < tiers.length; index += 1) {
    tiers[index].concurrency = Math.min(tiers[index].concurrency, tiers[index - 1].concurrency);
  }
  const resolvedTiers = tiers.length
    ? tiers
    : DEFAULT_DYNAMIC_CONCURRENCY_TIERS.map((tier) => ({
        usageRatePercent: tier.usageRatePercent,
        concurrency: tier.concurrency,
      }));
  return { updateIntervalMs, windowMs, percentile, tiers: resolvedTiers };
}

function targetModelDynamicConcurrencyConfig(target, model) {
  const map = target?.modelDynamicConcurrency;
  if (!map || typeof map !== "object" || !model) return null;
  return dynamicConcurrencyConfig(map[model]);
}

function snapshotModelDynamicConcurrencyConfig(snapshot, model) {
  const targets = Array.isArray(snapshot?.targets) ? snapshot.targets : [];
  for (const target of targets) {
    if (!target || !isTargetEnabled(target)) continue;
    const config = targetModelDynamicConcurrencyConfig(target, model);
    if (config) return config;
  }
  return null;
}

function tierIndexForRatePercent(tiers, ratePercent) {
  for (let index = 0; index < tiers.length; index += 1) {
    if (ratePercent <= tiers[index].usageRatePercent) return index;
  }
  return tiers.length - 1;
}

/** Derives concurrency limits from TPM usage rate with scheduled p90 updates and immediate downgrades. */
class DynamicConcurrencyPolicy {
  constructor() {
    this.states = new Map();
  }

  evaluate({ key, buckets, staticLimit, config }) {
    if (!config || !buckets.length) return staticLimit;
    const valid = buckets.filter(
      (bucket) =>
        bucket && bucket.bucketId && Number.isFinite(bucket.limitTokens) && bucket.limitTokens > 0,
    );
    if (!valid.length) return staticLimit;
    const now = Date.now();
    const signature = JSON.stringify({
      updateIntervalMs: config.updateIntervalMs,
      windowMs: config.windowMs,
      percentile: config.percentile,
      tiers: config.tiers,
      buckets: valid.map((bucket) => [bucket.bucketId, bucket.limitTokens]),
    });
    let state = this.states.get(key);
    if (!state || state.signature !== signature) {
      state = { signature, tierIndex: -1, limit: null, nextUpdateAt: 0 };
      this.states.set(key, state);
    }
    if (state.limit === null || now >= state.nextUpdateAt) {
      const rate = this.percentileRate(valid, config, now);
      const tierIndex = tierIndexForRatePercent(config.tiers, rate * 100);
      const nextLimit = config.tiers[tierIndex].concurrency;
      const previous = state.limit;
      state.tierIndex = tierIndex;
      state.limit = nextLimit;
      state.nextUpdateAt = now + config.updateIntervalMs;
      if (previous !== nextLimit) {
        log({
          level: "info",
          msg: "dynamic concurrency update",
          key,
          source: "schedule",
          limit: nextLimit,
          ...(previous === null ? {} : { previous }),
          usageRatePercent: Number((rate * 100).toFixed(2)),
          percentile: config.percentile,
          tierIndex,
        });
      }
    }
    const currentRate = this.currentRate(valid);
    const currentTierIndex = tierIndexForRatePercent(config.tiers, currentRate * 100);
    if (currentTierIndex > state.tierIndex) {
      const nextLimit = Math.min(state.limit, config.tiers[currentTierIndex].concurrency);
      if (nextLimit < state.limit) {
        log({
          level: "info",
          msg: "dynamic concurrency downgrade",
          key,
          source: "spike",
          limit: nextLimit,
          previous: state.limit,
          usageRatePercent: Number((currentRate * 100).toFixed(2)),
          tierIndex: currentTierIndex,
        });
        state.limit = nextLimit;
      }
      state.tierIndex = currentTierIndex;
    }
    const dynamicLimit = state.limit;
    if (Number.isFinite(staticLimit) && staticLimit > 0) {
      return Math.min(staticLimit, dynamicLimit);
    }
    return dynamicLimit;
  }

  percentileRate(buckets, config, now) {
    const from = now - config.windowMs;
    let maxRate = 0;
    for (const bucket of buckets) {
      const rate = modelUsageTracker.percentileRate(bucket.bucketId, {
        from,
        to: now,
        percentile: config.percentile,
        limitTokens: bucket.limitTokens,
      });
      if (rate > maxRate) maxRate = rate;
    }
    return maxRate;
  }

  currentRate(buckets) {
    let maxRate = 0;
    for (const bucket of buckets) {
      const tokens = Math.max(
        quotaLedger.usageTokens(bucket.bucketId),
        modelUsageTracker.recentTokens(bucket.bucketId),
      );
      const rate = tokens / bucket.limitTokens;
      if (rate > maxRate) maxRate = rate;
    }
    return maxRate;
  }
}
const dynamicConcurrencyPolicy = new DynamicConcurrencyPolicy();

function targetConcurrencyModels(target) {
  const models = new Set();
  for (const model of Object.keys(target?.modelConcurrency || {})) {
    if (model) models.add(model);
  }
  for (const model of Object.keys(target?.modelQuotas || {})) {
    if (model) models.add(model);
  }
  for (const model of Array.isArray(target?.models) ? target.models : []) {
    if (typeof model === "string" && model) models.add(model);
    else if (model && typeof model === "object" && typeof model.endpoint === "string") {
      models.add(model.endpoint);
    }
  }
  return [...models];
}

function modelAliasesForTarget(target, upstreamModel, routes) {
  const aliases = new Set();
  if (upstreamModel) aliases.add(upstreamModel);
  const exposed = mapUpstreamModelId(target, upstreamModel);
  if (exposed) aliases.add(exposed);
  for (const route of routes) {
    if (!route || route.enabled === false || route.targetId !== target.id) continue;
    if (route.modelOverride === upstreamModel) {
      if (route.match === "exact" && typeof route.pattern === "string") aliases.add(route.pattern);
      continue;
    }
    if (routeMatches(route, exposed)) aliases.add(exposed);
  }
  return aliases;
}

// oxlint-disable-next-line complexity -- Resolves the TPM bucket from injected limits, target quotas or route fallback.
function resolveConcurrencyBinding(snapshot, target, upstreamModel, aliases, routes) {
  const settings = quotaSettings(snapshot, "target-model");
  const names = new Set([upstreamModel, ...aliases]);
  for (const limit of Array.isArray(snapshot?.modelLimits) ? snapshot.modelLimits : []) {
    if (!limit || typeof limit !== "object") continue;
    const models = Array.isArray(limit.models) ? limit.models : [];
    if (!models.some((name) => typeof name === "string" && names.has(name))) continue;
    const tpm = Number(limit.tokensPerMinute);
    if (!Number.isFinite(tpm) || tpm <= 0) continue;
    return {
      bucketId: String(limit.key || `model:${upstreamModel}`),
      limitTokens: Math.max(1, Math.floor(tpm * settings.safetyRatio)),
    };
  }
  if (snapshot?.quota?.enabled !== true) return undefined;
  const quotas =
    target.modelQuotas && typeof target.modelQuotas === "object" ? target.modelQuotas : {};
  let tpm = upstreamModel ? Number(quotas[upstreamModel]) : Number.NaN;
  if (!Number.isFinite(tpm) || tpm <= 0) {
    const exposed = mapUpstreamModelId(target, upstreamModel);
    for (const route of routes) {
      if (!route || route.enabled === false || route.targetId !== target.id) continue;
      const routeTpm = Number(route.quotaTpm);
      if (!Number.isFinite(routeTpm) || routeTpm <= 0) continue;
      if (route.modelOverride === upstreamModel || routeMatches(route, exposed)) {
        tpm = routeTpm;
        break;
      }
    }
  }
  if (!Number.isFinite(tpm) || tpm <= 0) return undefined;
  return {
    bucketId: modelQuotaBucketId(target, upstreamModel),
    limitTokens: Math.max(1, Math.floor(tpm * settings.safetyRatio)),
  };
}

function staticTargetConcurrencyLimit(target, model, routes) {
  const limits =
    target.modelConcurrency && typeof target.modelConcurrency === "object"
      ? target.modelConcurrency
      : {};
  let limit = model ? Number(limits[model]) : Number.NaN;
  if (Number.isFinite(limit) && limit > 0) return Math.max(1, Math.floor(limit));
  const exposed = mapUpstreamModelId(target, model);
  for (const route of routes) {
    if (!route || route.enabled === false || route.targetId !== target.id) continue;
    const routeLimit = Number(route.quotaMaxConcurrency);
    if (!Number.isFinite(routeLimit) || routeLimit <= 0) continue;
    if (route.modelOverride === model || routeMatches(route, exposed)) {
      return Math.max(1, Math.floor(routeLimit));
    }
  }
  return undefined;
}

// oxlint-disable-next-line complexity -- Merges target models, injected limits and aliases into grant candidates.
function collectConcurrencyGrantCandidates(snapshot) {
  const targets = Array.isArray(snapshot?.targets) ? snapshot.targets : [];
  const routes = effectiveRoutes(snapshot);
  const candidates = new Map();
  const add = (key, models, staticLimit, bucket, config) => {
    let entry = candidates.get(key);
    if (!entry) {
      entry = { key, models: new Set(), staticLimit: undefined, buckets: [], config: null };
      candidates.set(key, entry);
    }
    if (config && !entry.config) entry.config = config;
    for (const model of models) entry.models.add(model);
    if (Number.isFinite(staticLimit) && staticLimit > 0) {
      const value = Math.max(1, Math.floor(staticLimit));
      entry.staticLimit =
        entry.staticLimit === undefined ? value : Math.min(entry.staticLimit, value);
    }
    if (bucket) {
      const existing = entry.buckets.find((item) => item.bucketId === bucket.bucketId);
      if (existing) existing.limitTokens = Math.min(existing.limitTokens, bucket.limitTokens);
      else entry.buckets.push({ ...bucket });
    }
  };
  for (const target of targets) {
    if (!target || !isTargetEnabled(target)) continue;
    const limits =
      target.modelConcurrency && typeof target.modelConcurrency === "object"
        ? target.modelConcurrency
        : {};
    for (const model of targetConcurrencyModels(target)) {
      const rawLimit = Number(limits[model]);
      const staticLimit =
        Number.isFinite(rawLimit) && rawLimit > 0 ? Math.max(1, Math.floor(rawLimit)) : undefined;
      const config = targetModelDynamicConcurrencyConfig(target, model);
      const aliases = modelAliasesForTarget(target, model, routes);
      const binding = config
        ? resolveConcurrencyBinding(snapshot, target, model, aliases, routes)
        : undefined;
      if (!config && staticLimit === undefined) continue;
      if (config && staticLimit === undefined && !binding) continue;
      add(`turn:model:${model}`, aliases, staticLimit, binding, config);
    }
  }
  const settings = quotaSettings(snapshot, "model");
  for (const limit of Array.isArray(snapshot?.modelLimits) ? snapshot.modelLimits : []) {
    if (!limit || typeof limit !== "object") continue;
    const models = Array.isArray(limit.models)
      ? limit.models.filter((model) => typeof model === "string" && model)
      : [];
    const tpm = Number(limit.tokensPerMinute);
    if (!models.length || !Number.isFinite(tpm) || tpm <= 0) continue;
    const config = snapshotModelDynamicConcurrencyConfig(snapshot, models[0]);
    if (!config) continue;
    const key = `turn:model:${models[0]}`;
    add(
      key,
      models,
      undefined,
      {
        bucketId: String(limit.key || key),
        limitTokens: Math.max(1, Math.floor(tpm * settings.safetyRatio)),
      },
      config,
    );
  }
  return { candidates };
}

/**
 * Model-level concurrency grants consumed by Paseo clients before starting an
 * agent turn. Granularity is the upstream model ID; exposed aliases are included
 * so callers can match the model name they send to the proxy.
 */
function resolveModelConcurrencyGrants(snapshot) {
  if (snapshot?.quota?.concurrencyEnabled !== true) return [];
  const { candidates } = collectConcurrencyGrantCandidates(snapshot);
  const grants = [];
  for (const entry of candidates.values()) {
    let limit = entry.staticLimit;
    if (entry.config && entry.buckets.length) {
      limit = dynamicConcurrencyPolicy.evaluate({
        key: entry.key,
        buckets: entry.buckets,
        staticLimit: entry.staticLimit,
        config: entry.config,
      });
    }
    if (!Number.isFinite(limit) || limit <= 0) continue;
    grants.push({
      key: entry.key,
      limit: Math.max(1, Math.floor(limit)),
      models: [...entry.models],
    });
  }
  return grants;
}

// oxlint-disable-next-line complexity -- Syncs client grants and request-level lock limits in one pass.
function syncDynamicConcurrencyLimits(snapshot) {
  if (!snapshot || snapshot.quota?.concurrencyEnabled !== true) return;
  const grants = resolveModelConcurrencyGrants(snapshot);
  for (const grant of grants) lockManager.setLimit(grant.key, grant.limit);
  if (snapshot.quota?.concurrencyOwner === "client") return;
  const routes = effectiveRoutes(snapshot);
  for (const target of Array.isArray(snapshot?.targets) ? snapshot.targets : []) {
    if (!target || !isTargetEnabled(target)) continue;
    for (const model of targetConcurrencyModels(target)) {
      const key = concurrencyLockId(target, model);
      const staticLimit = staticTargetConcurrencyLimit(target, model, routes);
      const config = targetModelDynamicConcurrencyConfig(target, model);
      if (!config && staticLimit === undefined) continue;
      const aliases = modelAliasesForTarget(target, model, routes);
      const binding = config
        ? resolveConcurrencyBinding(snapshot, target, model, aliases, routes)
        : undefined;
      if (config && staticLimit === undefined && !binding) continue;
      let limit = staticLimit;
      if (config && binding) {
        limit = dynamicConcurrencyPolicy.evaluate({
          key,
          buckets: [binding],
          staticLimit,
          config,
        });
      }
      if (Number.isFinite(limit) && limit > 0) lockManager.setLimit(key, limit);
    }
  }
}

// oxlint-disable-next-line complexity -- Combines static limits and dynamic tiers for one routed request.
function resolveModelConcurrency(snapshot, resolved, incomingModel) {
  if (snapshot?.quota?.concurrencyEnabled !== true) return undefined;
  // Client-owned model concurrency: Paseo acquires the model-level turn lock
  // before starting a turn, so the proxy must not add a second request-level lock
  // on the same permit (it would deadlock or double-serialize).
  if (snapshot?.quota?.concurrencyOwner === "client") return undefined;
  const target = resolved?.target;
  if (!target) return undefined;
  const upstreamModel =
    (typeof resolved?.upstreamModel === "string" && resolved.upstreamModel) || incomingModel || "";
  const routes = effectiveRoutes(snapshot);
  const aliases = modelAliasesForTarget(target, upstreamModel, routes);
  const limits =
    target.modelConcurrency && typeof target.modelConcurrency === "object"
      ? target.modelConcurrency
      : {};
  let staticLimit = upstreamModel ? Number(limits[upstreamModel]) : Number.NaN;
  if (!Number.isFinite(staticLimit) || staticLimit <= 0) {
    staticLimit = Number(resolved?.route?.quotaMaxConcurrency);
  }
  const normalizedStatic =
    Number.isFinite(staticLimit) && staticLimit > 0
      ? Math.max(1, Math.floor(staticLimit))
      : undefined;
  const config = targetModelDynamicConcurrencyConfig(target, upstreamModel);
  const key = concurrencyLockId(target, upstreamModel);
  let limit = normalizedStatic;
  if (config) {
    const binding = resolveConcurrencyBinding(snapshot, target, upstreamModel, aliases, routes);
    if (binding) {
      limit = dynamicConcurrencyPolicy.evaluate({
        key,
        buckets: [binding],
        staticLimit: normalizedStatic,
        config,
      });
      lockManager.setLimit(key, limit);
    }
  }
  if (!Number.isFinite(limit) || limit <= 0) return undefined;
  return {
    key,
    limit: Math.max(1, Math.floor(limit)),
    maxWaitMs: coordinationLockTimeoutMs(snapshot),
  };
}

function resolveQuota(snapshot, resolved, body, incomingModel) {
  const modelQuota = resolveModelQuota(snapshot, resolved, body, incomingModel);
  if (modelQuota) return modelQuota;
  const quota = snapshot.quota;
  if (!quota?.enabled) return undefined;
  const targetModelQuota = resolveTargetModelQuota(snapshot, resolved, body, incomingModel);
  if (targetModelQuota) return targetModelQuota;
  const groupId = resolved.route?.quotaGroupId;
  if (!groupId) return undefined;
  const group = (quota.groups || []).find((item) => item && item.id === groupId);
  if (!group) {
    log({ level: "warn", msg: "quota group missing", groupId });
    return undefined;
  }
  const tpm = Number(group.tpm);
  if (!Number.isFinite(tpm) || tpm <= 0) return undefined;
  const settings = quotaSettings(snapshot, "group");
  const limitTokens = Math.max(1, Math.floor(tpm * settings.safetyRatio));
  const maxWaitMs = settings.maxWaitMs;
  const estimate = estimateRequestTokens(body, settings.outputReserveTokens);
  const tokens = Math.min(
    limitTokens,
    Math.max(1, estimate.inputTokens + estimate.outputReserveTokens),
  );
  return { source: "group", groupId, limitTokens, maxWaitMs, tokens, estimate };
}

function wrapLocalAcquire(result, groupId) {
  if (result.status === "granted") {
    return {
      status: "granted",
      lease: { remote: false, id: result.leaseId, groupId },
      waitedMs: result.waitedMs ?? 0,
    };
  }
  return result;
}

async function postQuotaCoordinator({ baseUrl, secret, requestPath, payload, timeoutMs, signal }) {
  const url = `${String(baseUrl).replace(/\/+$/u, "")}${requestPath}`;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(
    () => {
      timedOut = true;
      controller.abort();
    },
    Math.max(1000, timeoutMs),
  );
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${secret}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const text = await response.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    if (!response.ok) {
      throw new Error(`quota coordinator HTTP ${response.status}: ${text.slice(0, 200)}`);
    }
    return json ?? {};
  } catch (error) {
    if (timedOut) {
      const timeoutError = new Error("quota coordinator request timed out");
      timeoutError.code = "QUOTA_COORDINATOR_TIMEOUT";
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

function coordinatorOptions(snapshot, source) {
  const coordination = snapshot?.coordination || {};
  const coordinationRemote =
    typeof coordination.url === "string" ? coordination.url.replace(/\/+$/u, "") : "";
  if (coordinationRemote) {
    return {
      coordinatorUrl: coordinationRemote,
      secret: typeof coordination.clientSecret === "string" ? coordination.clientSecret : "",
      fallbackLocal: coordination.fallbackLocal !== false,
    };
  }
  if (
    source === "model" ||
    coordination.enabled === true ||
    (typeof coordination.secret === "string" && coordination.secret)
  ) {
    // Local coordination runs inside this aggregator process and uses its ledger directly.
    return { coordinatorUrl: "", secret: "", fallbackLocal: coordination.fallbackLocal !== false };
  }
  const quota = snapshot?.quota || {};
  return {
    coordinatorUrl: typeof quota.coordinatorUrl === "string" ? quota.coordinatorUrl : "",
    secret: typeof quota.coordinatorSecret === "string" ? quota.coordinatorSecret : "",
    fallbackLocal: quota.coordinatorFallbackLocal !== false,
  };
}

async function acquireLocalQuota({ groupId, limitTokens, tokens, timeoutMs, signal }) {
  const result = await quotaLedger.acquire({
    groupId,
    limitTokens,
    tokens,
    timeoutMs,
    signal,
  });
  return wrapLocalAcquire(result, groupId);
}

function interpretCoordinatorGrant(json, context) {
  const { groupId, coordinatorUrl, coordinatorSecret, startedAt } = context;
  if (json.status === "granted" && typeof json.leaseId === "string") {
    return {
      status: "granted",
      lease: {
        remote: true,
        id: json.leaseId,
        groupId,
        coordinatorUrl,
        coordinatorSecret,
      },
      waitedMs: Date.now() - startedAt,
    };
  }
  if (json.status === "timeout") {
    return { status: "timeout", waitedMs: Date.now() - startedAt };
  }
  if (json.status === "cancelled") return { status: "cancelled" };
  log({ level: "warn", msg: "quota coordinator invalid response", response: json });
  return undefined;
}

async function coordinatorAttempt(params) {
  const { coordinatorUrl, secret, groupId, limitTokens, tokens, slice, signal, startedAt } = params;
  const json = await postQuotaCoordinator({
    baseUrl: coordinatorUrl,
    secret,
    requestPath: QUOTA_COORDINATOR_PATHS.acquire,
    payload: { groupId, limitTokens, tokens, timeoutMs: slice },
    timeoutMs: slice + 5000,
    signal,
  });
  const interpreted = interpretCoordinatorGrant(json, {
    groupId,
    coordinatorUrl,
    coordinatorSecret: secret,
    startedAt,
  });
  if (!interpreted) throw new Error("invalid quota coordinator response");
  return interpreted;
}

function fallbackToLocalCoordinator(options, args, startedAt, lastError) {
  const { secret, fallbackLocal } = options;
  const { groupId, limitTokens, tokens, timeoutMs, signal } = args;
  const started = startedAt ?? Date.now();
  if (!secret) {
    log({ level: "warn", msg: "quota coordinator secret missing", fallbackLocal });
    if (!fallbackLocal) return { status: "timeout", waitedMs: 0 };
  } else if (lastError !== undefined) {
    log({
      level: "warn",
      msg: "quota coordinator unavailable",
      error: String(lastError?.message || lastError),
      fallbackLocal,
    });
    if (!fallbackLocal) return { status: "timeout", waitedMs: Date.now() - started };
  }
  const remaining = timeoutMs <= 0 ? 0 : Math.max(0, timeoutMs - (Date.now() - started));
  return acquireLocalQuota({
    groupId,
    limitTokens,
    tokens,
    timeoutMs: remaining,
    signal,
  });
}

async function acquireFromCoordinator(options, args) {
  const { coordinatorUrl, secret } = options;
  const { groupId, limitTokens, tokens, timeoutMs, signal } = args;
  const startedAt = Date.now();
  if (!secret) return fallbackToLocalCoordinator(options, args, startedAt, undefined);
  const deadline = startedAt + timeoutMs;
  const sliceMs = Math.max(
    1,
    Math.min(300_000, Number(process.env.AGGREGATOR_QUOTA_SLICE_MS || 60_000)),
  );
  let lastError;
  for (;;) {
    if (signal?.aborted) return { status: "cancelled" };
    const remaining = timeoutMs <= 0 ? 0 : deadline - Date.now();
    if (timeoutMs > 0 && remaining <= 0) {
      return { status: "timeout", waitedMs: Date.now() - startedAt };
    }
    const slice = timeoutMs <= 0 ? 0 : Math.max(1, Math.min(sliceMs, remaining));
    try {
      const interpreted = await coordinatorAttempt({
        coordinatorUrl,
        secret,
        groupId,
        limitTokens,
        tokens,
        slice,
        signal,
        startedAt,
      });
      if (interpreted.status === "timeout") {
        if (timeoutMs <= 0 || Date.now() >= deadline) {
          return { status: "timeout", waitedMs: Date.now() - startedAt };
        }
        continue;
      }
      return interpreted;
    } catch (error) {
      if (signal?.aborted) return { status: "cancelled" };
      lastError = error;
      break;
    }
  }
  return fallbackToLocalCoordinator(options, args, startedAt, lastError);
}

const quotaGate = {
  async acquire(snapshot, args, source) {
    const options = coordinatorOptions(snapshot, source);
    if (!options.coordinatorUrl) return acquireLocalQuota(args);
    return acquireFromCoordinator(options, args);
  },

  async settle(lease, actualTokens) {
    if (!lease) return;
    if (!lease.remote) {
      quotaLedger.settle(lease.id, actualTokens);
      syncDynamicConcurrencyLimits(currentSnapshot);
      return;
    }
    if (!lease.coordinatorUrl || !lease.coordinatorSecret) return;
    try {
      await postQuotaCoordinator({
        baseUrl: lease.coordinatorUrl,
        secret: lease.coordinatorSecret,
        requestPath: QUOTA_COORDINATOR_PATHS.settle,
        payload: { leaseId: lease.id, tokens: actualTokens },
        timeoutMs: 5000,
      });
    } catch (error) {
      log({
        level: "warn",
        msg: "quota coordinator settle failed",
        error: String(error?.message || error),
      });
    }
  },

  async release(lease) {
    if (!lease) return;
    if (!lease.remote) {
      quotaLedger.release(lease.id);
      return;
    }
    if (!lease.coordinatorUrl || !lease.coordinatorSecret) return;
    try {
      await postQuotaCoordinator({
        baseUrl: lease.coordinatorUrl,
        secret: lease.coordinatorSecret,
        requestPath: QUOTA_COORDINATOR_PATHS.release,
        payload: { leaseId: lease.id },
        timeoutMs: 5000,
      });
    } catch (error) {
      log({
        level: "warn",
        msg: "quota coordinator release failed",
        error: String(error?.message || error),
      });
    }
  },
};

function lockLeaseFromLocal(result, key) {
  if (result.status !== "granted" || typeof result.token !== "string") return result;
  return {
    status: "granted",
    lease: {
      key,
      token: result.token,
      ttlMs: LOCK_LEASE_TTL_MS,
      remote: false,
      expiresAt: result.expiresAt,
    },
  };
}

async function acquireLocalConcurrencyLock(args) {
  const startedAt = Date.now();
  const result = await lockManager.acquire({
    key: args.key,
    limit: args.limit,
    ttlMs: LOCK_LEASE_TTL_MS,
    timeoutMs: args.timeoutMs,
    signal: args.signal,
  });
  const wrapped = lockLeaseFromLocal(result, args.key);
  return wrapped.status === "granted" ? { ...wrapped, waitedMs: Date.now() - startedAt } : wrapped;
}

function interpretLockGrant(json, context) {
  const { key, coordinatorUrl, coordinatorSecret, startedAt } = context;
  if (json.status === "granted" && typeof json.token === "string") {
    return {
      status: "granted",
      lease: {
        key,
        token: json.token,
        ttlMs: LOCK_LEASE_TTL_MS,
        remote: true,
        expiresAt: Number.isFinite(Number(json.expiresAt))
          ? Number(json.expiresAt)
          : Date.now() + LOCK_LEASE_TTL_MS,
        coordinatorUrl,
        coordinatorSecret,
      },
      waitedMs: Date.now() - startedAt,
    };
  }
  if (json.status === "timeout") return { status: "timeout", waitedMs: Date.now() - startedAt };
  log({ level: "warn", msg: "lock coordinator invalid response", response: json });
  return undefined;
}

async function lockCoordinatorAttempt(params) {
  const { coordinatorUrl, secret, key, limit, slice, signal, startedAt } = params;
  const json = await postQuotaCoordinator({
    baseUrl: coordinatorUrl,
    secret,
    requestPath: LOCK_COORDINATOR_PATHS.acquire,
    payload: {
      key,
      limit,
      ttlMs: LOCK_LEASE_TTL_MS,
      timeoutMs: slice,
    },
    timeoutMs: slice + 5000,
    signal,
  });
  const interpreted = interpretLockGrant(json, {
    key,
    coordinatorUrl,
    coordinatorSecret: secret,
    startedAt,
  });
  if (!interpreted) throw new Error("invalid lock coordinator response");
  return interpreted;
}

function fallbackToLocalLockCoordinator(options, args, startedAt, lastError) {
  // A local lock only serializes this process and would silently break the
  // cross-host concurrency guarantee, so remote coordinator failures fail closed.
  const { secret } = options;
  const started = startedAt ?? Date.now();
  if (!secret) {
    log({ level: "warn", msg: "lock coordinator secret missing; refusing local fallback" });
    return { status: "timeout", waitedMs: 0 };
  }
  log({
    level: "warn",
    msg: "lock coordinator unavailable; refusing local fallback",
    error: String(lastError?.message || lastError),
  });
  return { status: "timeout", waitedMs: Date.now() - started };
}

async function acquireLockFromCoordinator(options, args) {
  const { coordinatorUrl, secret } = options;
  const { key, limit, timeoutMs, signal } = args;
  const startedAt = Date.now();
  if (!secret) return fallbackToLocalLockCoordinator(options, args, startedAt, undefined);
  const sliceMs = Math.max(
    1,
    Math.min(300_000, Number(process.env.AGGREGATOR_LOCK_SLICE_MS || 60_000)),
  );
  const waitForever = timeoutMs <= 0;
  const deadline = waitForever ? Infinity : startedAt + timeoutMs;
  let lastError;
  for (;;) {
    if (signal?.aborted) return { status: "cancelled" };
    const remaining = waitForever ? sliceMs : deadline - Date.now();
    if (!waitForever && remaining <= 0) {
      return { status: "timeout", waitedMs: Date.now() - startedAt };
    }
    const slice = waitForever ? sliceMs : Math.max(1, Math.min(sliceMs, remaining));
    try {
      const interpreted = await lockCoordinatorAttempt({
        coordinatorUrl,
        secret,
        key,
        limit,
        slice,
        signal,
        startedAt,
      });
      if (interpreted.status === "timeout") {
        if (!waitForever && Date.now() >= deadline) {
          return { status: "timeout", waitedMs: Date.now() - startedAt };
        }
        continue;
      }
      return interpreted;
    } catch (error) {
      if (signal?.aborted) return { status: "cancelled" };
      lastError = error;
      break;
    }
  }
  return fallbackToLocalLockCoordinator(options, args, startedAt, lastError);
}

const lockGate = {
  async acquire(snapshot, args) {
    const options = coordinatorOptions(snapshot, "model-concurrency");
    const result = options.coordinatorUrl
      ? await acquireLockFromCoordinator(options, args)
      : await acquireLocalConcurrencyLock(args);
    if (result.status === "granted" && result.lease) startLockLeaseRenewal(result.lease);
    return result;
  },

  async renew(lease) {
    if (!lease) return;
    if (!lease.remote) {
      lockManager.renew(lease.key, lease.token, lease.ttlMs);
      return;
    }
    if (!lease.coordinatorUrl || !lease.coordinatorSecret) return;
    try {
      await postQuotaCoordinator({
        baseUrl: lease.coordinatorUrl,
        secret: lease.coordinatorSecret,
        requestPath: LOCK_COORDINATOR_PATHS.renew,
        payload: { key: lease.key, token: lease.token, ttlMs: lease.ttlMs },
        timeoutMs: 5000,
      });
    } catch (error) {
      log({
        level: "warn",
        msg: "lock coordinator renew failed",
        error: String(error?.message || error),
      });
    }
  },

  async release(lease) {
    if (!lease) return;
    if (lease.timer) {
      clearInterval(lease.timer);
      lease.timer = null;
    }
    if (!lease.remote) {
      lockManager.release(lease.key, lease.token);
      return;
    }
    if (!lease.coordinatorUrl || !lease.coordinatorSecret) return;
    try {
      await postQuotaCoordinator({
        baseUrl: lease.coordinatorUrl,
        secret: lease.coordinatorSecret,
        requestPath: LOCK_COORDINATOR_PATHS.release,
        payload: { key: lease.key, token: lease.token },
        timeoutMs: 5000,
      });
    } catch (error) {
      log({
        level: "warn",
        msg: "lock coordinator release failed",
        error: String(error?.message || error),
      });
    }
  },
};

function startLockLeaseRenewal(lease) {
  if (!lease || lease.timer) return;
  const intervalMs = Math.max(1000, Math.floor(lease.ttlMs / 3));
  lease.timer = setInterval(() => {
    void lockGate.renew(lease);
  }, intervalMs);
  lease.timer.unref?.();
}

function sendQuotaTimeout(res, pathname, waitMs) {
  const seconds = Math.max(1, Math.round(waitMs / 1000));
  const message = `模型额度等待超过 ${seconds} 秒，请稍后重试（429 rate limit）`;
  const retryHeaders = { "retry-after": String(seconds) };
  if (pathname.includes("/messages")) {
    sendJson(
      res,
      429,
      { type: "error", error: { type: "rate_limit_error", message } },
      retryHeaders,
    );
    return;
  }
  sendJson(
    res,
    429,
    { error: { type: "rate_limit_error", code: "rate_limit_exceeded", message } },
    retryHeaders,
  );
}

function sendConcurrencyTimeout(res, pathname, waitMs) {
  const seconds = waitMs > 0 ? Math.max(1, Math.round(waitMs / 1000)) : 1;
  const message =
    waitMs > 0
      ? `模型任务并发度等待超过 ${seconds} 秒，请稍后重试（429 rate limit）`
      : "模型任务并发度暂不可用或等待超时，请稍后重试（429 rate limit）";
  const retryHeaders = { "retry-after": String(seconds) };
  if (pathname.includes("/messages")) {
    sendJson(
      res,
      429,
      { type: "error", error: { type: "rate_limit_error", message } },
      retryHeaders,
    );
    return;
  }
  sendJson(
    res,
    429,
    { error: { type: "rate_limit_error", code: "rate_limit_exceeded", message } },
    retryHeaders,
  );
}

function secretsMatch(provided, expected) {
  const a = Buffer.from(String(provided || ""), "utf8");
  const b = Buffer.from(String(expected || ""), "utf8");
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}

function coordinationAuthSecret(snapshot) {
  if (typeof snapshot?.accessKey === "string" && snapshot.accessKey) return snapshot.accessKey;
  const coordination = snapshot?.coordination;
  if (
    coordination &&
    coordination.enabled !== false &&
    typeof coordination.secret === "string" &&
    coordination.secret
  ) {
    return coordination.secret;
  }
  const quota = snapshot?.quota;
  if (!quota?.enabled) return "";
  return typeof quota.coordinatorSecret === "string" ? quota.coordinatorSecret : "";
}

function isCoordinatorAuthorized(req, snapshot) {
  const expectedSecret = coordinationAuthSecret(snapshot);
  if (!expectedSecret) return false;
  const authHeader = String(req.headers.authorization || "");
  const provided = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  return secretsMatch(provided, expectedSecret);
}

function isLoopbackAddress(address) {
  const value = String(address || "");
  return (
    value === "::1" ||
    value === "::ffff:127.0.0.1" ||
    value === "127.0.0.1" ||
    value.startsWith("127.")
  );
}

function requestAggregatorKey(req, snapshot) {
  const key = typeof snapshot?.accessKey === "string" ? snapshot.accessKey : "";
  if (!key) return { configured: false, matched: false };
  const authHeader = String(req.headers.authorization || "");
  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  const apiKey = String(req.headers["x-api-key"] || "");
  return {
    configured: true,
    matched: secretsMatch(bearer, key) || secretsMatch(apiKey, key),
  };
}

function authorizeAggregatorRequest(req, res, snapshot) {
  const keyState = requestAggregatorKey(req, snapshot);
  if (keyState.configured && !isLoopbackAddress(req.socket?.remoteAddress) && !keyState.matched) {
    sendJson(res, 401, {
      error: { type: "aggregator_unauthorized", message: "模型聚合代理密钥无效或缺失。" },
    });
    return null;
  }
  return keyState;
}

function stripAggregatorKeyHeaders(req, snapshot) {
  const authHeader = String(req.headers.authorization || "");
  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (secretsMatch(bearer, snapshot.accessKey)) delete req.headers.authorization;
  if (secretsMatch(String(req.headers["x-api-key"] || ""), snapshot.accessKey)) {
    delete req.headers["x-api-key"];
  }
}

async function readCoordinatorPayload(req, res) {
  try {
    const raw = await readBody(req, 64 * 1024);
    const parsed = raw.length ? JSON.parse(raw.toString("utf8")) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    sendJson(res, 400, { error: { message: "invalid JSON body" } });
    return undefined;
  }
}

function isValidPositiveNumber(value) {
  return Number.isFinite(value) && value > 0;
}

function isValidAcquirePayload(groupId, limitTokens, tokens, timeoutMs) {
  if (!groupId || !isValidPositiveNumber(limitTokens) || !isValidPositiveNumber(tokens)) {
    return false;
  }
  return Number.isFinite(timeoutMs) && timeoutMs >= 0 && timeoutMs <= 300_000;
}

async function handleCoordinatorAcquire(res, payload, snapshot) {
  const groupId = typeof payload.groupId === "string" ? payload.groupId.slice(0, 128) : "";
  const limitTokens = Number(payload.limitTokens);
  const tokens = Number(payload.tokens);
  const timeoutMs = Number(payload.timeoutMs);
  if (!isValidAcquirePayload(groupId, limitTokens, tokens, timeoutMs)) {
    sendJson(res, 400, { error: { message: "invalid acquire payload" } });
    return;
  }
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) controller.abort();
  });
  const result = await quotaLedger.acquire({
    groupId,
    limitTokens,
    tokens,
    timeoutMs,
    signal: controller.signal,
  });
  if (res.writableEnded || res.destroyed || controller.signal.aborted) return;
  if (result.status === "granted") {
    syncDynamicConcurrencyLimits(snapshot);
    sendJson(res, 200, { status: "granted", leaseId: result.leaseId });
    return;
  }
  if (result.status === "timeout") {
    sendJson(res, 200, { status: "timeout" });
    return;
  }
  sendJson(res, 400, { status: "invalid" });
}

function handleCoordinatorSettle(res, payload, snapshot) {
  const leaseId = typeof payload.leaseId === "string" ? payload.leaseId : "";
  if (!leaseId) {
    sendJson(res, 400, { error: { message: "missing leaseId" } });
    return;
  }
  const tokens = Number(payload.tokens);
  const ok = quotaLedger.settle(leaseId, Number.isFinite(tokens) ? tokens : undefined);
  if (ok) syncDynamicConcurrencyLimits(snapshot);
  sendJson(res, 200, { ok });
}

function handleCoordinatorRelease(res, payload) {
  const leaseId = typeof payload.leaseId === "string" ? payload.leaseId : "";
  if (!leaseId) {
    sendJson(res, 400, { error: { message: "missing leaseId" } });
    return;
  }
  sendJson(res, 200, { ok: quotaLedger.release(leaseId) });
}

function abortCoordinatorOnClose(res) {
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) controller.abort();
  });
  return controller;
}

async function handleCoordinatorLockAcquire(res, payload, snapshot) {
  syncDynamicConcurrencyLimits(snapshot);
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
  const controller = abortCoordinatorOnClose(res);
  const priority = Number(payload.priority ?? 0);
  const result = await lockManager.acquire({
    key,
    limit,
    ttlMs,
    timeoutMs,
    priority: Number.isFinite(priority) && priority > 0 ? Math.floor(priority) : 0,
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

function handleCoordinatorLockRenew(res, payload) {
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

function handleCoordinatorLockRelease(res, payload) {
  const key = typeof payload.key === "string" ? payload.key : "";
  const token = typeof payload.token === "string" ? payload.token : "";
  if (!key || !token) {
    sendJson(res, 400, { error: { message: "missing key or token" } });
    return;
  }
  sendJson(res, 200, { ok: lockManager.release(key, token) });
}

async function handleQuotaCoordinatorRequest(req, res) {
  const snapshot = await loadSnapshot();
  const url = new URL(req.url || "/", "http://coordination.local");
  const pathname = normalizeCoordinatorPathname(url.pathname);
  if (
    req.method === "GET" &&
    (pathname === `${COORDINATION_CONTROL_PREFIX}/health` ||
      pathname === `${COORDINATION_CONTROL_PREFIX}/healthz`)
  ) {
    sendJson(res, 200, { ok: true, service: "paseo-model-coordination" });
    return;
  }
  if (!isCoordinatorAuthorized(req, snapshot)) {
    sendJson(res, 401, { error: { message: "unauthorized" } });
    return;
  }
  if (req.method === "GET") {
    if (pathname === QUOTA_COORDINATOR_PATHS.health) {
      sendJson(res, 200, { ok: true, service: "paseo-quota-coordinator" });
      return;
    }
    if (pathname === LOCK_COORDINATOR_PATHS.health) {
      sendJson(res, 200, { ok: true, service: "paseo-model-lock-coordinator" });
      return;
    }
    if (pathname === CONCURRENCY_COORDINATOR_PATH) {
      syncDynamicConcurrencyLimits(snapshot);
      sendJson(res, 200, { models: resolveModelConcurrencyGrants(snapshot) });
      return;
    }
    sendJson(res, 404, { error: { message: "not found" } });
    return;
  }
  if (req.method !== "POST") {
    sendJson(res, 404, { error: { message: "not found" } });
    return;
  }
  const payload = await readCoordinatorPayload(req, res);
  if (!payload) return;
  if (pathname === QUOTA_COORDINATOR_PATHS.acquire) {
    await handleCoordinatorAcquire(res, payload, snapshot);
    return;
  }
  if (pathname === QUOTA_COORDINATOR_PATHS.settle) {
    handleCoordinatorSettle(res, payload, snapshot);
    return;
  }
  if (pathname === QUOTA_COORDINATOR_PATHS.release) {
    handleCoordinatorRelease(res, payload);
    return;
  }
  if (pathname === LOCK_COORDINATOR_PATHS.acquire) {
    await handleCoordinatorLockAcquire(res, payload, snapshot);
    return;
  }
  if (pathname === LOCK_COORDINATOR_PATHS.renew) {
    handleCoordinatorLockRenew(res, payload);
    return;
  }
  if (pathname === LOCK_COORDINATOR_PATHS.release) {
    handleCoordinatorLockRelease(res, payload);
    return;
  }
  sendJson(res, 404, { error: { message: "not found" } });
}

/* --------------------------- protocol conversion -------------------------- */

const CONVERSION_CONFIG_FILE = path.join(path.dirname(RUNTIME_FILE), "conversion-litellm.json");

class ConversionRuntimeError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConversionRuntimeError";
  }
}

function inferProtocolFromPath(pathname) {
  if (pathname === "/messages" || pathname.endsWith("/messages")) return "messages";
  if (pathname === "/responses" || pathname.endsWith("/responses")) return "responses";
  if (pathname === "/chat/completions" || pathname.endsWith("/chat/completions"))
    return "chat_completions";
  return undefined;
}

function inboundProtocolPath(wireApi) {
  if (wireApi === "messages") return "/v1/messages";
  if (wireApi === "responses") return "/v1/responses";
  return "/v1/chat/completions";
}

function protocolApiBase(target, wireApi) {
  let base = String(target?.baseUrl || "").replace(/\/+$/u, "");
  const sourceType = target?.sourceType;
  if (sourceType === "ark") {
    const url = new URL(base);
    let pathname = url.pathname.replace(/\/+$/u, "");
    if (pathname.endsWith("/v3")) pathname = pathname.slice(0, -3);
    else if (pathname.endsWith("/compatible/v1"))
      pathname = pathname.slice(0, -"/compatible/v1".length);
    pathname += wireApi === "messages" ? "/compatible/v1" : "/v3";
    url.pathname = pathname || "/";
    url.search = "";
    url.hash = "";
    base = url.toString().replace(/\/+$/u, "");
  }
  if (wireApi === "messages") base = base.replace(/\/v1\/?$/u, "");
  return base;
}

function conversionTargetEntries(snapshot) {
  const entries = [];
  for (const target of snapshot.targets || []) {
    const wires = targetWireApis(target);
    const wire = wires[0] || "responses";
    for (const upstream of target.models || []) {
      if (typeof upstream !== "string" || !upstream) continue;
      entries.push({
        exposedModel: mapUpstreamModelId(target, upstream),
        upstreamModel: upstream,
        wire,
        targetId: target.id,
      });
    }
  }
  for (const route of effectiveRoutes(snapshot)) {
    if (route.match !== "exact" || !route.modelOverride || !route.pattern) continue;
    const target = (snapshot.targets || []).find((item) => item.id === route.targetId);
    if (!target || !isTargetEnabled(target)) continue;
    entries.push({
      exposedModel: route.pattern,
      upstreamModel: route.modelOverride,
      wire: targetWireApis(target)[0] || "responses",
      targetId: target.id,
    });
  }
  return entries;
}

let conversionDynamicEntries = new Map();
let activeConversionChild = null;
let conversionSpawnPromise = null;
let snapshotRevisionSeen = 0;
const conversionChildren = new Set();

function conversionSignature(runtime) {
  const dynamic = [...conversionDynamicEntries.values()]
    .map((entry) => ({
      exposedModel: entry.exposedModel,
      upstreamModel: entry.upstreamModel,
      wire: entry.wire,
      targetId: entry.targetId,
    }))
    .sort((a, b) =>
      `${a.exposedModel}\u0000${a.targetId}`.localeCompare(`${b.exposedModel}\u0000${b.targetId}`),
    );
  return JSON.stringify({
    revision: snapshotRevision,
    interpreter: runtime.interpreter,
    litellm: runtime.litellm,
    dynamic,
  });
}

function buildConversionConfig(snapshot) {
  const entries = new Map();
  for (const entry of conversionTargetEntries(snapshot)) {
    if (!entry.exposedModel) continue;
    entries.set(entry.exposedModel, entry);
  }
  for (const entry of conversionDynamicEntries.values()) entries.set(entry.exposedModel, entry);
  const env = {};
  const modelList = [];
  let index = 0;
  for (const entry of entries.values()) {
    if (!entry.exposedModel) continue;
    const target = (snapshot.targets || []).find((item) => item.id === entry.targetId);
    if (!target) continue;
    const wire = entry.wire || "responses";
    const secret = resolveAuthSecret(target.auth) || "unused";
    const keyName = `AGGREGATOR_CONV_KEY_${index}`;
    env[keyName] = secret;
    const auth = target.auth || { type: "none" };
    const litellmParams = {
      model: `${wire === "messages" ? "anthropic/" : "openai/"}${entry.upstreamModel}`,
      api_base: protocolApiBase(target, wire),
      api_key: `os.environ/${keyName}`,
      ...(wire === "chat_completions" ? { use_chat_completions_api: true } : {}),
      ...(auth.type === "header" && auth.headerName
        ? { extra_headers: { [auth.headerName]: `${auth.valuePrefix || ""}${secret}` } }
        : {}),
    };
    modelList.push({
      model_name: entry.exposedModel,
      litellm_params: litellmParams,
      model_info: { mode: wire === "responses" ? "responses" : "chat" },
    });
    index += 1;
  }
  return {
    env,
    config: {
      model_list: modelList,
      general_settings: { master_key: "os.environ/AGGREGATOR_CONVERSION_TOKEN" },
      litellm_settings: {
        drop_params: false,
        set_verbose: false,
        turn_off_message_logging: true,
      },
    },
  };
}

async function conversionRuntimeFor(snapshot) {
  const configured = snapshot?.conversionRuntime;
  const interpreter = configured?.interpreter || process.env.AGGREGATOR_LITELLM_PYTHON || "";
  const litellm = configured?.litellm || process.env.AGGREGATOR_LITELLM_PATH || "";
  if (!interpreter || !litellm) {
    throw new ConversionRuntimeError(
      "协议转换运行环境未安装：请在模型聚合代理配置页检查并安装 Python、venv 与 LiteLLM。",
    );
  }
  const interpreterExists = await access(interpreter).then(
    () => true,
    () => false,
  );
  if (!interpreterExists) {
    throw new ConversionRuntimeError(
      `协议转换 Python 解释器不存在（${interpreter}）：请在模型聚合代理配置页检查并安装运行环境。`,
    );
  }
  const packageExists = await access(path.join(litellm, "litellm")).then(
    () => true,
    () => false,
  );
  if (!packageExists) {
    throw new ConversionRuntimeError(
      `协议转换 LiteLLM 包不存在（${litellm}）：请在模型聚合代理配置页检查并安装运行环境。`,
    );
  }
  return { interpreter, litellm };
}

function freeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function redactLine(line, secrets) {
  let text = line;
  for (const value of secrets) {
    if (typeof value === "string" && value) text = text.split(value).join("[redacted]");
  }
  return text;
}

function retireConversionChild(record) {
  if (!record || record.retiring) return;
  record.retiring = true;
  if (record.active === 0) {
    record.child.kill("SIGTERM");
    return;
  }
  record.retireTimer = setTimeout(() => record.child.kill("SIGTERM"), 60_000);
  record.retireTimer.unref?.();
}

function releaseConversionChild(record) {
  if (!record) return;
  record.active = Math.max(0, record.active - 1);
  if (record.retiring && record.active === 0) {
    clearTimeout(record.retireTimer);
    record.child.kill("SIGTERM");
  }
}

async function spawnConversionChild(runtime, snapshot, signature) {
  const { env: configEnv, config } = buildConversionConfig(snapshot);
  await writeFile(CONVERSION_CONFIG_FILE, JSON.stringify(config, null, 2), { mode: 0o600 });
  await chmod(CONVERSION_CONFIG_FILE, 0o600).catch(() => undefined);
  const token = `sk-paseo-conv-${randomBytes(18).toString("hex")}`;
  const port = await freeLoopbackPort();
  if (!port) throw new ConversionRuntimeError("无法为 LiteLLM 分配本地回环端口。");
  const secrets = [token, ...Object.values(configEnv)];
  const childEnv = {
    ...process.env,
    PYTHONPATH: runtime.litellm,
    LITELLM_LOCAL_MODEL_COST_MAP: "True",
    LITELLM_LOG: "ERROR",
    AGGREGATOR_CONVERSION_TOKEN: token,
    ...configEnv,
  };
  let stderrTail = "";
  const child = spawn(
    runtime.interpreter,
    [
      "-c",
      "from litellm.proxy.proxy_cli import run_server; run_server()",
      "--config",
      CONVERSION_CONFIG_FILE,
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
    ],
    { env: childEnv, stdio: ["ignore", "pipe", "pipe"] },
  );
  const record = {
    child,
    port,
    token,
    signature,
    active: 0,
    retiring: false,
    exited: false,
    stderrTail: () => stderrTail,
  };
  const consume = (stream, label) => {
    let buffer = "";
    stream.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const raw = buffer.slice(0, newline).replace(/\r$/u, "");
        buffer = buffer.slice(newline + 1);
        if (raw.trim()) {
          const text = redactLine(raw, secrets);
          if (label === "stderr") {
            stderrTail = (stderrTail + "\n" + text).slice(-4000);
          }
          log({
            level: "info",
            msg: "conversion runtime",
            stream: label,
            line: text.slice(0, 2000),
          });
        }
        newline = buffer.indexOf("\n");
      }
      if (buffer.length > 100_000) buffer = buffer.slice(-4000);
    });
    stream.on("error", () => undefined);
  };
  consume(child.stdout, "stdout");
  consume(child.stderr, "stderr");
  child.on("error", (error) => {
    stderrTail = (stderrTail + "\n" + String(error?.message || error)).slice(-4000);
    log({
      level: "error",
      msg: "conversion runtime spawn error",
      error: String(error?.message || error),
    });
  });
  conversionChildren.add(record);
  child.on("exit", (code, signal) => {
    record.exited = true;
    conversionChildren.delete(record);
    if (activeConversionChild === record) activeConversionChild = null;
    log({ level: "warn", msg: "conversion runtime exited", code, signal });
  });
  const timeoutMs = Number(process.env.AGGREGATOR_CONVERSION_READY_TIMEOUT_MS || 90_000);
  const deadline = Date.now() + timeoutMs;
  let healthy = false;
  for (;;) {
    if (record.exited) break;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health/liveliness`, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(1500),
      });
      if (response.ok) {
        healthy = true;
        break;
      }
    } catch {
      /* LiteLLM is still importing. */
    }
    if (Date.now() > deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (!healthy) {
    child.kill("SIGTERM");
    const detail = redactLine(stderrTail.trim(), secrets).slice(-1200);
    throw new ConversionRuntimeError(
      `LiteLLM 协议转换服务启动失败${detail ? `：${detail}` : "，请检查运行环境安装状态与聚合代理日志。"}`,
    );
  }
  const previous = activeConversionChild;
  activeConversionChild = record;
  if (previous && previous !== record) retireConversionChild(previous);
  log({
    level: "info",
    msg: "conversion runtime ready",
    port,
    models: config.model_list.length,
  });
  return record;
}

async function ensureConversionBackend(snapshot, spec) {
  if (snapshotRevisionSeen !== snapshotRevision) {
    snapshotRevisionSeen = snapshotRevision;
    conversionDynamicEntries = new Map();
  }
  const runtime = await conversionRuntimeFor(snapshot);
  const dynamicKey = `${spec.target.id}\u0000${spec.wire}\u0000${spec.exposedModel}`;
  const existing = conversionDynamicEntries.get(dynamicKey);
  if (
    !existing ||
    existing.upstreamModel !== spec.upstreamModel ||
    existing.wire !== spec.wire ||
    existing.targetId !== spec.target.id
  ) {
    conversionDynamicEntries.set(dynamicKey, {
      exposedModel: spec.exposedModel,
      upstreamModel: spec.upstreamModel,
      wire: spec.wire,
      targetId: spec.target.id,
    });
  }
  const signature = conversionSignature(runtime);
  if (
    activeConversionChild &&
    !activeConversionChild.exited &&
    activeConversionChild.signature === signature
  ) {
    activeConversionChild.active += 1;
    return activeConversionChild;
  }
  while (true) {
    const pending = conversionSpawnPromise;
    if (!pending) break;
    await pending.catch(() => undefined);
    if (
      activeConversionChild &&
      !activeConversionChild.exited &&
      activeConversionChild.signature === signature
    ) {
      activeConversionChild.active += 1;
      return activeConversionChild;
    }
  }
  conversionSpawnPromise = spawnConversionChild(runtime, snapshot, signature);
  try {
    const record = await conversionSpawnPromise;
    record.active += 1;
    return record;
  } finally {
    conversionSpawnPromise = null;
  }
}

/* ------------------------------- forwarding ------------------------------ */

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

function resolveAuthSecret(auth) {
  if (!auth || auth.type === "none") return "";
  if (typeof auth.envKey === "string" && auth.envKey) {
    const value = process.env[auth.envKey];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return typeof auth.secret === "string" ? auth.secret.trim() : "";
}

function applyAuth(headers, target) {
  const auth = target.auth || { type: "none" };
  const secret = resolveAuthSecret(auth);
  if (auth.type === "bearer" && secret) {
    if (typeof headers.authorization === "string" && headers.authorization.trim()) return;
    headers.authorization = `Bearer ${secret}`;
  } else if (auth.type === "header" && auth.headerName && secret) {
    const name = String(auth.headerName).toLowerCase();
    if (typeof headers[name] === "string" && headers[name].trim()) return;
    headers[name] = `${auth.valuePrefix || ""}${secret}`;
  }
}

const SYNTHETIC_CREDENTIALS = new Set(["aggregator", "paseo-aggregator", "paseo_aggregator"]);

function isSyntheticCredential(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  const token = trimmed
    .replace(/^bearer\s+/i, "")
    .trim()
    .toLowerCase();
  return SYNTHETIC_CREDENTIALS.has(token);
}

function stripSyntheticCredentials(headers) {
  if (isSyntheticCredential(headers.authorization)) delete headers.authorization;
  if (isSyntheticCredential(headers["x-api-key"])) delete headers["x-api-key"];
}

function hasClientCredential(headers) {
  const authorization = headers.authorization;
  if (typeof authorization === "string" && authorization.trim()) return true;
  const apiKey = headers["x-api-key"];
  return typeof apiKey === "string" && apiKey.trim().length > 0;
}

// oxlint-disable-next-line complexity -- Forwarding coordinates conversion child leases, quota, concurrency and pass-through streaming.
function forward({
  req,
  res,
  body,
  resolved,
  quotaLease,
  quotaReservedTokens,
  quotaGroupId,
  concurrencyLease,
  concurrencyKey,
  inboundWireApi,
  upstreamPathname,
  conversion,
}) {
  const incomingUrl = new URL(req.url, "http://aggregator.local");
  const targetUrl = conversion
    ? new URL(
        `http://127.0.0.1:${conversion.backend.port}${inboundProtocolPath(conversion.from)}${incomingUrl.search}`,
      )
    : resolveForwardTargetUrl(resolved.target, inboundWireApi, incomingUrl, upstreamPathname);

  const headers = {};
  for (const [key, value] of Object.entries(req.headers)) {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP.has(lower) || lower === "host") continue;
    headers[key] = value;
  }

  let payload = body;
  if (conversion) {
    try {
      const json = JSON.parse(body.toString("utf8"));
      if (json && typeof json === "object" && !json.model && conversion.exposedModel) {
        json.model = conversion.exposedModel;
        payload = Buffer.from(JSON.stringify(json), "utf8");
      }
    } catch {
      /* validated before; keep bytes unchanged */
    }
  } else if (resolved.modelChanged && body.length) {
    try {
      const json = JSON.parse(body.toString("utf8"));
      if (json && typeof json === "object") {
        json.model = resolved.upstreamModel;
        payload = Buffer.from(JSON.stringify(json), "utf8");
      }
    } catch {
      /* non-JSON body: forward bytes unchanged */
    }
  }
  if (payload.length) headers["content-length"] = String(payload.length);
  if (conversion) {
    headers["content-type"] = "application/json";
    delete headers["accept-encoding"];
    delete headers.authorization;
    delete headers["x-api-key"];
    headers.authorization = `Bearer ${conversion.backend.token}`;
    headers["x-api-key"] = conversion.backend.token;
    if (conversion.from === "messages" && !headers["anthropic-version"]) {
      headers["anthropic-version"] = "2023-06-01";
    }
  } else {
    stripSyntheticCredentials(headers);
    if (!hasClientCredential(headers)) applyAuth(headers, resolved.target);
  }

  let quotaSettled = false;
  let concurrencyReleased = false;
  let conversionReleased = false;
  const releaseConversion = () => {
    if (!conversion?.backend || conversionReleased) return;
    conversionReleased = true;
    releaseConversionChild(conversion.backend);
  };
  const releaseConcurrency = (reason) => {
    if (!concurrencyLease || concurrencyReleased) return;
    concurrencyReleased = true;
    log({
      level: "info",
      msg: "concurrency release",
      reason,
      key: concurrencyKey,
      target: resolved.target.id,
    });
    void lockGate.release(concurrencyLease);
  };
  const settleQuota = (actualTokens) => {
    if (!quotaLease || quotaSettled) return;
    quotaSettled = true;
    void quotaGate.settle(quotaLease, actualTokens);
  };
  const releaseQuota = (reason) => {
    if (!quotaLease || quotaSettled) return;
    quotaSettled = true;
    log({ level: "info", msg: "quota release", reason, groupId: quotaGroupId });
    void quotaGate.release(quotaLease);
  };
  const settleQuotaConservative = (reason) => {
    if (!quotaLease || quotaSettled) return;
    quotaSettled = true;
    log({
      level: "warn",
      msg: "quota settle conservative",
      reason,
      groupId: quotaGroupId,
      tokens: quotaReservedTokens,
    });
    void quotaGate.settle(quotaLease, quotaReservedTokens);
  };

  const started = Date.now();
  const transport = targetUrl.protocol === "https:" ? https : http;
  let upstreamReq;
  let upstreamIdleTimer = null;
  const clearUpstreamIdleTimer = () => {
    if (!upstreamIdleTimer) return;
    clearTimeout(upstreamIdleTimer);
    upstreamIdleTimer = null;
  };
  const touchUpstreamIdleTimer = () => {
    if (UPSTREAM_IDLE_TIMEOUT_MS <= 0) return;
    if (upstreamIdleTimer) clearTimeout(upstreamIdleTimer);
    upstreamIdleTimer = setTimeout(() => {
      upstreamIdleTimer = null;
      log({
        level: "warn",
        msg: "upstream idle timeout",
        target: resolved.target.id,
        idleMs: UPSTREAM_IDLE_TIMEOUT_MS,
      });
      upstreamReq.destroy(new Error(`上游响应空闲超时（${UPSTREAM_IDLE_TIMEOUT_MS}ms 无数据）`));
    }, UPSTREAM_IDLE_TIMEOUT_MS);
    upstreamIdleTimer.unref?.();
  };
  upstreamReq = transport.request(
    {
      protocol: targetUrl.protocol,
      hostname: targetUrl.hostname,
      port: targetUrl.port || (targetUrl.protocol === "https:" ? 443 : 80),
      path: targetUrl.pathname + targetUrl.search,
      method: req.method,
      headers,
    },
    (upstreamRes) => {
      const statusCode = upstreamRes.statusCode || 502;
      const okStatus = statusCode >= 200 && statusCode < 300;
      const outHeaders = {};
      for (const [key, value] of Object.entries(upstreamRes.headers)) {
        if (HOP_BY_HOP.has(key.toLowerCase())) continue;
        outHeaders[key] = value;
      }
      const collector = quotaLease ? createUsageCollector(outHeaders["content-type"] || "") : null;
      const isSse = String(outHeaders["content-type"] || "").includes("text/event-stream");
      let upstreamCompleted = false;
      touchUpstreamIdleTimer();

      const finishQuota = () => {
        if (quotaLease) {
          if (okStatus) {
            const actual = collector?.finish();
            const tokens =
              typeof actual === "number" && Number.isFinite(actual) && actual >= 0
                ? actual
                : quotaReservedTokens;
            log({
              level: "info",
              msg: "quota settle",
              groupId: quotaGroupId,
              reserved: quotaReservedTokens,
              actual: tokens,
            });
            settleQuota(tokens);
          } else {
            releaseQuota(`upstream_${statusCode}`);
          }
        }
        releaseConcurrency("finished");
        releaseConversion();
        log({
          level: "info",
          msg: "forward",
          target: resolved.target.id,
          status: upstreamRes.statusCode,
          ms: Date.now() - started,
          stream: isSse,
          converted: conversion ? `${conversion.from}->${conversion.to}` : undefined,
        });
      };

      upstreamRes.on("error", (error) => {
        clearUpstreamIdleTimer();
        log({
          level: "error",
          msg: "upstream stream error",
          target: resolved.target.id,
          error: String(error?.message || error),
        });
        if (okStatus) settleQuotaConservative("upstream_stream_error");
        else releaseQuota("upstream_stream_error");
        releaseConcurrency("upstream_stream_error");
        releaseConversion();
      });
      upstreamRes.on("close", () => {
        clearUpstreamIdleTimer();
        if (upstreamCompleted) return;
        if (okStatus) settleQuotaConservative("upstream_stream_closed");
        else releaseQuota("upstream_stream_closed");
        releaseConcurrency("upstream_stream_closed");
        releaseConversion();
      });

      upstreamRes.on("data", (chunk) => {
        touchUpstreamIdleTimer();
        collector?.feed(chunk);
      });
      upstreamRes.on("end", () => {
        clearUpstreamIdleTimer();
        upstreamCompleted = true;
        finishQuota();
      });
      res.writeHead(statusCode, outHeaders);
      upstreamRes.pipe(res);
    },
  );

  upstreamReq.on("error", (error) => {
    clearUpstreamIdleTimer();
    log({
      level: "error",
      msg: "upstream error",
      target: resolved.target.id,
      error: String(error?.message || error),
    });
    if (res.headersSent) settleQuotaConservative("upstream_request_error");
    else releaseQuota("upstream_request_error");
    releaseConcurrency("upstream_request_error");
    releaseConversion();
    if (!res.headersSent) {
      sendJson(res, 502, {
        error: {
          type: "aggregator_upstream_error",
          message: `目标 ${resolved.target.name} 请求失败：${error.message}`,
        },
      });
    } else {
      res.destroy();
    }
  });

  // Client gone: cancel the upstream request promptly and release every lease.
  res.on("close", () => {
    if (res.writableEnded) return;
    clearUpstreamIdleTimer();
    releaseConcurrency("client_closed");
    releaseQuota("client_closed");
    releaseConversion();
    upstreamReq.destroy();
  });

  upstreamReq.setTimeout(0);
  touchUpstreamIdleTimer();
  if (payload.length) upstreamReq.write(payload);
  upstreamReq.end();
}

const DEFAULT_MODEL_PRIORITY = 100;

function modelPriority(config, fallback = DEFAULT_MODEL_PRIORITY) {
  if (config && config.priority !== undefined) {
    const value = Number(config.priority);
    if (Number.isFinite(value)) return value;
  }
  return fallback;
}

function targetSourcePriority(target, snapshot) {
  if (target && target.sourcePriority !== undefined) {
    const value = Number(target.sourcePriority);
    if (Number.isFinite(value)) return value;
  }
  if (target && target.match && target.match.priority !== undefined) {
    const value = Number(target.match.priority);
    if (Number.isFinite(value)) return value;
  }
  let highest;
  for (const route of snapshot?.routes || []) {
    if (!route || route.targetId !== target?.id) continue;
    const value = Number(route.priority);
    if (!Number.isFinite(value)) continue;
    if (highest === undefined || value > highest) highest = value;
  }
  return highest ?? DEFAULT_MODEL_PRIORITY;
}

// oxlint-disable-next-line complexity -- Flattening every optional model metadata field stays in one entry builder.
function buildTargetModelEntry(target, config, base, exposedId, upstream, fallbackPriority) {
  const displayName =
    config.displayName || config.modelName || base.display_name || base.name || undefined;
  const tokensPerMinute = Number(
    config.tokensPerMinute ?? base.tokens_per_minute ?? target.modelQuotas?.[upstream],
  );
  const maxConcurrency = Number(
    config.maxConcurrency ?? base.max_concurrency ?? target.modelConcurrency?.[upstream],
  );
  const priority = modelPriority(config, fallbackPriority);
  const entry = {
    ...base,
    id: exposedId,
    object: typeof base.object === "string" ? base.object : "model",
    owned_by: typeof base.owned_by === "string" && base.owned_by ? base.owned_by : target.id,
    target_id: target.id,
    targetId: target.id,
    upstream_id: upstream,
    upstreamId: upstream,
    priority,
    wire_apis: targetWireApis(target),
    ...(target.sourceType ? { source_type: target.sourceType } : {}),
    ...(displayName ? { display_name: displayName } : {}),
    ...(config.modelName ? { model_name: config.modelName } : {}),
    ...(config.contextWindow ? { context_window: config.contextWindow } : {}),
    ...(Number.isFinite(tokensPerMinute) && tokensPerMinute > 0
      ? { tokens_per_minute: Math.trunc(tokensPerMinute) }
      : {}),
    ...(Number.isFinite(maxConcurrency) && maxConcurrency > 0
      ? { max_concurrency: Math.trunc(maxConcurrency) }
      : {}),
  };
  if (Array.isArray(config.reasoningEfforts) && config.reasoningEfforts.length) {
    entry.supported_reasoning_levels = config.reasoningEfforts.map((effort) => ({
      effort,
      description: effort,
    }));
  }
  return entry;
}
function collectTargetModelEntries(target, options = {}) {
  return new Promise((resolve) => {
    const entries = new Map();
    const fallbackPriority = Number.isFinite(Number(options.fallbackPriority))
      ? Number(options.fallbackPriority)
      : DEFAULT_MODEL_PRIORITY;
    const modelConfigs =
      target.modelConfigs && typeof target.modelConfigs === "object" ? target.modelConfigs : {};
    const add = (raw, upstreamId, fromUpstream = false) => {
      const upstream = typeof upstreamId === "string" && upstreamId ? upstreamId : raw?.id;
      if (!upstream) return;
      const exposedId = mapUpstreamModelId(target, upstream);
      const existing = entries.get(exposedId);
      if (existing) {
        // A manually configured model that still exists upstream keeps its manual
        // metadata but is marked as live so clients can prune expired models.
        if (fromUpstream) existing.upstream_listed = true;
        return;
      }
      const config =
        modelConfigs[upstream] && typeof modelConfigs[upstream] === "object"
          ? modelConfigs[upstream]
          : {};
      const base =
        raw && typeof raw === "object" && !Array.isArray(raw)
          ? raw
          : { object: "model", id: exposedId };
      const entry = buildTargetModelEntry(
        target,
        config,
        base,
        exposedId,
        upstream,
        fallbackPriority,
      );
      if (fromUpstream) entry.upstream_listed = true;
      entries.set(exposedId, entry);
    };
    for (const upstreamId of target.models || []) add(undefined, upstreamId);
    // Ark has no model list API; its models are manual entries only.
    // Ferry and custom third-party sources may expose a model list endpoint.
    if (target.sourceType === "ark") {
      resolve([...entries.values()]);
      return;
    }
    try {
      const base = target.baseUrl.replace(/\/+$/, "");
      const url = new URL(target.modelsUrl || base + "/models");
      const transport = url.protocol === "https:" ? https : http;
      const headers = {};
      // Ferry chooses the model catalog identity from User-Agent; default to codex
      // for callers that do not pass an agent type.
      if (target.sourceType === "ferry") headers["user-agent"] = options.agent || "codex";
      applyAuth(headers, target);
      const upstreamReq = transport.get(url, { headers, timeout: 5000 }, (upstreamRes) => {
        const chunks = [];
        upstreamRes.on("data", (c) => chunks.push(c));
        upstreamRes.on("end", () => {
          try {
            const json = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            let list = [];
            if (Array.isArray(json?.data)) list = json.data;
            else if (Array.isArray(json?.models)) list = json.models;
            for (const model of list) {
              if (!model) continue;
              const upstreamId = model.id || model.slug;
              if (typeof upstreamId === "string" && upstreamId) add(model, upstreamId, true);
            }
          } catch {
            /* ignore unparsable upstream catalog */
          }
          resolve([...entries.values()]);
        });
      });
      upstreamReq.on("error", () => resolve([...entries.values()]));
      upstreamReq.on("timeout", () => {
        upstreamReq.destroy();
        resolve([...entries.values()]);
      });
    } catch {
      resolve([...entries.values()]);
    }
  });
}

function sendUnsupportedProtocol(res, protocol) {
  sendJson(res, 400, {
    error: {
      type: "aggregator_unsupported_protocol",
      message: `协议不支持：${protocol}`,
    },
  });
}

function parseModelsQuery(url) {
  const wireApi = url.searchParams.get("wire_api") || url.searchParams.get("wireApi") || undefined;
  const agent = url.searchParams.get("agent") || undefined;
  return { wireApi, agent };
}

async function handleModels(res, snapshot, url) {
  const { wireApi, agent } = parseModelsQuery(url);
  if (wireApi && !WIRE_APIS.has(wireApi)) {
    sendUnsupportedProtocol(res, wireApi);
    return;
  }
  if (agent && !AGENT_TYPES.has(agent)) {
    sendJson(res, 400, {
      error: {
        type: "aggregator_invalid_agent",
        message: `不支持的 Agent 类型：${agent}`,
      },
    });
    return;
  }
  const targets = (snapshot.targets || []).filter((target) => isTargetEnabled(target));
  const perTarget = await Promise.all(
    targets.map((target) =>
      collectTargetModelEntries(target, {
        agent,
        fallbackPriority: targetSourcePriority(target, snapshot),
      }),
    ),
  );
  const collected = new Map();
  const conflicts = new Map();
  for (let index = 0; index < targets.length; index++) {
    for (const entry of perTarget[index]) {
      const existing = collected.get(entry.id);
      if (!existing) {
        collected.set(entry.id, entry);
        continue;
      }
      const targetIds = conflicts.get(entry.id) || [existing.target_id];
      if (!targetIds.includes(entry.target_id)) targetIds.push(entry.target_id);
      conflicts.set(entry.id, targetIds);
    }
  }
  const conflictList = [...conflicts].map(([model, targetIds]) => ({ model, targetIds }));
  if (conflictList.length > 0) {
    log({
      level: "warn",
      msg: "model name conflict; configure distinct model prefixes per target",
      conflicts: conflictList,
    });
  }
  const ordered = [...collected.values()]
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const priorityA = modelPriority(a.entry);
      const priorityB = modelPriority(b.entry);
      return priorityA - priorityB || a.index - b.index;
    })
    .map(({ entry }) => entry);
  sendJson(res, 200, {
    object: "list",
    data: ordered,
    ...(conflictList.length > 0 ? { conflicts: conflictList } : {}),
  });
}

/* -------------------------------- server -------------------------------- */

const FORWARD_EXACT_PATHS = new Set(["/v1", "/responses", "/chat/completions", "/messages"]);
const BODY_METHODS = new Set(["POST", "PUT", "PATCH"]);
const DEFAULT_MAX_BODY_BYTES = 128 * 1024 * 1024;

function isForwardablePath(pathname) {
  return FORWARD_EXACT_PATHS.has(pathname) || pathname.startsWith("/v1/");
}

function isHealthRequest(req, pathname) {
  return req.method === "GET" && pathname === "/healthz";
}

function isModelsRequest(req, pathname) {
  return req.method === "GET" && (pathname === "/v1/models" || pathname === "/models");
}

async function readRequestBody(req, maxBytes) {
  if (!BODY_METHODS.has(req.method)) return Buffer.alloc(0);
  return readBody(req, maxBytes);
}

function extractModel(body) {
  if (!body.length) return undefined;
  try {
    return JSON.parse(body.toString("utf8")).model;
  } catch {
    return undefined;
  }
}

function sendUnknownModel(res, model) {
  sendJson(res, 400, {
    error: {
      type: "aggregator_unknown_model",
      message: `没有匹配模型「${model ?? ""}」的启用路由，且未配置可用默认目标。`,
    },
  });
  log({ level: "warn", msg: "unknown model", model: model ?? null });
}

function sendDispatchError(res, error) {
  log({ level: "error", msg: "dispatch failed", error: String(error?.stack || error) });
  if (!res.headersSent) sendJson(res, 500, { error: { message: String(error?.message || error) } });
  else res.destroy();
}

// oxlint-disable-next-line complexity -- Dispatch coordinates conversion, quota, concurrency and forwarding in one request lifecycle.
async function dispatchForward(req, res, snap) {
  const maxBytes = Number(snap.maxBodyBytes || DEFAULT_MAX_BODY_BYTES);
  let body;
  try {
    body = await readRequestBody(req, maxBytes);
  } catch (error) {
    sendJson(res, 413, { error: { message: String(error?.message || error) } });
    return;
  }

  const model = extractModel(body);
  const resolved = resolveRoute(snap, model);
  if (!resolved) {
    sendUnknownModel(res, model);
    return;
  }

  const pathname = new URL(req.url || "/", "http://aggregator.local").pathname;
  const inboundProtocol = inferProtocolFromPath(pathname);
  const supportedWireApis = targetWireApis(resolved.target);
  const targetWireApi =
    inboundProtocol && !supportedWireApis.includes(inboundProtocol)
      ? supportedWireApis[0] || "responses"
      : inboundProtocol;
  const needsConversion = Boolean(
    inboundProtocol && targetWireApi && targetWireApi !== inboundProtocol,
  );
  const upstreamPathname = undefined;
  let conversionRequest;
  if (needsConversion) {
    let originalJson;
    try {
      originalJson = JSON.parse(body.toString("utf8"));
    } catch {
      originalJson = undefined;
    }
    if (!originalJson || typeof originalJson !== "object" || Array.isArray(originalJson)) {
      sendJson(res, 400, {
        error: { type: "aggregator_conversion_error", message: "协议转换需要 JSON 请求体" },
      });
      return;
    }
    const requestedModel =
      typeof originalJson.model === "string" && originalJson.model.trim()
        ? originalJson.model.trim()
        : "";
    const exposedModel = requestedModel || resolved.upstreamModel || "__default__";
    const upstreamModel = resolved.upstreamModel || requestedModel || exposedModel;
    conversionRequest = {
      from: inboundProtocol,
      to: targetWireApi,
      requestedModel: requestedModel || exposedModel,
      exposedModel,
      upstreamModel,
    };
  }

  const quota = resolveQuota(snap, resolved, body, model);
  let lease;
  if (quota) {
    const abortController = new AbortController();
    const onClientClose = () => {
      if (!res.writableEnded) abortController.abort();
    };
    res.on("close", onClientClose);
    const startedAt = Date.now();
    let result;
    try {
      result = await quotaGate.acquire(
        snap,
        {
          groupId: quota.groupId,
          limitTokens: quota.limitTokens,
          tokens: quota.tokens,
          timeoutMs: quota.maxWaitMs,
          signal: abortController.signal,
        },
        quota.source,
      );
    } finally {
      res.off("close", onClientClose);
    }
    if (result.status === "cancelled" || res.writableEnded || res.destroyed) {
      if (result.lease) void quotaGate.release(result.lease);
      return;
    }
    if (result.status !== "granted" || !result.lease) {
      log({
        level: "warn",
        msg: "quota timeout",
        routeId: resolved.route.id,
        source: quota.source,
        groupId: quota.groupId,
        tokens: quota.tokens,
        limitTokens: quota.limitTokens,
        waitMs: Date.now() - startedAt,
      });
      sendQuotaTimeout(
        res,
        new URL(req.url || "/", "http://aggregator.local").pathname,
        quota.maxWaitMs,
      );
      return;
    }
    lease = result.lease;
    syncDynamicConcurrencyLimits(snap);
    log({
      level: "info",
      msg: "quota granted",
      routeId: resolved.route.id,
      source: quota.source,
      groupId: quota.groupId,
      tokens: quota.tokens,
      limitTokens: quota.limitTokens,
      waitedMs: result.waitedMs ?? 0,
      remote: Boolean(lease.remote),
    });
  }

  const concurrency = resolveModelConcurrency(snap, resolved, model);
  let concurrencyLease;
  if (concurrency) {
    const abortController = new AbortController();
    const onClientClose = () => {
      if (!res.writableEnded) abortController.abort();
    };
    res.on("close", onClientClose);
    const startedAt = Date.now();
    let result;
    try {
      result = await lockGate.acquire(snap, {
        key: concurrency.key,
        limit: concurrency.limit,
        timeoutMs: concurrency.maxWaitMs,
        signal: abortController.signal,
      });
    } finally {
      res.off("close", onClientClose);
    }
    if (result.status === "cancelled" || res.writableEnded || res.destroyed) {
      if (result.lease) void lockGate.release(result.lease);
      if (lease) void quotaGate.release(lease);
      return;
    }
    if (result.status !== "granted" || !result.lease) {
      if (lease) void quotaGate.release(lease);
      log({
        level: "warn",
        msg: "concurrency timeout",
        routeId: resolved.route.id,
        key: concurrency.key,
        limit: concurrency.limit,
        waitMs: Date.now() - startedAt,
      });
      sendConcurrencyTimeout(
        res,
        new URL(req.url || "/", "http://aggregator.local").pathname,
        concurrency.maxWaitMs,
      );
      return;
    }
    concurrencyLease = result.lease;
    log({
      level: "info",
      msg: "concurrency granted",
      routeId: resolved.route.id,
      key: concurrency.key,
      limit: concurrency.limit,
      waitedMs: result.waitedMs ?? 0,
      remote: Boolean(concurrencyLease.remote),
    });
  }

  let conversionBackend;
  try {
    let conversion;
    if (conversionRequest) {
      try {
        conversionBackend = await ensureConversionBackend(snap, {
          target: resolved.target,
          wire: conversionRequest.to,
          exposedModel: conversionRequest.exposedModel,
          upstreamModel: conversionRequest.upstreamModel,
        });
      } catch (error) {
        if (concurrencyLease) void lockGate.release(concurrencyLease);
        if (lease) void quotaGate.release(lease);
        sendJson(res, 503, {
          error: {
            type: "aggregator_conversion_unavailable",
            message: error instanceof Error ? error.message : String(error),
          },
        });
        return;
      }
      conversion = { ...conversionRequest, backend: conversionBackend };
      log({
        level: "info",
        msg: "protocol conversion",
        target: resolved.target.id,
        from: conversion.from,
        to: conversion.to,
      });
    }
    forward({
      req,
      res,
      body,
      resolved,
      quotaLease: lease,
      quotaReservedTokens: quota?.tokens,
      quotaGroupId: quota?.groupId,
      concurrencyLease,
      concurrencyKey: concurrency?.key,
      inboundWireApi: inboundProtocol,
      upstreamPathname,
      conversion,
    });
  } catch (error) {
    if (conversionBackend) releaseConversionChild(conversionBackend);
    if (concurrencyLease) void lockGate.release(concurrencyLease);
    if (lease) void quotaGate.release(lease);
    sendDispatchError(res, error);
  }
}

const server = http.createServer(async (req, res) => {
  let snap;
  try {
    snap = await loadSnapshot();
  } catch (error) {
    sendJson(res, 500, {
      error: { type: "aggregator_config_error", message: `运行快照不可用：${error.message}` },
    });
    return;
  }

  const host = snap.host || "127.0.0.1";
  const url = new URL(req.url, `http://${host}`);
  const pathname = url.pathname;

  if (isHealthRequest(req, pathname)) {
    sendJson(res, 200, {
      ok: true,
      service: "paseo-model-aggregator",
      port: snap.port,
      ...(RUNNER_HASH ? { runnerHash: RUNNER_HASH } : {}),
      runtimePath: RUNTIME_FILE,
    });
    return;
  }

  if (isModelsRequest(req, pathname)) {
    if (!authorizeAggregatorRequest(req, res, snap)) return;
    await handleModels(res, snap, url);
    return;
  }

  if (
    pathname === "/model/control" ||
    pathname.startsWith("/model/control/") ||
    pathname.startsWith("/__paseo/")
  ) {
    await handleQuotaCoordinatorRequest(req, res);
    return;
  }

  if (!isForwardablePath(pathname)) {
    sendJson(res, 404, { error: { message: "not found" } });
    return;
  }

  const keyState = authorizeAggregatorRequest(req, res, snap);
  if (!keyState) return;
  // The aggregator key authenticates this request only; never forward it upstream.
  if (keyState.matched) stripAggregatorKeyHeaders(req, snap);

  await dispatchForward(req, res, snap);
});

server.requestTimeout = 0;
server.headersTimeout = 0;
server.timeout = 0;
server.keepAliveTimeout = 65_000;

// Load once before listen so a bad snapshot fails fast in tests/services.
await loadSnapshot(true);

const PORT = Number(process.env.AGGREGATOR_PORT || currentSnapshot?.port || 8791);
const HOST = process.env.AGGREGATOR_HOST || currentSnapshot?.host || "127.0.0.1";

server.listen(PORT, HOST, () => {
  log({ msg: "listening", host: HOST, port: PORT, runtime: RUNTIME_FILE });
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    quotaLedger.close();
    lockManager.close();
    for (const record of conversionChildren) {
      clearTimeout(record.retireTimer);
      record.child.kill("SIGTERM");
    }
    server.close(() => process.exit(0));
  });
}
