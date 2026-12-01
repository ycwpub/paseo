import { useMemo } from "react";
import { useWorkspaceAttachmentsStore } from "@/attachments/workspace-attachments-store";
import { ownWorkspaceAttachment } from "@/composer/attachments/scoped-workspace-cleanup";
import { previewFeedbackScope } from "./html-selection-bridge";

export function usePreviewComposerAttachments(
  scopes: readonly string[],
  serverId: string,
  agentId: string,
) {
  const keys = useMemo(
    () => [...scopes, previewFeedbackScope(serverId, agentId)],
    [scopes, serverId, agentId],
  );
  const attachmentsByScope = useWorkspaceAttachmentsStore((state) => state.attachmentsByScope);
  return useMemo(
    () =>
      [...new Set(keys.map((key) => key.trim()).filter(Boolean))].flatMap((scope) =>
        (attachmentsByScope[scope] ?? []).map((attachment) =>
          ownWorkspaceAttachment(attachment, scope),
        ),
      ),
    [keys, attachmentsByScope],
  );
}
