import type { SecurityRequestHistoryKind } from "@getpaseo/protocol/messages";

export interface SecurityRequestTypePreferenceStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export function securityRequestTypePreferenceKey(input: {
  serverId: string;
  scope: "global" | "project";
  projectId?: string;
  kind?: SecurityRequestHistoryKind;
}): string {
  return [
    "paseo:security-request-type-ignored-children:v1",
    encodeURIComponent(input.serverId),
    input.scope,
    encodeURIComponent(input.projectId ?? ""),
    ...(input.kind === "external_proxy" ? ["external_proxy"] : []),
  ].join(":");
}

export async function loadIgnoredChildNodeIds(
  storage: SecurityRequestTypePreferenceStorage,
  key: string,
): Promise<Set<string>> {
  const raw = await storage.getItem(key);
  if (!raw) return new Set();
  try {
    const parsed = JSON.parse(raw) as { ignoredNodeIds?: unknown };
    if (!Array.isArray(parsed.ignoredNodeIds)) return new Set();
    return new Set(
      parsed.ignoredNodeIds.filter(
        (nodeId): nodeId is string => typeof nodeId === "string" && nodeId.length > 0,
      ),
    );
  } catch {
    return new Set();
  }
}

export async function saveIgnoredChildNodeIds(
  storage: SecurityRequestTypePreferenceStorage,
  key: string,
  ignoredNodeIds: ReadonlySet<string>,
): Promise<void> {
  await storage.setItem(key, JSON.stringify({ ignoredNodeIds: [...ignoredNodeIds].sort() }));
}
