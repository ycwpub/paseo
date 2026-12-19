#!/usr/bin/env node
/**
 * Paseo built-in transparent model aggregator runtime.
 *
 * This file is intentionally dependency-free and self-contained so it can be
 * installed into a private directory and keep running independently of Paseo.
 * It is a protocol-preserving reverse proxy: no request/response conversion.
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
import { createHash, timingSafeEqual } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RUNTIME_FILE = process.env.AGGREGATOR_RUNTIME || path.join(__dirname, "runtime.json");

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

function resolveModelConcurrency(snapshot, resolved, incomingModel) {
  if (snapshot?.quota?.concurrencyEnabled !== true) return undefined;
  const target = resolved?.target;
  if (!target) return undefined;
  const upstreamModel =
    (typeof resolved.upstreamModel === "string" && resolved.upstreamModel) || incomingModel || "";
  const limits =
    target.modelConcurrency && typeof target.modelConcurrency === "object"
      ? target.modelConcurrency
      : {};
  let limit = upstreamModel ? Number(limits[upstreamModel]) : Number.NaN;
  if (!Number.isFinite(limit) || limit <= 0) {
    limit = Number(resolved?.route?.quotaMaxConcurrency);
  }
  if (!Number.isFinite(limit) || limit <= 0) return undefined;
  return {
    key: concurrencyLockId(target, upstreamModel),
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
  const { secret, fallbackLocal } = options;
  const { key, limit, timeoutMs, signal } = args;
  const started = startedAt ?? Date.now();
  if (!secret) {
    log({ level: "warn", msg: "lock coordinator secret missing", fallbackLocal });
    if (!fallbackLocal) return { status: "timeout", waitedMs: 0 };
  } else if (lastError !== undefined) {
    log({
      level: "warn",
      msg: "lock coordinator unavailable",
      error: String(lastError?.message || lastError),
      fallbackLocal,
    });
    if (!fallbackLocal) return { status: "timeout", waitedMs: Date.now() - started };
  }
  const remaining = timeoutMs <= 0 ? 0 : Math.max(0, timeoutMs - Math.max(0, Date.now() - started));
  return acquireLocalConcurrencyLock({
    key,
    limit,
    timeoutMs: remaining,
    signal,
  });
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

async function handleCoordinatorAcquire(res, payload) {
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
    sendJson(res, 200, { status: "granted", leaseId: result.leaseId });
    return;
  }
  if (result.status === "timeout") {
    sendJson(res, 200, { status: "timeout" });
    return;
  }
  sendJson(res, 400, { status: "invalid" });
}

function handleCoordinatorSettle(res, payload) {
  const leaseId = typeof payload.leaseId === "string" ? payload.leaseId : "";
  if (!leaseId) {
    sendJson(res, 400, { error: { message: "missing leaseId" } });
    return;
  }
  const tokens = Number(payload.tokens);
  const ok = quotaLedger.settle(leaseId, Number.isFinite(tokens) ? tokens : undefined);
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

async function handleCoordinatorLockAcquire(res, payload) {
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
    await handleCoordinatorAcquire(res, payload);
    return;
  }
  if (pathname === QUOTA_COORDINATOR_PATHS.settle) {
    handleCoordinatorSettle(res, payload);
    return;
  }
  if (pathname === QUOTA_COORDINATOR_PATHS.release) {
    handleCoordinatorRelease(res, payload);
    return;
  }
  if (pathname === LOCK_COORDINATOR_PATHS.acquire) {
    await handleCoordinatorLockAcquire(res, payload);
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

/* oxlint-disable complexity, no-nested-ternary -- Protocol conversion mirrors Requests, Chat Completions and Messages without external runtime dependencies. */
/* --------------------------- protocol conversion -------------------------- */

function inferProtocolFromPath(pathname) {
  if (pathname === "/messages" || pathname.endsWith("/messages")) return "messages";
  if (pathname === "/responses" || pathname.endsWith("/responses")) return "responses";
  if (pathname === "/chat/completions" || pathname.endsWith("/chat/completions"))
    return "chat_completions";
  return undefined;
}

function protocolPath(wireApi) {
  if (wireApi === "messages") return "/messages";
  if (wireApi === "responses") return "/responses";
  return "/chat/completions";
}

function contentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (!part || typeof part !== "object") return "";
      if (typeof part.text === "string") return part.text;
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function contentImages(content) {
  if (!Array.isArray(content)) return [];
  const images = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    if (part.type === "image_url") {
      const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url;
      if (typeof url === "string" && url) images.push(url);
    } else if (part.type === "input_image") {
      const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url;
      if (typeof url === "string" && url) images.push(url);
    } else if (part.type === "image" && part.source) {
      if (typeof part.source.url === "string") images.push(part.source.url);
      else if (typeof part.source.data === "string") {
        const media = part.source.media_type || "image/png";
        images.push(`data:${media};base64,${part.source.data}`);
      }
    }
  }
  return images;
}

function normalizeToolChoice(choice) {
  if (choice === undefined || choice === null) return undefined;
  if (typeof choice === "string") return choice;
  if (typeof choice !== "object") return undefined;
  if (choice.type === "auto") return "auto";
  if (choice.type === "any" || choice.type === "required") return "required";
  if (choice.type === "none") return "none";
  if (choice.type === "function") return { name: choice.function?.name ?? choice.name };
  if (choice.type === "tool" && typeof choice.name === "string") return { name: choice.name };
  if (typeof choice.name === "string") return { name: choice.name };
  return undefined;
}

