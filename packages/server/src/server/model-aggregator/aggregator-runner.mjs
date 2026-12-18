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

function orderedRoutes(routes) {
  return routes
    .map((route, index) => ({ route, index }))
    .filter(({ route }) => route.enabled)
    .sort((a, b) => b.route.priority - a.route.priority || a.index - b.index)
    .map(({ route }) => route);
}

function resolveRoute(snapshot, model) {
  if (typeof model === "string" && model.length > 0) {
    for (const route of orderedRoutes(snapshot.routes || [])) {
      if (!routeMatches(route, model)) continue;
      const target = (snapshot.targets || []).find((item) => item.id === route.targetId);
      if (!target) continue;
      const upstreamModel = route.modelOverride || model;
      return { route, target, upstreamModel, modelChanged: upstreamModel !== model };
    }
    return null;
  }
  if (snapshot.defaultTargetId) {
    const target = (snapshot.targets || []).find((item) => item.id === snapshot.defaultTargetId);
    if (target)
      return {
        route: { id: "__default__", name: "默认目标" },
        target,
        upstreamModel: "",
        modelChanged: false,
      };
  }
  return null;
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

function applyAuth(headers, target) {
  const auth = target.auth || { type: "none" };
  const secret = typeof auth.secret === "string" ? auth.secret : "";
  if (auth.type === "bearer" && secret) {
    headers.authorization = `Bearer ${secret}`;
  } else if (auth.type === "header" && auth.headerName && secret) {
    headers[String(auth.headerName).toLowerCase()] = `${auth.valuePrefix || ""}${secret}`;
  }
}

function forward({ req, res, body, resolved }) {
  const targetUrl = buildUpstreamUrl(
    resolved.target.baseUrl,
    new URL(req.url, "http://aggregator.local").pathname,
    new URL(req.url, "http://aggregator.local").search,
  );

  const headers = {};
  for (const [key, value] of Object.entries(req.headers)) {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP.has(lower) || lower === "host" || lower === "authorization") continue;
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
  applyAuth(headers, resolved.target);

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
      const outHeaders = {};
      for (const [key, value] of Object.entries(upstreamRes.headers)) {
        if (HOP_BY_HOP.has(key.toLowerCase())) continue;
        outHeaders[key] = value;
      }
      res.writeHead(upstreamRes.statusCode || 502, outHeaders);
      upstreamRes.pipe(res);
      upstreamRes.on("end", () => {
        log({
          level: "info",
          msg: "forward",
          target: resolved.target.id,
          status: upstreamRes.statusCode,
          ms: Date.now() - started,
          stream: String(outHeaders["content-type"] || "").includes("text/event-stream"),
        });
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
    if (!res.writableEnded) upstreamReq.destroy();
  });

  upstreamReq.setTimeout(0);
  if (payload.length) upstreamReq.write(payload);
  upstreamReq.end();
}

async function handleModels(res, snapshot) {
  const collected = new Map();
  await Promise.all(
    (snapshot.targets || []).map(
      (target) =>
        new Promise((resolve) => {
          try {
            const base = target.baseUrl.replace(/\/+$/, "");
            const url = new URL(base + "/models");
            const transport = url.protocol === "https:" ? https : http;
            const headers = {};
            applyAuth(headers, target);
            const upstreamReq = transport.get(url, { headers, timeout: 5000 }, (upstreamRes) => {
              const chunks = [];
              upstreamRes.on("data", (c) => chunks.push(c));
              upstreamRes.on("end", () => {
                try {
                  const json = JSON.parse(Buffer.concat(chunks).toString("utf8"));
                  for (const model of Array.isArray(json.data) ? json.data : []) {
                    if (model && model.id && !collected.has(model.id))
                      collected.set(model.id, model);
                  }
                } catch {
                  /* ignore unparsable upstream catalog */
                }
                resolve();
              });
            });
            upstreamReq.on("error", () => resolve());
            upstreamReq.on("timeout", () => {
              upstreamReq.destroy();
              resolve();
            });
          } catch {
            resolve();
          }
        }),
    ),
  );
  sendJson(res, 200, { object: "list", data: [...collected.values()] });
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

  try {
    forward({ req, res, body, resolved });
  } catch (error) {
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
    await handleModels(res, snap);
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
  process.on(signal, () => server.close(() => process.exit(0)));
}
