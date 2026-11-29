import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export const MANAGED_CLAUDE_TOOLS = ["Read", "Edit", "Write", "Glob", "Grep"] as const;
export const MANAGED_CLAUDE_BROWSER_SERVER = "paseo_managed";
export const MANAGED_CLAUDE_BROWSER_TOOL = `mcp__${MANAGED_CLAUDE_BROWSER_SERVER}__browser`;
const LOCAL_TOOLS = new Set<string>(MANAGED_CLAUDE_TOOLS);
const MODEL_URL = "https://api.anthropic.com/v1/messages";
const MAX_BODY_BYTES = 16 * 1024 * 1024;
const IDLE_LEASE_TIME_MS = 60 * 60 * 1000;
const MAX_LEASES = 1024;
const MAX_CONCURRENT_PER_LEASE = 4;
const MODEL_BETAS = new Set([
  "claude-code-20250219",
  "interleaved-thinking-2025-05-14",
  "effort-2025-11-24",
]);
const TOP_LEVEL = new Set([
  "model",
  "max_tokens",
  "messages",
  "system",
  "tools",
  "tool_choice",
  "metadata",
  "stream",
  "thinking",
  "output_config",
  "temperature",
  "top_p",
  "top_k",
  "stop_sequences",
]);

type JsonObject = Record<string, unknown>;

export interface ManagedModelLease {
  baseUrl: string;
  key: string;
  revoke(): void;
}

interface ActiveLease {
  workspaceId: string;
  baseUrl: string;
  apiKey: string;
  allowPaseoBrowser: boolean;
  expiresAt: number;
  requests: Set<AbortController>;
}

