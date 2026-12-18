import { ARK_AGENTS } from "./ark-models.js";
import type { ArkAgent, WireApi } from "./ark-models.js";

// Ark exposes Responses and Chat Completions under /v3 while Anthropic Messages lives under
// /compatible. A connection stores the shared /api prefix and resolves the wire-specific path.
const ARK_WIRE_BASES: Record<WireApi, string> = {
  responses: "/v3",
  chat_completions: "/v3",
  messages: "/compatible/v1",
};

const ARK_REQUEST_ROUTES: Record<WireApi, string> = {
  responses: "/v3/responses",
  chat_completions: "/v3/chat/completions",
  messages: "/compatible/v1/messages",
};

// Claude Code appends /v1/messages to ANTHROPIC_BASE_URL, so its native base stops at
// /compatible. Codex, TRAE CLI and OpenCode append their own protocol suffixes to /v3.
const ARK_AGENT_BASES: Record<ArkAgent, string> = {
  codex: "/v3",
  traecli: "/v3",
  opencode: "/v3",
  claude: "/compatible",
};

export function normalizeArkBaseUrl(baseUrl: string): string {
  return new URL(baseUrl).href.replace(/\/+$/, "");
}

function isArkHost(hostname: string): boolean {
  return (
    /^ark-[a-z0-9-]+\.bytedance\.net$/i.test(hostname) ||
    /^ark\.[a-z0-9-]+\.volces\.com$/i.test(hostname)
  );
}

// Only Ark hosts with the shared /api prefix use the Ark-specific path mapping. Legacy saved
// /api/v3 connections and arbitrary compatible providers keep their existing base URL semantics.
function isArkSharedPrefix(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    return isArkHost(url.hostname) && url.pathname.replace(/\/+$/, "") === "/api";
  } catch {
    return false;
  }
}

export function isLegacyArkV3BaseUrl(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    return isArkHost(url.hostname) && url.pathname.replace(/\/+$/, "") === "/api/v3";
  } catch {
    return false;
  }
}

export function wireApiRoute(wire: WireApi): string {
  return wire === "chat_completions" ? "chat/completions" : wire;
}

/** Base URL expected by protocol adapters (for example LiteLLM) that append the route. */
export function resolveArkWireBaseUrl(baseUrl: string, wire: WireApi): string {
  const base = normalizeArkBaseUrl(baseUrl);
  return isArkSharedPrefix(base) ? base + ARK_WIRE_BASES[wire] : base;
}

/** Complete request URL for the selected wire protocol. */
export function resolveArkWireUrl(baseUrl: string, wire: WireApi): string {
  const base = normalizeArkBaseUrl(baseUrl);
  return isArkSharedPrefix(base)
    ? base + ARK_REQUEST_ROUTES[wire]
    : `${base}/${wireApiRoute(wire)}`;
}

/** Base URL passed to a native Agent CLI, which appends its own protocol route. */
export function resolveArkNativeBaseUrl(baseUrl: string, agent: ArkAgent): string {
  if (!ARK_AGENTS.includes(agent)) return normalizeArkBaseUrl(baseUrl);
  const base = normalizeArkBaseUrl(baseUrl);
  return isArkSharedPrefix(base) ? base + ARK_AGENT_BASES[agent] : base;
}
