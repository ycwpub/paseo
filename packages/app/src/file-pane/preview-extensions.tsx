import React, { useMemo } from "react";
import { usePaneContext } from "@/panels/pane-context";
import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import { useWorkspaceLayoutStore, collectAllTabs } from "@/stores/workspace-layout-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { useAppActivelyVisible } from "@/hooks/use-app-visible";
import type { ExplorerFile } from "@/stores/session-store";
import { DocumentPreview } from "./document-preview";
import { PreviewConversationFeedback } from "./preview-conversation-feedback";
import { isDocumentPreviewPath } from "./document-preview-model";
import { filePreviewRenderKind } from "@/components/file-pane-render-mode";
import { previewSessionTarget } from "./preview-session-target";

export function FilePreviewExtensions({ preview }: { preview: ExplorerFile | null }) {
  const pane = usePaneContext();
  const directory = useWorkspaceDirectory(pane.serverId, pane.workspaceId);
  const workspaceKey = buildWorkspaceTabPersistenceKey(pane);
  const layout = useWorkspaceLayoutStore((state) =>
    workspaceKey ? state.layoutByWorkspace[workspaceKey] : undefined,
  );
  const panelActive = useRetainedPanelActive();
  const appVisible = useAppActivelyVisible();
  const active = panelActive && appVisible;
  const path = pane.target.kind === "file" ? pane.target.path : "";
  // Bind to the file tab's originating chat, not another workspace's active chat.
  const tabs = layout ? collectAllTabs(layout.root) : [];
  const parentId = layout?.parentTabIdByTabId?.[pane.tabId];
  const sessionKey = previewSessionTarget(tabs, parentId, null);
  const context = useMemo(
    () => ({
      serverId: pane.serverId,
      workspaceId: pane.workspaceId,
      sessionKey,
      path,
      revision: pane.fileNavigationRevision ?? 0,
      active,
    }),
    [pane.serverId, pane.workspaceId, pane.fileNavigationRevision, sessionKey, path, active],
  );
  if (pane.target.kind !== "file" || !directory || !preview) return null;
  if (isDocumentPreviewPath(path)) {
    return (
      <DocumentPreview
        serverId={pane.serverId}
        workspaceRoot={directory}
        path={path}
        revision={preview.revision ?? preview.modifiedAt}
        active={active}
      />
    );
  }
  if (preview.kind !== "text" || filePreviewRenderKind(path) !== "html") return null;
  return (
    <PreviewConversationFeedback
      key={JSON.stringify([pane.serverId, pane.workspaceId, pane.tabId, path, context.revision])}
      html={preview.content ?? ""}
      context={context}
      tabs={tabs}
    />
  );
}