function object(value: unknown): value is JsonObject {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function onlyKeys(value: JsonObject, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function cacheControl(value: unknown): boolean {
  return (
    value === undefined ||
    (object(value) &&
      onlyKeys(value, ["type", "ttl"]) &&
      value.type === "ephemeral" &&
      (value.ttl === undefined || value.ttl === "5m" || value.ttl === "1h"))
  );
}

function textBlock(value: unknown): boolean {
  return (
    object(value) &&
    value.type === "text" &&
    typeof value.text === "string" &&
    onlyKeys(value, ["type", "text", "cache_control"]) &&
    cacheControl(value.cache_control)
  );
}

function imageBlock(value: JsonObject): boolean {
  const source = value.source;
  return (
    onlyKeys(value, ["type", "source", "cache_control"]) &&
    cacheControl(value.cache_control) &&
    object(source) &&
    onlyKeys(source, ["type", "media_type", "data"]) &&
    source.type === "base64" &&
    ["image/jpeg", "image/png", "image/gif", "image/webp"].includes(String(source.media_type)) &&
    typeof source.data === "string"
  );
}

function localToolResult(value: JsonObject): boolean {
  return (
    onlyKeys(value, ["type", "tool_use_id", "is_error", "content", "cache_control"]) &&
    typeof value.tool_use_id === "string" &&
    (value.is_error === undefined || typeof value.is_error === "boolean") &&
    (typeof value.content === "string" ||
      (Array.isArray(value.content) &&
        value.content.every(
          (block) =>
            textBlock(block) || (object(block) && block.type === "image" && imageBlock(block)),
        )))
  );
}

function contentBlock(value: unknown, allowedTool: (name: string) => boolean): boolean {
  if (!object(value) || !cacheControl(value.cache_control)) return false;
  switch (value.type) {
    case "text":
      return textBlock(value);
    case "image":
      return imageBlock(value);
    case "thinking":
      return (
        onlyKeys(value, ["type", "thinking", "signature"]) &&
        typeof value.thinking === "string" &&
        typeof value.signature === "string"
      );
    case "redacted_thinking":
      return onlyKeys(value, ["type", "data"]) && typeof value.data === "string";
    case "tool_use":
      return (
        onlyKeys(value, ["type", "id", "name", "input", "cache_control"]) &&
        typeof value.id === "string" &&
        typeof value.name === "string" &&
        allowedTool(value.name) &&
        object(value.input)
      );
    case "tool_result":
      return localToolResult(value);
    default:
      return false;
  }
}

function localSchema(value: unknown, rootDialect?: string): boolean {
  if (Array.isArray(value)) return value.every((item) => localSchema(item));
  if (!object(value)) return true;
  return Object.entries(value).every(
    ([key, nested]) =>
      (rootDialect !== undefined && key === "$schema" && nested === rootDialect) ||
      (!key.startsWith("$") && localSchema(nested)),
  );
}

function validateModelBody(value: unknown, allowPaseoBrowser: boolean): boolean {
  const allowedTool = (name: string) =>
    LOCAL_TOOLS.has(name) || (allowPaseoBrowser && name === MANAGED_CLAUDE_BROWSER_TOOL);
  if (
    !object(value) ||
    !Object.keys(value).every((key) => TOP_LEVEL.has(key)) ||
    typeof value.model !== "string" ||
    !Array.isArray(value.messages)
  )
    return false;
  if (
    value.system !== undefined &&
    typeof value.system !== "string" &&
    !(Array.isArray(value.system) && value.system.every(textBlock))
  )
    return false;
  if (
    value.output_config !== undefined &&
    !(
      object(value.output_config) &&
      onlyKeys(value.output_config, ["effort"]) &&
      ["low", "medium", "high", "xhigh", "max"].includes(String(value.output_config.effort))
    )
  ) {
    return false;
  }
  if (
    value.tools !== undefined &&
    !(
      Array.isArray(value.tools) &&
      value.tools.every(
        (tool) =>
          object(tool) &&
          onlyKeys(tool, ["name", "description", "input_schema", "cache_control", "strict"]) &&
          typeof tool.name === "string" &&
          allowedTool(tool.name) &&
          object(tool.input_schema) &&
          localSchema(
            tool.input_schema,
            tool.name === MANAGED_CLAUDE_BROWSER_TOOL
              ? "http://json-schema.org/draft-07/schema#"
              : "https://json-schema.org/draft/2020-12/schema",
          ) &&
          (tool.description === undefined || typeof tool.description === "string") &&
          (tool.strict === undefined || typeof tool.strict === "boolean") &&
          cacheControl(tool.cache_control),
      )
    )
  )
    return false;
  return value.messages.every(
    (message) =>
      object(message) &&
      onlyKeys(message, ["role", "content"]) &&
      (message.role === "user" || message.role === "assistant") &&
      (typeof message.content === "string" ||
        (Array.isArray(message.content) &&
          message.content.every((block) => contentBlock(block, allowedTool)))),
  );
}

async function readModelBody(request: IncomingMessage): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += Buffer.byteLength(chunk);
    if (size > MAX_BODY_BYTES) throw new Error("Model request exceeds body limit");
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts).toString("utf8");
}

/**
 * A model-only capability on the same port allowed by Project OS isolation.
 * Client input never selects an upstream, credential, or hosted tool.
 */
export class ManagedModelGateway {
  private readonly leases = new Map<string, ActiveLease>();

  constructor(private readonly options: { enabled(): boolean; fetch?: typeof fetch }) {}

  issueClaude(input: {
    workspaceId: string;
    port: number;
    apiKey: string;
    allowPaseoBrowser?: true;
  }): ManagedModelLease {
    if (
      !this.options.enabled() ||
      !input.workspaceId ||
      !input.apiKey.trim() ||
      !Number.isSafeInteger(input.port) ||
      input.port < 1 ||
      input.port > 65535
    ) {
      throw new Error("Managed Claude model transport is unavailable");
    }
    for (const [key, lease] of this.leases) {
      if (lease.requests.size === 0 && lease.expiresAt <= Date.now()) this.revoke(key);
    }
    if (this.leases.size >= MAX_LEASES) throw new Error("Managed model lease limit reached");
    const key = randomBytes(32).toString("base64url");
    const baseUrl = `http://127.0.0.1:${input.port}`;
    this.leases.set(key, {
      workspaceId: input.workspaceId,
      baseUrl,
      apiKey: input.apiKey,
      allowPaseoBrowser: input.allowPaseoBrowser === true,
      expiresAt: Date.now() + IDLE_LEASE_TIME_MS,
      requests: new Set(),
    });
    return { baseUrl, key, revoke: () => this.revoke(key) };
  }

