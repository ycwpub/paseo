import type { AggregatorAgent, AggregatorSourceType } from "./model-aggregator.js";

export type AggregatorWireApi = "responses" | "chat_completions" | "messages";

export const AGGREGATOR_WIRE_APIS: readonly AggregatorWireApi[] = [
  "responses",
  "chat_completions",
  "messages",
];

export const AGGREGATOR_DEFAULT_WIRE_API: AggregatorWireApi = "responses";

/** New targets support all native protocols unless the user narrows the array. */
export const AGGREGATOR_DEFAULT_WIRE_APIS: AggregatorWireApi[] = [...AGGREGATOR_WIRE_APIS];

/** The protocol each bundled agent uses when talking to the aggregator. */
export const AGGREGATOR_AGENT_WIRE_API: Record<AggregatorAgent, AggregatorWireApi> = {
  codex: "responses",
  claude: "messages",
  traecli: "responses",
  opencode: "chat_completions",
};

export interface AggregatorWireApiTarget {
  wireApi?: string;
  wireApis?: readonly string[];
}

/**
 * Resolve a target's supported wire API array. `wireApis` is canonical;
 * legacy `wireApi` is accepted as a one-element array and missing values fall
 * back to responses so old configs keep their previous behavior.
 */
export function normalizeAggregatorWireApis(target: AggregatorWireApiTarget): AggregatorWireApi[] {
  const valid = new Set<string>(AGGREGATOR_WIRE_APIS);
  const list = Array.isArray(target.wireApis)
    ? target.wireApis.filter((item): item is AggregatorWireApi => valid.has(item))
    : [];
  const unique = [...new Set(list)];
  if (unique.length > 0) return unique;
  if (target.wireApi && valid.has(target.wireApi)) return [target.wireApi as AggregatorWireApi];
  return [AGGREGATOR_DEFAULT_WIRE_API];
}

export function targetSupportsWireApi(
  target: AggregatorWireApiTarget,
  wireApi: AggregatorWireApi,
): boolean {
  return normalizeAggregatorWireApis(target).includes(wireApi);
}

export interface AggregatorModelListQuery {
  wireApi?: AggregatorWireApi;
  agent?: AggregatorAgent;
}

/** Build the aggregator model list path, optionally filtered by protocol and agent. */
export function aggregatorModelsPath(query: AggregatorModelListQuery = {}): string {
  const params = new URLSearchParams();
  if (query.wireApi) params.set("wire_api", query.wireApi);
  if (query.agent) params.set("agent", query.agent);
  const search = params.toString();
  return `/v1/models${search ? `?${search}` : ""}`;
}

/**
 * Unified upstream wire API suffix mapping by source type.
 *
 * Ferry keeps its `/v1` base and appends the standard OpenAI/Anthropic paths.
 * Custom third-party sources use the same standard paths under their own base.
 * Ark stores the shared `/api` prefix and resolves the protocol-specific
 * `/v3` or `/compatible/v1` path per wire API.
 */
export const AGGREGATOR_WIRE_API_PATHS: Record<
  AggregatorSourceType,
  Record<AggregatorWireApi, string>
> = {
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

export const ARK_SHARED_API_SUFFIX = "/v3";

function trimTrailingSlashes(pathname: string): string {
  return pathname.replace(/\/+$/u, "");
}

export function normalizeAggregatorBaseUrl(
  sourceType: AggregatorSourceType,
  baseUrl: string,
): string {
  const url = new URL(baseUrl);
  let pathname = trimTrailingSlashes(url.pathname);
  if (sourceType === "ark") {
    // Legacy saved Ark URLs may end with `/api/v3`; normalize to the shared `/api` prefix.
    if (pathname.endsWith(ARK_SHARED_API_SUFFIX)) {
      pathname = pathname.slice(0, -ARK_SHARED_API_SUFFIX.length);
    } else if (pathname.endsWith("/compatible/v1")) {
      pathname = pathname.slice(0, -"/compatible/v1".length);
    }
  }
  url.pathname = pathname || "/";
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/+$/u, "");
}

export function hasLegacyArkWireVersionPath(baseUrl: string): boolean {
  try {
    return trimTrailingSlashes(new URL(baseUrl).pathname).endsWith("/v3");
  } catch {
    return false;
  }
}

export function resolveAggregatorWirePath(
  sourceType: AggregatorSourceType,
  baseUrl: string,
  wireApi: AggregatorWireApi,
): string {
  const basePath = new URL(normalizeAggregatorBaseUrl(sourceType, baseUrl)).pathname.replace(
    /\/+$/u,
    "",
  );
  return `${basePath}${AGGREGATOR_WIRE_API_PATHS[sourceType][wireApi]}`;
}

export function resolveAggregatorTargetUrl(
  target: { sourceType?: AggregatorSourceType; baseUrl: string },
  wireApi: AggregatorWireApi,
  search = "",
): string {
  if (!target.sourceType) return "";
  const base = new URL(target.baseUrl);
  const out = new URL(base.origin);
  out.pathname = resolveAggregatorWirePath(target.sourceType, target.baseUrl, wireApi);
  out.search = search;
  return out.toString();
}
