import { useCallback, useMemo, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useFetchQuery } from "@/data/query";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useHostFeature } from "@/runtime/host-features";
import {
  autoArchiveDraftError,
  autoArchiveFieldsSupported,
  projectAutoArchiveToDraft,
  type AutoArchiveDraft,
} from "./project-auto-archive";

export async function invalidateProjectAutoArchiveQueries(
  queryClient: QueryClient,
  serverId: string,
) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["project-config", serverId] }),
    queryClient.invalidateQueries({ queryKey: ["projects"] }),
    queryClient.invalidateQueries({ queryKey: ["lark-substitute-modes", serverId] }),
    queryClient.invalidateQueries({ queryKey: ["lark-group-message-processors", serverId] }),
  ]);
}

export function useProjectAutoArchive({
  serverId,
  cwd,
  projectId,
  creatingProject,
  initialEnabled,
  initialAction,
  initialDeleteAgent = false,
}: {
  serverId: string;
  cwd: string;
  projectId: string | null;
  creatingProject: boolean;
  initialEnabled: boolean;
  initialAction?: "archive" | "delete";
  initialDeleteAgent?: boolean;
}) {
  const client = useHostRuntimeClient(serverId);
  const supported = useHostFeature(serverId, "projectAutoArchive");
  const deleteSupported = useHostFeature(serverId, "projectAutoDelete");
  const queryClient = useQueryClient();
  const scope = JSON.stringify([serverId, supported, creatingProject, cwd.trim(), projectId]);
  const [draft, setDraft] = useState<{ scope: string; value: AutoArchiveDraft } | null>(null);
  const query = useFetchQuery({
    dataShape: "value",
    staleTimeMs: 0,
    queryKey: ["project-config", serverId, projectId ?? cwd.trim()],
    enabled: supported && !creatingProject && Boolean(cwd.trim() || projectId),
    retry: false,
    queryFn: async () => {
      if (!client) throw new Error("主机未连接");
      const result = await client.readProjectConfig(cwd.trim(), undefined, projectId ?? undefined);
      if (!result.ok) throw new Error(`无法读取 Project 配置（${result.error.code}）`);
      return result;
    },
  });
  // A draft belongs to one binding. Query results never replace explicit edits,
  // and a late response for an old binding stays in that binding's cache.
  const dirty = draft?.scope === scope;
  const initialValue = useMemo<AutoArchiveDraft>(
    () => ({
      enabled: initialEnabled || initialDeleteAgent,
      days: "1",
      ...(initialAction ? { action: initialAction } : {}),
      ...(initialDeleteAgent ? { action: "delete" } : {}),
    }),
    [initialEnabled, initialDeleteAgent, initialAction],
  );
  const value = useMemo(() => {
    if (draft?.scope === scope) return draft.value;
    if (!supported) return initialValue;
    if (!creatingProject && query.data) {
      return projectAutoArchiveToDraft(query.data.config ?? {});
    }
    return { ...initialValue, enabled: creatingProject && initialValue.enabled };
  }, [supported, initialValue, draft, scope, creatingProject, query.data]);
  const loading = supported && !creatingProject && query.isFetching;
  const loadError = useMemo(() => {
    if (!supported || creatingProject) return null;
    if (!cwd.trim() && !projectId) return "请选择已有 Project";
    return query.error?.message ?? null;
  }, [supported, creatingProject, cwd, projectId, query.error]);
  const validationError = autoArchiveDraftError(value, deleteSupported);
  const onChange = useCallback(
    (next: AutoArchiveDraft) => setDraft({ scope, value: next }),
    [scope],
  );
  const { refetch } = query;
  const retry = useCallback(() => void refetch(), [refetch]);
  const readCreatedProject = useCallback(
    async (created: { cwd: string; projectId: string }): Promise<AutoArchiveDraft> => {
      if (!supported) return value;
      if (!client) throw new Error("主机未连接");
      const result = await client.readProjectConfig(created.cwd, undefined, created.projectId);
      if (!result.ok) throw new Error(`无法读取 Project 配置（${result.error.code}）`);
      const next =
        !dirty && result.config?.project?.autoArchive
          ? projectAutoArchiveToDraft(result.config)
          : value;
      const error = autoArchiveDraftError(next, deleteSupported);
      if (error) throw new Error(error);
      return next;
    },
    [client, deleteSupported, dirty, supported, value],
  );
  const invalidate = useCallback(async () => {
    await invalidateProjectAutoArchiveQueries(queryClient, serverId);
  }, [queryClient, serverId]);
  return {
    value,
    supported,
    fieldsSupported: autoArchiveFieldsSupported(value, supported),
    deleteSupported,
    dirty,
    onChange,
    loading,
    loadError,
    blocked: loading || Boolean(loadError || validationError),
    retry,
    readCreatedProject,
    invalidate,
  };
}