function parseChatCanonical(json) {
  const canonical = { system: "", messages: [], tools: [], stream: json.stream === true };
  const systemParts = [];
  for (const message of Array.isArray(json.messages) ? json.messages : []) {
    if (!message || typeof message !== "object") continue;
    if (message.role === "system" || message.role === "developer") {
      const text = contentText(message.content);
      if (text) systemParts.push(text);
      continue;
    }
    if (message.role === "tool") {
      canonical.messages.push({
        role: "tool",
        content: contentText(message.content),
        toolCallId: message.tool_call_id,
      });
      continue;
    }
    if (message.role === "assistant") {
      const toolCalls = [];
      for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
        if (!call || typeof call !== "object") continue;
        toolCalls.push({
          id: call.id || `call_${toolCalls.length}`,
          name: call.function?.name || call.name || "",
          arguments:
            typeof call.function?.arguments === "string"
              ? call.function.arguments
              : JSON.stringify(call.function?.arguments ?? call.arguments ?? {}),
        });
      }
      canonical.messages.push({
        role: "assistant",
        content: contentText(message.content),
        ...(toolCalls.length ? { toolCalls } : {}),
      });
      continue;
    }
    canonical.messages.push({
      role: "user",
      content: contentText(message.content),
      images: contentImages(message.content),
    });
  }
  canonical.system = systemParts.join("\n\n");
  for (const tool of Array.isArray(json.tools) ? json.tools : []) {
    if (!tool || typeof tool !== "object") continue;
    const fn = tool.function ?? tool;
    if (typeof fn.name !== "string" || !fn.name) continue;
    canonical.tools.push({
      name: fn.name,
      description: typeof fn.description === "string" ? fn.description : undefined,
      parameters: fn.parameters ?? { type: "object", properties: {} },
    });
  }
  canonical.toolChoice = normalizeToolChoice(json.tool_choice);
  canonical.maxTokens =
    typeof json.max_tokens === "number"
      ? json.max_tokens
      : typeof json.max_completion_tokens === "number"
        ? json.max_completion_tokens
        : undefined;
  if (typeof json.temperature === "number") canonical.temperature = json.temperature;
  if (typeof json.top_p === "number") canonical.topP = json.top_p;
  if (typeof json.stop === "string") canonical.stop = [json.stop];
  else if (Array.isArray(json.stop))
    canonical.stop = json.stop.filter((s) => typeof s === "string");
  return canonical;
}

function parseMessagesCanonical(json) {
  const canonical = { system: "", messages: [], tools: [], stream: json.stream === true };
  if (typeof json.system === "string") canonical.system = json.system;
  else if (Array.isArray(json.system)) canonical.system = contentText(json.system);
  for (const message of Array.isArray(json.messages) ? json.messages : []) {
    if (!message || typeof message !== "object") continue;
    const blocks =
      typeof message.content === "string"
        ? [{ type: "text", text: message.content }]
        : Array.isArray(message.content)
          ? message.content
          : [];
    if (message.role === "assistant") {
      const toolCalls = [];
      let text = "";
      for (const block of blocks) {
        if (!block || typeof block !== "object") continue;
        if (block.type === "text" || typeof block.text === "string") text += block.text || "";
        if (block.type === "tool_use") {
          toolCalls.push({
            id: block.id || `call_${toolCalls.length}`,
            name: block.name || "",
            arguments:
              typeof block.input === "string" ? block.input : JSON.stringify(block.input ?? {}),
          });
        }
      }
      canonical.messages.push({
        role: "assistant",
        content: text,
        ...(toolCalls.length ? { toolCalls } : {}),
      });
      continue;
    }
    const userText = [];
    const images = [];
    const toolResults = [];
    for (const block of blocks) {
      if (!block || typeof block !== "object") continue;
      if (block.type === "tool_result") {
        toolResults.push({
          role: "tool",
          content: contentText(block.content),
          toolCallId: block.tool_use_id,
        });
        continue;
      }
      if (block.type === "text" || typeof block.text === "string") userText.push(block.text || "");
      else if (block.type === "image" && block.source) {
        if (typeof block.source.url === "string") images.push(block.source.url);
        else if (typeof block.source.data === "string") {
          images.push(`data:${block.source.media_type || "image/png"};base64,${block.source.data}`);
        }
      }
    }
    if (userText.length || images.length) {
      canonical.messages.push({ role: "user", content: userText.join("\n"), images });
    }
    canonical.messages.push(...toolResults);
  }
  for (const tool of Array.isArray(json.tools) ? json.tools : []) {
    if (!tool || typeof tool !== "object" || typeof tool.name !== "string" || !tool.name) continue;
    canonical.tools.push({
      name: tool.name,
      description: typeof tool.description === "string" ? tool.description : undefined,
      parameters: tool.input_schema ?? { type: "object", properties: {} },
    });
  }
  canonical.toolChoice = normalizeToolChoice(json.tool_choice);
  if (typeof json.max_tokens === "number") canonical.maxTokens = json.max_tokens;
  if (typeof json.temperature === "number") canonical.temperature = json.temperature;
  if (typeof json.top_p === "number") canonical.topP = json.top_p;
  if (Array.isArray(json.stop_sequences))
    canonical.stop = json.stop_sequences.filter((s) => typeof s === "string");
  return canonical;
}

