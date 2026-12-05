import React, { useEffect, useMemo, useState } from "react";
import { usePaneContext } from "@/panels/pane-context";
import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import {
  useWorkspaceLayoutStore,
  collectAllTabs,
} from "@/stores/workspace-layout-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { useAppActivelyVisible } from "@/hooks/use-app-visible";
import type { PluginFile } from "@getpaseo/plugin/client";
import { DocumentPreview } from "./document-preview";
import { PreviewConversationFeedback } from "./preview-conversation-feedback";
import { isDocumentPreviewPath } from "./document-preview-model";
import { previewSessionTarget } from "./preview-session-target";

export function FilePreviewExtensions({
  file,
  version,
  htmlPanel = false,
}: {
  file: PluginFile;
  version: string;
  htmlPanel?: boolean;
}) {
  const pane = usePaneContext();
  const directory = useWorkspaceDirectory(pane.serverId, pane.workspaceId);
  const workspaceKey = buildWorkspaceTabPersistenceKey(pane);
  const layout = useWorkspaceLayoutStore((state) =>
    workspaceKey ? state.layoutByWorkspace[workspaceKey] : undefined
  );
  const panelActive = useRetainedPanelActive();
  const appVisible = useAppActivelyVisible();
  const active = panelActive && appVisible;
  const [html, setHtml] = useState<string | null>(null);
  useEffect(() => {
    setHtml(null);
    if (!active || !htmlPanel) return;
    let current = true;
    let generation = 0;
    const read = () => {
      const request = ++generation;
      void file.readText().then(
        (text) => {
          if (current && generation === request) setHtml(text);
        },
        () => {
          if (current && generation === request) setHtml(null);
        }
      );
    };
    read();
    const unwatch = file.watch(read);
    return () => {
      current = false;
      unwatch();
    };
  }, [active, file, htmlPanel, version]);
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
      revision: pane.panelRevision ?? 0,
      active,
    }),
    [
      pane.serverId,
      pane.workspaceId,
      pane.panelRevision,
      sessionKey,
      path,
      active,
    ]
  );
  if (pane.target.kind !== "file" || !directory) return null;
  if (isDocumentPreviewPath(path)) {
    return (
      <DocumentPreview
        serverId={pane.serverId}
        workspaceRoot={directory}
        path={path}
        revision={version}
        active={active}
      />
    );
  }
  if (!htmlPanel || html === null) return null;
  return (
    <PreviewConversationFeedback
      key={JSON.stringify([
        pane.serverId,
        pane.workspaceId,
        pane.tabId,
        path,
        context.revision,
      ])}
      html={html}
      context={context}
      tabs={tabs}
    />
  );
}
