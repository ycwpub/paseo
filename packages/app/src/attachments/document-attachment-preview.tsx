import React, { useCallback, useState } from "react";
import { Modal, Text, View, type GestureResponderEvent } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { AgentAttachment } from "@getpaseo/protocol/messages";
import type { ComposerAttachment } from "./types";
import { Button } from "@/components/ui/button";
import { usePaneContext } from "@/panels/pane-context";
import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import { DocumentPreview } from "@/file-pane/document-preview";
import { isDocumentPreviewPath } from "@/file-pane/document-preview-model";

export function documentAttachmentPath(
  attachment: AgentAttachment | ComposerAttachment,
): string | null {
  if ("type" in attachment && attachment.type === "uploaded_file") return attachment.path;
  if ("kind" in attachment && attachment.kind === "file") return attachment.attachment.path;
  if ("kind" in attachment && attachment.kind === "workspace_file") return attachment.path;
  return null;
}

export function DocumentAttachmentPreview({
  attachment,
}: {
  attachment: AgentAttachment | ComposerAttachment;
}) {
  const path = documentAttachmentPath(attachment);
  return path && isDocumentPreviewPath(path) ? (
    <ScopedDocumentAttachmentPreview path={path} />
  ) : null;
}

function ScopedDocumentAttachmentPreview({ path }: { path: string }) {
  const { serverId, workspaceId } = usePaneContext();
  const directory = useWorkspaceDirectory(serverId, workspaceId);
  const [open, setOpen] = useState(false);
  const onOpen = useCallback((event: GestureResponderEvent) => {
    event.stopPropagation();
    setOpen(true);
  }, []);
  const onClose = useCallback(() => setOpen(false), []);
  return (
    <>
      <Button size="sm" variant="outline" onPress={onOpen}>
        预览文档
      </Button>
      <Modal visible={open} animationType="fade" onRequestClose={onClose}>
        <View style={styles.modal}>
          <View style={styles.header}>
            <Text>{path.split(/[/\\]/).pop()}</Text>
            <Button size="sm" variant="outline" onPress={onClose}>
              关闭预览
            </Button>
          </View>
          <View style={styles.preview}>
            {open && directory && (
              <DocumentPreview serverId={serverId} workspaceRoot={directory} path={path} active />
            )}
            {!directory && <Text>Workspace 不可用，无法授权预览文件</Text>}
          </View>
        </View>
      </Modal>
    </>
  );
}
const styles = StyleSheet.create({
  modal: { flex: 1 },
  header: { padding: 8, flexDirection: "row", justifyContent: "space-between" },
  preview: { flex: 1, position: "relative" },
});