function parseResponsesCanonical(json) {
  const canonical = { system: "", messages: [], tools: [], stream: json.stream === true };
  const systemParts = [];
  if (typeof json.instructions === "string" && json.instructions)
    systemParts.push(json.instructions);
  const items =
    typeof json.input === "string"
      ? [{ role: "user", content: json.input }]
      : Array.isArray(json.input)
        ? json.input
        : [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    if (item.type === "function_call") {
      const last = canonical.messages[canonical.messages.length - 1];
      const call = {
        id: item.call_id || item.id || `call_${Math.random().toString(36).slice(2, 8)}`,
        name: item.name || "",
        arguments:
          typeof item.arguments === "string"
            ? item.arguments
            : JSON.stringify(item.arguments ?? {}),
      };
      if (last && last.role === "assistant") {
        last.toolCalls = [...(last.toolCalls || []), call];
      } else {
        canonical.messages.push({ role: "assistant", content: "", toolCalls: [call] });
      }
      continue;
    }
    if (item.type === "function_call_output") {
      canonical.messages.push({
        role: "tool",
        content: typeof item.output === "string" ? item.output : contentText(item.output),
        toolCallId: item.call_id,
      });
      continue;
    }
    const role = item.role || (item.type === "message" ? item.role : undefined);
    if (role === "system" || role === "developer") {
      const text = contentText(item.content);
      if (text) systemParts.push(text);
      continue;
    }
    if (role === "assistant") {
      const toolCalls = Array.isArray(item.tool_calls)
        ? item.tool_calls.map((call, index) => ({
            id: call.id || `call_${index}`,
            name: call.function?.name || call.name || "",
            arguments:
              typeof call.function?.arguments === "string"
                ? call.function.arguments
                : JSON.stringify(call.function?.arguments ?? {}),
          }))
        : [];
      canonical.messages.push({
        role: "assistant",
        content: contentText(item.content),
        ...(toolCalls.length ? { toolCalls } : {}),
      });
      continue;
    }
    canonical.messages.push({
      role: "user",
      content: contentText(item.content),
      images: contentImages(item.content),
    });
  }
  canonical.system = systemParts.join("\n\n");
  for (const tool of Array.isArray(json.tools) ? json.tools : []) {
    if (!tool || typeof tool !== "object") continue;
    const fn = tool.function ?? tool;
    if (typeof fn.name !== "string" || !fn.name) continue;
    canonical.tools.push({
      name: fn.name,
      description: typeof fn.description === "string" ? fn.description : undefined,
      parameters: fn.parameters ?? { type: "object", properties: {} },
    });
  }
  canonical.toolChoice = normalizeToolChoice(json.tool_choice);
  if (typeof json.max_output_tokens === "number") canonical.maxTokens = json.max_output_tokens;
  if (typeof json.temperature === "number") canonical.temperature = json.temperature;
  if (typeof json.top_p === "number") canonical.topP = json.top_p;
  return canonical;
}

function parseCanonicalRequest(protocol, json) {
  if (protocol === "messages") return parseMessagesCanonical(json);
  if (protocol === "responses") return parseResponsesCanonical(json);
  return parseChatCanonical(json);
}

function buildChatRequestBody(canonical, model) {
  const messages = [];
  if (canonical.system) messages.push({ role: "system", content: canonical.system });
  for (const message of canonical.messages) {
    if (message.role === "tool") {
      messages.push({
        role: "tool",
        tool_call_id: message.toolCallId,
        content: message.content || "",
      });
      continue;
    }
    if (message.role === "assistant") {
      messages.push({
        role: "assistant",
        content: message.content || null,
        ...(message.toolCalls?.length
          ? {
              tool_calls: message.toolCalls.map((call) => ({
                id: call.id,
                type: "function",
                function: { name: call.name, arguments: call.arguments },
              })),
            }
          : {}),
      });
      continue;
    }
    if (message.images?.length) {
      messages.push({
        role: "user",
        content: [
          ...(message.content ? [{ type: "text", text: message.content }] : []),
          ...message.images.map((url) => ({ type: "image_url", image_url: { url } })),
        ],
      });
    } else {
      messages.push({ role: "user", content: message.content || "" });
    }
  }
  const body = {
    model,
    messages,
    ...(canonical.stream ? { stream: true } : {}),
    ...(canonical.maxTokens !== undefined ? { max_tokens: canonical.maxTokens } : {}),
    ...(canonical.temperature !== undefined ? { temperature: canonical.temperature } : {}),
    ...(canonical.topP !== undefined ? { top_p: canonical.topP } : {}),
    ...(canonical.stop?.length ? { stop: canonical.stop } : {}),
  };
  if (canonical.tools?.length) {
    body.tools = canonical.tools.map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        ...(tool.description ? { description: tool.description } : {}),
        parameters: tool.parameters ?? { type: "object", properties: {} },
      },
    }));
  }
  if (canonical.toolChoice !== undefined) {
    if (typeof canonical.toolChoice === "string") body.tool_choice = canonical.toolChoice;
    else body.tool_choice = { type: "function", function: { name: canonical.toolChoice.name } };
  }
  return body;
}

function buildMessagesRequestBody(canonical, model) {
  const messages = [];
  const pushMessage = (role, blocks) => {
    if (!blocks.length) return;
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else messages.push({ role, content: blocks });
  };
  for (const message of canonical.messages) {
    if (message.role === "tool") {
      pushMessage("user", [
        {
          type: "tool_result",
          tool_use_id: message.toolCallId,
          content: [{ type: "text", text: message.content || "" }],
        },
      ]);
      continue;
    }
    if (message.role === "assistant") {
      const blocks = [];
      if (message.content) blocks.push({ type: "text", text: message.content });
      for (const call of message.toolCalls || []) {
        let input = {};
        try {
          input = JSON.parse(call.arguments || "{}");
        } catch {
          input = {};
        }
        blocks.push({ type: "tool_use", id: call.id, name: call.name, input });
      }
      pushMessage("assistant", blocks);
      continue;
    }
    const blocks = [];
    if (message.content) blocks.push({ type: "text", text: message.content });
    for (const url of message.images || []) {
      const match = /^data:([^;]+);base64,(.*)$/s.exec(url);
      blocks.push(
        match
          ? {
              type: "image",
              source: { type: "base64", media_type: match[1], data: match[2] },
            }
          : { type: "image", source: { type: "url", url } },
      );
    }
    pushMessage("user", blocks);
  }
  const body = {
    model,
    messages,
    max_tokens: canonical.maxTokens ?? 4096,
    ...(canonical.system ? { system: canonical.system } : {}),
    ...(canonical.stream ? { stream: true } : {}),
    ...(canonical.temperature !== undefined ? { temperature: canonical.temperature } : {}),
    ...(canonical.topP !== undefined ? { top_p: canonical.topP } : {}),
    ...(canonical.stop?.length ? { stop_sequences: canonical.stop } : {}),
  };
  if (canonical.tools?.length) {
    body.tools = canonical.tools.map((tool) => ({
      name: tool.name,
      ...(tool.description ? { description: tool.description } : {}),
      input_schema: tool.parameters ?? { type: "object", properties: {} },
    }));
  }
  if (canonical.toolChoice !== undefined) {
    if (canonical.toolChoice === "auto") body.tool_choice = { type: "auto" };
    else if (canonical.toolChoice === "required") body.tool_choice = { type: "any" };
    else if (canonical.toolChoice === "none") body.tool_choice = { type: "none" };
    else body.tool_choice = { type: "tool", name: canonical.toolChoice.name };
  }
  return body;
}

