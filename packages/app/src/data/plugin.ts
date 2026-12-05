export const PLUGINS_QUERY_ROOT = "plugin-catalog";

export function pluginsQueryKey(serverId: string | null) {
  return [PLUGINS_QUERY_ROOT, serverId] as const;
}
