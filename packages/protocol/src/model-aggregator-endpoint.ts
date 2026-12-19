import type { AggregatorSourceType } from "./model-aggregator.js";

export type AggregatorWireApi = "responses" | "chat_completions" | "messages";

export const AGGREGATOR_DEFAULT_WIRE_API: AggregatorWireApi = "responses";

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
