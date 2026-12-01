import type { ComposerAttachment, WorkspaceComposerAttachment } from "@/attachments/types";
import { useWorkspaceAttachmentsStore } from "@/attachments/workspace-attachments-store";
import { isPullRequestContextAttachment } from "@/attachments/workspace-attachment-utils";
import { getAttachmentKey as getLegacyAttachmentKey } from "./workspace-cleanup";

type OwnedAttachment = WorkspaceComposerAttachment & { ownerScope?: string };
type AttachmentKey = (attachment: WorkspaceComposerAttachment) => string;

export function workspaceAttachmentOwner(attachment: WorkspaceComposerAttachment): string | null {
  const scope = (attachment as OwnedAttachment).ownerScope;
  return typeof scope === "string" && scope.trim() ? scope.trim() : null;
}

export function ownWorkspaceAttachment(
  attachment: WorkspaceComposerAttachment,
  ownerScope: string,
): OwnedAttachment {
  return { ...attachment, ownerScope };
}

function unownedAttachment(attachment: WorkspaceComposerAttachment): WorkspaceComposerAttachment {
  const { ownerScope: _owner, ...value } = attachment as OwnedAttachment;
  return value;
}

export function scopedAttachmentKey(
  attachment: WorkspaceComposerAttachment,
  getKey: AttachmentKey,
): string {
  return JSON.stringify({
    ownerScope: workspaceAttachmentOwner(attachment),
    attachmentKey: getKey(unownedAttachment(attachment)),
  });
}

export function getAttachmentKey(attachment: WorkspaceComposerAttachment): string {
  return workspaceAttachmentOwner(attachment)
    ? scopedAttachmentKey(attachment, getLegacyAttachmentKey)
    : getLegacyAttachmentKey(attachment);
}

function removeScopedWorkspaceAttachmentsMatching(
  selectedKey: string,
  getKey: AttachmentKey,
): boolean {
  let key: unknown;
  try {
    key = JSON.parse(selectedKey);
  } catch {
    return false;
  }
  if (!key || typeof key !== "object" || !("ownerScope" in key) || !("attachmentKey" in key))
    return false;
  const { ownerScope, attachmentKey } = key;
  if (typeof ownerScope !== "string" || !ownerScope || typeof attachmentKey !== "string")
    return false;
  const { attachmentsByScope, setWorkspaceAttachments } = useWorkspaceAttachmentsStore.getState();
  const attachments = attachmentsByScope[ownerScope];
  // An expired owner never falls back to the global legacy scan.
  if (!attachments) return true;
  const next = attachments.filter((attachment) => {
    const explicitOwner = workspaceAttachmentOwner(attachment);
    return (
      (explicitOwner !== null && explicitOwner !== ownerScope) ||
      getKey(unownedAttachment(attachment)) !== attachmentKey
    );
  });
  if (next.length !== attachments.length)
    setWorkspaceAttachments({ scopeKey: ownerScope, attachments: next });
  return true;
}

export function removeWorkspaceAttachmentsMatching(selectedKey: string): void {
  if (removeScopedWorkspaceAttachmentsMatching(selectedKey, getLegacyAttachmentKey)) return;
  const { attachmentsByScope, setWorkspaceAttachments } = useWorkspaceAttachmentsStore.getState();
  // Only genuinely unowned legacy entries participate in global content-key cleanup.
  for (const [scopeKey, attachments] of Object.entries(attachmentsByScope)) {
    // Pre-owner previews are still conversation-owned, not global legacy annotations.
    if (scopeKey.startsWith("preview-feedback:")) continue;
    const next = attachments.filter(
      (attachment) =>
        workspaceAttachmentOwner(attachment) !== null ||
        getLegacyAttachmentKey(attachment) !== selectedKey,
    );
    if (next.length !== attachments.length)
      setWorkspaceAttachments({ scopeKey, attachments: next });
  }
}

export function removeSentContextAttachments(attachments: readonly ComposerAttachment[]): void {
  for (const attachment of attachments) {
    if (
      attachment.kind === "browser_element" ||
      attachment.kind === "chat_history" ||
      isPullRequestContextAttachment(attachment)
    )
      removeWorkspaceAttachmentsMatching(getAttachmentKey(attachment));
  }
}