function buildResponsesRequestBody(canonical, model) {
  const input = [];
  for (const message of canonical.messages) {
    if (message.role === "tool") {
      input.push({
        type: "function_call_output",
        call_id: message.toolCallId,
        output: message.content || "",
      });
      continue;
    }
    if (message.role === "assistant") {
      if (message.content) {
        input.push({
          role: "assistant",
          content: [{ type: "output_text", text: message.content }],
        });
      }
      for (const call of message.toolCalls || []) {
        input.push({
          type: "function_call",
          call_id: call.id,
          name: call.name,
          arguments: call.arguments || "{}",
        });
      }
      continue;
    }
    const content = [];
    if (message.content) content.push({ type: "input_text", text: message.content });
    for (const url of message.images || []) {
      content.push({ type: "input_image", image_url: url });
    }
    input.push({ role: "user", content: content.length ? content : "" });
  }
  const body = {
    model,
    input,
    ...(canonical.system ? { instructions: canonical.system } : {}),
    ...(canonical.stream ? { stream: true } : {}),
    ...(canonical.maxTokens !== undefined ? { max_output_tokens: canonical.maxTokens } : {}),
    ...(canonical.temperature !== undefined ? { temperature: canonical.temperature } : {}),
    ...(canonical.topP !== undefined ? { top_p: canonical.topP } : {}),
  };
  if (canonical.tools?.length) {
    body.tools = canonical.tools.map((tool) => ({
      type: "function",
      name: tool.name,
      ...(tool.description ? { description: tool.description } : {}),
      parameters: tool.parameters ?? { type: "object", properties: {} },
    }));
  }
  if (canonical.toolChoice !== undefined) {
    body.tool_choice =
      typeof canonical.toolChoice === "string"
        ? canonical.toolChoice
        : { type: "function", name: canonical.toolChoice.name };
  }
  return body;
}

function buildUpstreamRequestBody(protocol, canonical, model) {
  if (protocol === "messages") return buildMessagesRequestBody(canonical, model);
  if (protocol === "responses") return buildResponsesRequestBody(canonical, model);
  return buildChatRequestBody(canonical, model);
}

function usageFromRaw(usage) {
  if (!usage || typeof usage !== "object") return undefined;
  const input =
    Number(usage.input_tokens || 0) +
    Number(usage.cache_creation_input_tokens || 0) +
    Number(usage.cache_read_input_tokens || 0) +
    Number(usage.prompt_tokens || 0);
  const output = Number(usage.output_tokens || 0) + Number(usage.completion_tokens || 0);
  const total = Number(usage.total_tokens || 0) || input + output;
  if (!input && !output && !total) return undefined;
  return { input, output, total };
}

function normalizeFinishReason(reason) {
  if (!reason || typeof reason !== "string") return undefined;
  if (reason === "end_turn" || reason === "stop" || reason === "stop_sequence") return "stop";
  if (reason === "max_tokens" || reason === "length") return "length";
  if (reason === "tool_use" || reason === "tool_calls" || reason === "function_call")
    return "tool_calls";
  if (reason === "content_filter") return "content_filter";
  return reason;
}

function parseResponseCanonical(protocol, json) {
  const result = {
    id: json?.id,
    model: json?.model,
    text: "",
    toolCalls: [],
    finishReason: undefined,
    usage: undefined,
  };
  if (protocol === "messages") {
    for (const block of Array.isArray(json?.content) ? json.content : []) {
      if (block?.type === "text") result.text += block.text || "";
      else if (block?.type === "tool_use") {
        result.toolCalls.push({
          id: block.id || `call_${result.toolCalls.length}`,
          name: block.name || "",
          arguments: JSON.stringify(block.input ?? {}),
        });
      }
    }
    result.finishReason = normalizeFinishReason(json?.stop_reason);
    result.usage = usageFromRaw(json?.usage);
    return result;
  }
  if (protocol === "responses") {
    for (const item of Array.isArray(json?.output) ? json.output : []) {
      if (item?.type === "message") {
        result.text += contentText(item.content);
      } else if (item?.type === "function_call") {
        result.toolCalls.push({
          id: item.call_id || item.id || `call_${result.toolCalls.length}`,
          name: item.name || "",
          arguments:
            typeof item.arguments === "string"
              ? item.arguments
              : JSON.stringify(item.arguments ?? {}),
        });
      }
    }
    result.finishReason =
      json?.status === "incomplete" ? "length" : result.toolCalls.length ? "tool_calls" : "stop";
    result.usage = usageFromRaw(json?.usage);
    return result;
  }
  const choice = json?.choices?.[0];
  const message = choice?.message;
  if (message) {
    result.text = contentText(message.content);
    for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
      result.toolCalls.push({
        id: call.id || `call_${result.toolCalls.length}`,
        name: call.function?.name || call.name || "",
        arguments:
          typeof call.function?.arguments === "string"
            ? call.function.arguments
            : JSON.stringify(call.function?.arguments ?? {}),
      });
    }
  }
  result.finishReason =
    normalizeFinishReason(choice?.finish_reason) ||
    (result.toolCalls.length ? "tool_calls" : "stop");
  result.usage = usageFromRaw(json?.usage);
  return result;
}

function finishReasonFor(protocol, finishReason) {
  if (protocol === "messages") {
    if (finishReason === "length") return "max_tokens";
    if (finishReason === "tool_calls") return "tool_use";
    if (finishReason === "stop") return "end_turn";
    return finishReason || "end_turn";
  }
  if (
    finishReason === "tool_calls" ||
    finishReason === "length" ||
    finishReason === "content_filter"
  )
    return finishReason;
  return "stop";
}

