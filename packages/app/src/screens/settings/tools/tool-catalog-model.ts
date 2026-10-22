import type { CliToolDescriptor } from "@getpaseo/protocol/tools/cli-tool-catalog";

export type ToolSourceFilter = "all" | CliToolDescriptor["source"];
export type ToolCatalogStatus = "offline" | "unsupported" | "loading" | "error" | "ready";

export function toolCatalogQueryKey(serverId: string) {
  return ["cli-tool-catalog", serverId] as const;
}

export function filterCliTools(
  tools: readonly CliToolDescriptor[],
  search: string,
  source: ToolSourceFilter,
): CliToolDescriptor[] {
  const query = search.trim().toLowerCase();
  return tools.filter(
    (tool) =>
      (source === "all" || tool.source === source) &&
      [tool.name, tool.description, tool.command].some((value) =>
        value.toLowerCase().includes(query),
      ),
  );
}

export function getToolCatalogStatus({
  connected,
  supported,
  isLoading,
  error,
  hasData = false,
}: {
  connected: boolean;
  supported: boolean;
  isLoading: boolean;
  error: string | null;
  hasData?: boolean;
}): ToolCatalogStatus {
  if (!connected) return "offline";
  if (!supported) return "unsupported";
  if (isLoading) return "loading";
  if (error && !hasData) return "error";
  return "ready";
}
