import { ARK_AGENTS, type ArkAgent } from "@getpaseo/protocol/ark-models";
import { buildProviderSettingsRoute, normalizeProjectSettingsRouteId } from "@/utils/host-routes";
import { buildSettingsHostSectionRoute } from "@/utils/host-feature-routes";

export type ArkPage =
  | { kind: "provider"; create?: boolean }
  | { kind: "model"; modelId?: string }
  | { kind: "agent"; modelId: string; agent?: ArkAgent }
  | { kind: "invalid" };

type Params = Record<"apiPage" | "modelId" | "agent" | "create", string | string[] | undefined>;

export function parseArkPageParams(params: Params): ArkPage | undefined {
  if (params.apiPage === undefined) return undefined;
  const kind = normalizeProjectSettingsRouteId(params.apiPage);
  const modelId = normalizeProjectSettingsRouteId(params.modelId) || undefined;
  const agent = normalizeProjectSettingsRouteId(params.agent) || undefined;
  if (kind === "provider") return { kind, ...(params.create === "1" ? { create: true } : {}) };
  if (kind === "model" && !agent) return { kind, modelId };
  if (kind === "agent" && modelId && (!agent || ARK_AGENTS.includes(agent as ArkAgent)))
    return { kind, modelId, agent: agent as ArkAgent | undefined };
  return { kind: "invalid" };
}

export function buildArkPageRoute(
  serverId: string,
  connectionId: string | undefined,
  page: ArkPage = { kind: "provider" },
) {
  const route = buildProviderSettingsRoute(serverId, connectionId ?? "new-api-provider");
  const params = new URLSearchParams({ apiPage: page.kind });
  if (page.kind === "provider" && page.create) params.set("create", "1");
  if ((page.kind === "model" || page.kind === "agent") && page.modelId)
    params.set("modelId", page.modelId);
  if (page.kind === "agent" && page.agent) params.set("agent", page.agent);
  return `${route}?${params}` as `${typeof route}?${string}`;
}

export function arkPageParent(serverId: string, connectionId: string, page: ArkPage) {
  if (page.kind === "agent")
    return buildArkPageRoute(serverId, connectionId, { kind: "model", modelId: page.modelId });
  if (page.kind === "model" || page.kind === "invalid")
    return buildArkPageRoute(serverId, connectionId);
  return buildSettingsHostSectionRoute(serverId, "providers");
}