function buildResponseJson(protocol, result, model, fallbackId) {
  const id = result.id || fallbackId;
  const usage = result.usage;
  if (protocol === "messages") {
    const content = [];
    if (result.text) content.push({ type: "text", text: result.text });
    for (const call of result.toolCalls) {
      let input = {};
      try {
        input = JSON.parse(call.arguments || "{}");
      } catch {
        input = {};
      }
      content.push({ type: "tool_use", id: call.id, name: call.name, input });
    }
    return {
      id: id || `msg_${Date.now().toString(36)}`,
      type: "message",
      role: "assistant",
      model,
      content,
      stop_reason: finishReasonFor("messages", result.finishReason),
      stop_sequence: null,
      usage: { input_tokens: usage?.input || 0, output_tokens: usage?.output || 0 },
    };
  }
  if (protocol === "responses") {
    const output = [];
    if (result.text || result.toolCalls.length === 0) {
      output.push({
        type: "message",
        id: `msg_${id || Date.now().toString(36)}`,
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: result.text, annotations: [] }],
      });
    }
    for (const call of result.toolCalls) {
      output.push({
        type: "function_call",
        id: `fc_${call.id}`,
        call_id: call.id,
        name: call.name,
        arguments: call.arguments,
        status: "completed",
      });
    }
    return {
      id: id || `resp_${Date.now().toString(36)}`,
      object: "response",
      created_at: Math.floor(Date.now() / 1000),
      status: result.finishReason === "length" ? "incomplete" : "completed",
      model,
      output,
      usage: {
        input_tokens: usage?.input || 0,
        output_tokens: usage?.output || 0,
        total_tokens: usage?.total || (usage?.input || 0) + (usage?.output || 0),
      },
    };
  }
  const message = { role: "assistant", content: result.text || "" };
  if (result.toolCalls.length) {
    message.tool_calls = result.toolCalls.map((call, index) => ({
      index,
      id: call.id,
      type: "function",
      function: { name: call.name, arguments: call.arguments },
    }));
  }
  return {
    id: id || `chatcmpl_${Date.now().toString(36)}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message,
        finish_reason: finishReasonFor("chat_completions", result.finishReason),
      },
    ],
    usage: {
      prompt_tokens: usage?.input || 0,
      completion_tokens: usage?.output || 0,
      total_tokens: usage?.total || (usage?.input || 0) + (usage?.output || 0),
    },
  };
}

function createSseReader(onEvent) {
  let buffer = "";
  const flushEvent = (raw) => {
    let eventName = "";
    const dataLines = [];
    for (const line of raw.split(/\r?\n/)) {
      if (line.startsWith("event:")) eventName = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length || eventName) onEvent(eventName, dataLines.join("\n"));
  };
  return {
    push(chunk) {
      buffer += chunk;
      for (;;) {
        const match = /\r?\n\r?\n/.exec(buffer);
        if (!match) break;
        const raw = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        flushEvent(raw);
      }
    },
    finish() {
      if (buffer.trim()) {
        const raw = buffer;
        buffer = "";
        flushEvent(raw);
      }
    },
  };
}

function createDownstreamStreamWriter(res, protocol, meta) {
  const id =
    meta.id ||
    `${protocol === "messages" ? "msg" : protocol === "responses" ? "resp" : "chatcmpl"}_${Date.now().toString(36)}`;
  const created = Math.floor(Date.now() / 1000);
  let started = false;
  let finished = false;
  let text = "";
  let textBlockStarted = false;
  const toolBlocks = [];
  const toolByIndex = new Map();
  let nextBlockIndex = 0;
  let usage = { input: 0, output: 0, total: 0 };
  let finishReason = "stop";

  const writeEvent = (event, data) => {
    if (res.writableEnded || res.destroyed) return;
    if (event) res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };
  const start = () => {
    if (started) return;
    started = true;
    if (protocol === "chat_completions") {
      writeEvent(null, {
        id,
        object: "chat.completion.chunk",
        created,
        model: meta.model,
        choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
      });
    } else if (protocol === "messages") {
      writeEvent("message_start", {
        type: "message_start",
        message: {
          id,
          type: "message",
          role: "assistant",
          model: meta.model,
          content: [],
          stop_reason: null,
          usage: { input_tokens: 0, output_tokens: 0 },
        },
      });
    } else {
      writeEvent("response.created", {
        type: "response.created",
        response: {
          id,
          object: "response",
          created_at: created,
          status: "in_progress",
          model: meta.model,
          output: [],
        },
      });
    }
  };
  const ensureTextBlock = () => {
    if (textBlockStarted) return;
    textBlockStarted = true;
    if (protocol === "messages") {
      writeEvent("content_block_start", {
        type: "content_block_start",
        index: nextBlockIndex,
        content_block: { type: "text", text: "" },
      });
      nextBlockIndex += 1;
    } else if (protocol === "responses") {
      writeEvent("response.output_item.added", {
        type: "response.output_item.added",
        output_index: 0,
        item: {
          type: "message",
          id: `msg_${id}`,
          role: "assistant",
          status: "in_progress",
          content: [],
        },
      });
      writeEvent("response.content_part.added", {
        type: "response.content_part.added",
        item_id: `msg_${id}`,
        output_index: 0,
        content_index: 0,
        part: { type: "output_text", text: "" },
      });
    }
  };
  return {
    push(events) {
      for (const event of events) {
        if (event.type === "usage" && event.usage) {
          usage = {
            input: event.usage.input || usage.input,
            output: event.usage.output || usage.output,
            total: event.usage.total || (event.usage.input || 0) + (event.usage.output || 0),
          };
          continue;
        }
        if (event.type === "finish") {
          finishReason = normalizeFinishReason(event.reason) || "stop";
          continue;
        }
        if (event.type === "done") continue;
        start();
        if (event.type === "text_delta" && event.text) {
          text += event.text;
          if (protocol === "chat_completions") {
            writeEvent(null, {
              id,
              object: "chat.completion.chunk",
              created,
              model: meta.model,
              choices: [{ index: 0, delta: { content: event.text }, finish_reason: null }],
            });
          } else if (protocol === "messages") {
            ensureTextBlock();
            writeEvent("content_block_delta", {
              type: "content_block_delta",
              index: 0,
              delta: { type: "text_delta", text: event.text },
            });
          } else {
            ensureTextBlock();
            writeEvent("response.output_text.delta", {
              type: "response.output_text.delta",
              item_id: `msg_${id}`,
              output_index: 0,
              content_index: 0,
              delta: event.text,
            });
          }
          continue;
        }
        if (event.type === "tool_call_start") {
          let state = toolByIndex.get(event.index);
          if (!state) {
            state = {
              index: event.index,
              id: event.id || `call_${event.index}`,
              name: event.name || "",
              arguments: "",
              blockIndex: undefined,
            };
            toolByIndex.set(event.index, state);
            toolBlocks.push(state);
          }
          if (protocol === "chat_completions") {
            writeEvent(null, {
              id,
              object: "chat.completion.chunk",
              created,
              model: meta.model,
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: event.index,
                        id: state.id,
                        type: "function",
                        function: { name: state.name, arguments: "" },
                      },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            });
          } else if (protocol === "messages") {
            state.blockIndex = nextBlockIndex;
            nextBlockIndex += 1;
            writeEvent("content_block_start", {
              type: "content_block_start",
              index: state.blockIndex,
              content_block: { type: "tool_use", id: state.id, name: state.name, input: {} },
            });
          } else {
            state.outputIndex = toolBlocks.length - 1;
            writeEvent("response.output_item.added", {
              type: "response.output_item.added",
              output_index: state.outputIndex,
              item: {
                type: "function_call",
                id: `fc_${state.id}`,
                call_id: state.id,
                name: state.name,
                arguments: "",
                status: "in_progress",
              },
            });
          }
          continue;
        }
        if (event.type === "tool_call_delta") {
          const state = toolByIndex.get(event.index);
          if (!state) continue;
          state.arguments += event.arguments || "";
          if (protocol === "chat_completions") {
            writeEvent(null, {
              id,
              object: "chat.completion.chunk",
              created,
              model: meta.model,
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      { index: event.index, function: { arguments: event.arguments || "" } },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            });
          } else if (protocol === "messages") {
            writeEvent("content_block_delta", {
              type: "content_block_delta",
              index: state.blockIndex,
              delta: { type: "input_json_delta", partial_json: event.arguments || "" },
            });
          } else {
            writeEvent("response.function_call_arguments.delta", {
              type: "response.function_call_arguments.delta",
              item_id: `fc_${state.id}`,
              output_index: state.outputIndex,
              delta: event.arguments || "",
            });
          }
          continue;
        }
        if (event.type === "error") {
          writeEvent("error", {
            type: "error",
            error: { type: "api_error", message: event.message || "upstream error" },
          });
        }
      }
    },
    end() {
      if (finished) return;
      finished = true;
      start();
      if (protocol === "chat_completions") {
        writeEvent(null, {
          id,
          object: "chat.completion.chunk",
          created,
          model: meta.model,
          choices: [
            {
              index: 0,
              delta: {},
              finish_reason: finishReasonFor("chat_completions", finishReason),
            },
          ],
          usage: {
            prompt_tokens: usage.input,
            completion_tokens: usage.output,
            total_tokens: usage.total || usage.input + usage.output,
          },
        });
        if (!res.writableEnded && !res.destroyed) res.write("data: [DONE]\n\n");
      } else if (protocol === "messages") {
        if (textBlockStarted)
          writeEvent("content_block_stop", { type: "content_block_stop", index: 0 });
        for (const state of toolBlocks) {
          if (state.blockIndex !== undefined) {
            writeEvent("content_block_stop", {
              type: "content_block_stop",
              index: state.blockIndex,
            });
          }
        }
        writeEvent("message_delta", {
          type: "message_delta",
          delta: { stop_reason: finishReasonFor("messages", finishReason), stop_sequence: null },
          usage: { output_tokens: usage.output },
        });
        writeEvent("message_stop", { type: "message_stop" });
      } else {
        const output = [];
        if (textBlockStarted) {
          output.push({
            type: "message",
            id: `msg_${id}`,
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text, annotations: [] }],
          });
          writeEvent("response.output_text.done", {
            type: "response.output_text.done",
            item_id: `msg_${id}`,
            output_index: 0,
            content_index: 0,
            text,
          });
          writeEvent("response.content_part.done", {
            type: "response.content_part.done",
            item_id: `msg_${id}`,
            output_index: 0,
            content_index: 0,
            part: { type: "output_text", text, annotations: [] },
          });
          writeEvent("response.output_item.done", {
            type: "response.output_item.done",
            output_index: 0,
            item: output[0],
          });
        }
        for (const state of toolBlocks) {
          output.push({
            type: "function_call",
            id: `fc_${state.id}`,
            call_id: state.id,
            name: state.name,
            arguments: state.arguments,
            status: "completed",
          });
          writeEvent("response.function_call_arguments.done", {
            type: "response.function_call_arguments.done",
            item_id: `fc_${state.id}`,
            output_index: state.outputIndex,
            arguments: state.arguments,
          });
          writeEvent("response.output_item.done", {
            type: "response.output_item.done",
            output_index: state.outputIndex,
            item: output[state.outputIndex] || {
              type: "function_call",
              id: `fc_${state.id}`,
              call_id: state.id,
              name: state.name,
              arguments: state.arguments,
              status: "completed",
            },
          });
        }
        const response = {
          id,
          object: "response",
          created_at: created,
          status: finishReason === "length" ? "incomplete" : "completed",
          model: meta.model,
          output,
          usage: {
            input_tokens: usage.input,
            output_tokens: usage.output,
            total_tokens: usage.total || usage.input + usage.output,
          },
        };
        writeEvent("response.completed", { type: "response.completed", response });
      }
      if (!res.writableEnded && !res.destroyed) res.end();
    },
  };
}

function createUpstreamEventParser(protocol, emit) {
  let currentToolIndex = -1;
  const toolMap = new Map();
  const handleJson = (json) => {
    if (!json || typeof json !== "object") return;
    if (json.type === "error" || json.error) {
      emit({ type: "error", message: json.error?.message || json.message || "upstream error" });
      return;
    }
    if (protocol === "messages") {
      if (json.type === "message_start") {
        const usage = usageFromRaw(json.message?.usage);
        if (usage) emit({ type: "usage", usage });
        return;
      }
      if (json.type === "content_block_start") {
        const block = json.content_block || {};
        if (block.type === "tool_use") {
          currentToolIndex += 1;
          toolMap.set(json.index, currentToolIndex);
          emit({
            type: "tool_call_start",
            index: currentToolIndex,
            id: block.id,
            name: block.name,
          });
        }
        return;
      }
      if (json.type === "content_block_delta") {
        if (json.delta?.type === "text_delta" && json.delta.text) {
          emit({ type: "text_delta", text: json.delta.text });
        } else if (json.delta?.type === "input_json_delta") {
          const toolIndex = toolMap.get(json.index);
          if (toolIndex !== undefined)
            emit({
              type: "tool_call_delta",
              index: toolIndex,
              arguments: json.delta.partial_json || "",
            });
        }
        return;
      }
      if (json.type === "message_delta") {
        const usage = usageFromRaw(json.usage);
        if (usage) emit({ type: "usage", usage });
        if (json.delta?.stop_reason) emit({ type: "finish", reason: json.delta.stop_reason });
        return;
      }
      if (json.type === "message_stop") {
        emit({ type: "done" });
      }
      return;
    }
    if (protocol === "responses") {
      if (json.type === "response.output_item.added" && json.item?.type === "function_call") {
        const index = json.output_index ?? 0;
        currentToolIndex += 1;
        toolMap.set(index, currentToolIndex);
        emit({
          type: "tool_call_start",
          index: currentToolIndex,
          id: json.item.call_id || json.item.id,
          name: json.item.name,
        });
        return;
      }
      if (json.type === "response.output_text.delta") {
        if (json.delta) emit({ type: "text_delta", text: json.delta });
        return;
      }
      if (json.type === "response.function_call_arguments.delta") {
        const toolIndex = toolMap.get(json.output_index ?? 0);
        if (toolIndex !== undefined)
          emit({ type: "tool_call_delta", index: toolIndex, arguments: json.delta || "" });
        return;
      }
      if (
        json.type === "response.completed" ||
        json.type === "response.incomplete" ||
        json.type === "response.failed"
      ) {
        const usage = usageFromRaw(json.response?.usage);
        if (usage) emit({ type: "usage", usage });
        const status = json.response?.status;
        emit({ type: "finish", reason: status === "incomplete" ? "length" : "stop" });
        emit({ type: "done" });
        return;
      }
      if (json.type === "response.created") return;
      return;
    }
    const choice = json.choices?.[0];
    if (choice?.delta) {
      if (choice.delta.content) emit({ type: "text_delta", text: choice.delta.content });
      for (const call of Array.isArray(choice.delta.tool_calls) ? choice.delta.tool_calls : []) {
        const index = call.index ?? 0;
        if (!toolMap.has(index)) {
          currentToolIndex += 1;
          toolMap.set(index, currentToolIndex);
          emit({
            type: "tool_call_start",
            index: currentToolIndex,
            id: call.id || `call_${currentToolIndex}`,
            name: call.function?.name || call.name || "",
          });
        }
        if (call.function?.arguments) {
          emit({
            type: "tool_call_delta",
            index: toolMap.get(index),
            arguments: call.function.arguments,
          });
        }
      }
      if (choice.finish_reason) emit({ type: "finish", reason: choice.finish_reason });
    }
    const usage = usageFromRaw(json.usage);
    if (usage) emit({ type: "usage", usage });
  };

  if (protocol === "chat_completions") {
    const reader = createSseReader((_event, data) => {
      if (!data || data === "[DONE]") return;
      try {
        handleJson(JSON.parse(data));
      } catch {
        /* ignore malformed frame */
      }
    });
    return { push: (chunk) => reader.push(chunk), finish: () => reader.finish() };
  }
  if (protocol === "messages") {
    const reader = createSseReader((_event, data) => {
      if (!data) return;
      try {
        handleJson(JSON.parse(data));
      } catch {
        /* ignore malformed frame */
      }
    });
    return { push: (chunk) => reader.push(chunk), finish: () => reader.finish() };
  }
  const reader = createSseReader((_event, data) => {
    if (!data) return;
    try {
      handleJson(JSON.parse(data));
    } catch {
      /* ignore malformed frame */
    }
  });
  return { push: (chunk) => reader.push(chunk), finish: () => reader.finish() };
}

function buildConvertedUpstreamBody(inboundProtocol, targetWireApi, json, upstreamModel) {
  const canonical = parseCanonicalRequest(inboundProtocol, json);
  const body = buildUpstreamRequestBody(targetWireApi, canonical, upstreamModel);
  if (targetWireApi === "responses" && canonical.stream) {
    body.stream = true;
  }
  return body;
}

/* oxlint-enable complexity, no-nested-ternary */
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
  const targetUrl = resolveForwardTargetUrl(
    resolved.target,
    conversion ? conversion.to : inboundWireApi,
    incomingUrl,
    upstreamPathname,
  );

  const headers = {};
  for (const [key, value] of Object.entries(req.headers)) {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP.has(lower) || lower === "host") continue;
    headers[key] = value;
  }

  let payload = body;
  if (resolved.modelChanged && body.length) {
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
    if (conversion.to === "messages" && !headers["anthropic-version"]) {
      headers["anthropic-version"] = "2023-06-01";
    }
  }
  stripSyntheticCredentials(headers);
  if (!hasClientCredential(headers)) applyAuth(headers, resolved.target);

  let quotaSettled = false;
  let concurrencyReleased = false;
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
  const upstreamReq = transport.request(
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
        log({
          level: "error",
          msg: "upstream stream error",
          target: resolved.target.id,
          error: String(error?.message || error),
        });
        if (okStatus) settleQuotaConservative("upstream_stream_error");
        else releaseQuota("upstream_stream_error");
        releaseConcurrency("upstream_stream_error");
      });
      upstreamRes.on("close", () => {
        if (upstreamCompleted) return;
        if (okStatus) settleQuotaConservative("upstream_stream_closed");
        else releaseQuota("upstream_stream_closed");
        releaseConcurrency("upstream_stream_closed");
      });

      if (!conversion) {
        if (collector) upstreamRes.on("data", (chunk) => collector.feed(chunk));
        upstreamRes.on("end", () => {
          upstreamCompleted = true;
          finishQuota();
        });
        res.writeHead(statusCode, outHeaders);
        upstreamRes.pipe(res);
        return;
      }
      if (!okStatus) {
        res.writeHead(statusCode, outHeaders);
        upstreamRes.pipe(res);
        upstreamRes.on("end", () => {
          upstreamCompleted = true;
          finishQuota();
        });
        return;
      }

      const requestedStream = conversion.requestedStream === true;
      if (isSse || requestedStream) {
        const streamHeaders = { ...outHeaders };
        delete streamHeaders["content-length"];
        streamHeaders["content-type"] = "text/event-stream; charset=utf-8";
        streamHeaders["cache-control"] = "no-cache, no-transform";
        res.writeHead(statusCode, streamHeaders);
        const writer = createDownstreamStreamWriter(res, conversion.from, {
          id: conversion.requestId,
          model: conversion.requestedModel || resolved.upstreamModel,
        });
        let parsedAny = false;
        if (isSse) {
          const parser = createUpstreamEventParser(conversion.to, (event) => {
            writer.push([event]);
          });
          upstreamRes.on("data", (chunk) => {
            if (collector) collector.feed(chunk);
            parser.push(chunk.toString("utf8"));
          });
          upstreamRes.on("end", () => {
            upstreamCompleted = true;
            parser.finish();
            writer.end();
            finishQuota();
          });
        } else {
          const chunks = [];
          upstreamRes.on("data", (chunk) => {
            if (collector) collector.feed(chunk);
            chunks.push(chunk);
          });
          upstreamRes.on("end", () => {
            upstreamCompleted = true;
            try {
              const json = JSON.parse(Buffer.concat(chunks).toString("utf8"));
              const canonical = parseResponseCanonical(conversion.to, json);
              const events = [];
              if (canonical.usage) events.push({ type: "usage", usage: canonical.usage });
              if (canonical.text) events.push({ type: "text_delta", text: canonical.text });
              canonical.toolCalls.forEach((call, index) => {
                events.push({ type: "tool_call_start", index, id: call.id, name: call.name });
                if (call.arguments)
                  events.push({ type: "tool_call_delta", index, arguments: call.arguments });
              });
              events.push({ type: "finish", reason: canonical.finishReason || "stop" });
              events.push({ type: "done" });
              writer.push(events);
              parsedAny = true;
            } catch {
              writer.push([{ type: "error", message: "invalid upstream response" }]);
            }
            void parsedAny;
            writer.end();
            finishQuota();
          });
        }
        return;
      }

      // Non-streaming JSON response conversion.
      const chunks = [];
      upstreamRes.on("data", (chunk) => {
        if (collector) collector.feed(chunk);
        chunks.push(chunk);
      });
      upstreamRes.on("end", () => {
        upstreamCompleted = true;
        let json;
        try {
          json = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          res.writeHead(502, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "invalid upstream JSON response" } }));
          finishQuota();
          return;
        }
        if (json && json.error) {
          res.writeHead(statusCode, { "content-type": "application/json" });
          res.end(JSON.stringify(json));
          finishQuota();
          return;
        }
        const canonical = parseResponseCanonical(conversion.to, json);
        const downstream = buildResponseJson(
          conversion.from,
          canonical,
          conversion.requestedModel || json.model || resolved.upstreamModel,
          json.id,
        );
        const responseText = JSON.stringify(downstream);
        res.writeHead(200, {
          "content-type": "application/json; charset=utf-8",
          "content-length": String(Buffer.byteLength(responseText)),
        });
        res.end(responseText);
        finishQuota();
      });
    },
  );

  upstreamReq.on("error", (error) => {
    log({
      level: "error",
      msg: "upstream error",
      target: resolved.target.id,
      error: String(error?.message || error),
    });
    if (res.headersSent) settleQuotaConservative("upstream_request_error");
    else releaseQuota("upstream_request_error");
    releaseConcurrency("upstream_request_error");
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

  // Client gone: cancel the upstream request promptly.
  req.on("close", () => {
    if (!res.writableEnded) {
      releaseConcurrency("client_closed");
      upstreamReq.destroy();
    }
  });

  upstreamReq.setTimeout(0);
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
      return priorityB - priorityA || a.index - b.index;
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
  let upstreamPathname;
  let conversion;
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
    const upstreamModel =
      resolved.upstreamModel || (typeof originalJson.model === "string" ? originalJson.model : "");
    let converted;
    try {
      converted = buildConvertedUpstreamBody(
        inboundProtocol,
        targetWireApi,
        originalJson,
        upstreamModel,
      );
    } catch (error) {
      sendJson(res, 400, {
        error: {
          type: "aggregator_conversion_error",
          message: `协议转换失败：${error?.message || error}`,
        },
      });
      return;
    }
    body = Buffer.from(JSON.stringify(converted), "utf8");
    upstreamPathname = protocolPath(targetWireApi);
    conversion = {
      from: inboundProtocol,
      to: targetWireApi,
      requestedModel:
        typeof originalJson.model === "string" ? originalJson.model : resolved.upstreamModel,
      requestedStream: originalJson.stream === true,
      requestId: converted.id,
    };
    log({
      level: "info",
      msg: "protocol conversion",
      target: resolved.target.id,
      from: inboundProtocol,
      to: targetWireApi,
    });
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

  try {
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
    sendJson(res, 200, { ok: true, service: "paseo-model-aggregator", port: snap.port });
    return;
  }

  if (isModelsRequest(req, pathname)) {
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
    server.close(() => process.exit(0));
  });
}
