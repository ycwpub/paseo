import { useCallback, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useHostFeature } from "@/runtime/host-features";
import {
  autoArchiveDraftError,
  autoArchiveFieldsSupported,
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
  initialEnabled,
  initialDays = 1,
  initialAction,
  initialDeleteAgent = false,
}: {
  serverId: string;
  initialEnabled: boolean;
  initialDays?: number;
  initialAction?: "archive" | "delete";
  initialDeleteAgent?: boolean;
}) {
  const supported = useHostFeature(serverId, "projectAutoArchive");
  const deleteSupported = useHostFeature(serverId, "projectAutoDelete");
  const queryClient = useQueryClient();
  // The editor owns this task draft; changing its Project only changes inheritance.
  const [draft, setDraft] = useState<{ value: AutoArchiveDraft; dirty: boolean }>(() => ({
    value: {
      enabled: initialEnabled || initialDeleteAgent,
      days: String(initialDays),
      ...(initialAction ? { action: initialAction } : {}),
      ...(initialDeleteAgent ? { action: "delete" } : {}),
    },
    dirty: false,
  }));
  const { value, dirty } = draft;
  const validationError = autoArchiveDraftError(value, deleteSupported);
  const onChange = useCallback((next: AutoArchiveDraft) => {
    setDraft({ value: next, dirty: true });
  }, []);
  const invalidate = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["lark-substitute-modes", serverId] }),
      queryClient.invalidateQueries({ queryKey: ["lark-group-message-processors", serverId] }),
    ]);
  }, [queryClient, serverId]);
  return {
    value,
    supported,
    fieldsSupported: autoArchiveFieldsSupported(value, supported),
    deleteSupported,
    dirty,
    onChange,
    blocked: Boolean(validationError),
    invalidate,
  };
}