  private revoke(key: string): void {
    const lease = this.leases.get(key);
    this.leases.delete(key);
    for (const request of lease?.requests ?? []) request.abort();
  }

  revokeWorkspace(workspaceId: string): void {
    for (const [key, lease] of this.leases) {
      if (lease.workspaceId === workspaceId) this.revoke(key);
    }
  }

  close(): void {
    for (const key of this.leases.keys()) this.revoke(key);
  }

  handle(request: IncomingMessage, response: ServerResponse): boolean {
    const rawUrl = request.url ?? "";
    const base = `http://127.0.0.1:${request.socket.localPort}`;
    const target = rawUrl.startsWith(`${base}/`) ? rawUrl.slice(base.length) : rawUrl;
    const message = target === "/v1/messages" || target === "/v1/messages?beta=true";
    // Claude's optional API probe is never sent outside the Host.
    if (target === "/api/hello" && request.method === "HEAD") {
      response.writeHead(404).end();
      return true;
    }
    if (!message) return false;
    const key = request.headers["x-api-key"];
    const lease = typeof key === "string" ? this.leases.get(key) : undefined;
    if (
      !lease ||
      lease.baseUrl !== base ||
      lease.expiresAt <= Date.now() ||
      !this.options.enabled() ||
      request.method !== "POST"
    ) {
      response.writeHead(403).end();
      return true;
    }
    if (lease.requests.size >= MAX_CONCURRENT_PER_LEASE) {
      response.writeHead(429).end();
      return true;
    }
    const controller = new AbortController();
    lease.requests.add(controller);
    lease.expiresAt = Date.now() + IDLE_LEASE_TIME_MS;
    response.once("close", () => controller.abort());
    void this.forward(request, response, controller.signal, lease).finally(() => {
      lease.requests.delete(controller);
    });
    return true;
  }

  private async forward(
    request: IncomingMessage,
    response: ServerResponse,
    signal: AbortSignal,
    lease: ActiveLease,
  ): Promise<void> {
    let body: string;
    try {
      const parsed: unknown = JSON.parse(await readModelBody(request));
      if (!validateModelBody(parsed, lease.allowPaseoBrowser)) {
        response.writeHead(403).end();
        return;
      }
      // Forward the object we checked; upstream must not reinterpret duplicate keys.
      body = JSON.stringify(parsed);
    } catch {
      if (!response.destroyed) response.writeHead(400).end();
      return;
    }
    if (signal.aborted || !this.options.enabled()) {
      if (!response.destroyed) response.writeHead(403).end();
      return;
    }
    try {
      const requestedBetas = request.headers["anthropic-beta"];
      const betas = (typeof requestedBetas === "string" ? requestedBetas.split(",") : [])
        .map((beta) => beta.trim())
        .filter((beta) => MODEL_BETAS.has(beta));
      const upstream = await (this.options.fetch ?? fetch)(MODEL_URL, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(10 * 60 * 1000)]),
        headers: {
          "content-type": "application/json",
          "x-api-key": lease.apiKey,
          "anthropic-version": "2023-06-01",
          ...(betas.length > 0 ? { "anthropic-beta": betas.join(",") } : {}),
        },
        body,
      });
      response.writeHead(upstream.status, {
        "content-type": upstream.headers.get("content-type") ?? "application/json",
      });
      if (upstream.body) {
        await pipeline(
          Readable.fromWeb(upstream.body as import("node:stream/web").ReadableStream),
          response,
          { signal },
        );
      } else response.end();
    } catch {
      if (response.destroyed) return;
      if (response.headersSent) response.destroy();
      else response.writeHead(502).end();
    }
  }
}
