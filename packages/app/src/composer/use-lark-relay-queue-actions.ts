import { useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type {
  ComposerAttachment,
  UserComposerAttachment,
} from "@/attachments/types";
import { larkChannelQueryKey } from "@/data/lark-channel";
import { useLarkChannelStatus } from "@/data/use-lark-channel-status";
import {
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
} from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { useLarkRelayQueueEditor } from "./use-lark-relay-queue-editor";
import type { QueuedMessageRowView } from "./queued-message-list";

interface Draft {
  text: string;
  attachments: UserComposerAttachment[];
}
interface Input extends Draft {
  getText?: () => string;
  serverId: string;
  agentId: string;
  currentDraftAttachments: ComposerAttachment[];
  otherEditActive: boolean;
  disabled: boolean;
  setText: (text: string) => void;
  setAttachments: (attachments: UserComposerAttachment[]) => void;
  suppressWorkspaceAttachments: (
    attachments: readonly ComposerAttachment[]
  ) => void;
  resetWorkspaceAttachmentSuppression: () => void;
  focusInput: () => void;
}

export function larkRelayQueueRowId(botId: string, messageId: string) {
  return `lark-relay-queued-message-${encodeURIComponent(
    botId
  )}:${encodeURIComponent(messageId)}`;
}

export function useLarkRelayQueueActions(input: Input) {
  const { serverId, agentId } = input;
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const supportsLark = useSessionStore(
    (state) =>
      state.sessions[serverId]?.serverInfo?.features?.larkChannel === true
  );
  const supported = useSessionStore(
    (state) =>
      state.sessions[serverId]?.serverInfo?.features
        ?.lark_relay_queue_actions === true
  );
  const query = useLarkChannelStatus(serverId, supportsLark);
  const { editor, state } = useLarkRelayQueueEditor(serverId, agentId, {
    mutate: async (request) => {
      if (!supported) throw new Error(t("composer.queue.larkUpgrade"));
      if (!client || !isConnected)
        throw new Error(t("composer.queue.larkDisconnected"));
      return client.mutateLarkRelayQueue(request);
    },
    readDraft: () => ({
      text: input.getText?.() ?? input.text,
      attachments: [...input.attachments],
    }),
    showEdit: (text) => {
      input.suppressWorkspaceAttachments(input.currentDraftAttachments);
      input.setAttachments([]);
      input.setText(text);
      input.focusInput();
    },
    restoreDraft: (draft: Draft) => {
      input.setText(draft.text);
      input.setAttachments(draft.attachments);
      input.resetWorkspaceAttachmentSuppression();
      input.focusInput();
    },
    publishStatus: (status) => {
      queryClient.setQueryData(larkChannelQueryKey(serverId), status);
    },
    scheduleRenewal: (expiry, renew) => {
      const remaining = Date.parse(expiry) - Date.now();
      const timer = setTimeout(
        renew,
        Number.isFinite(remaining) ? Math.max(1000, remaining / 2) : 1000
      );
      return () => clearTimeout(timer);
    },
    failureMessage: () => t("composer.queue.larkActionFailed"),
  });
  // COMPAT(larkRelayQueue): added in v0.7.0, remove once daemon floor includes queue snapshots.
  const messages = useMemo(
    () =>
      supportsLark
        ? (query.data?.queuedMessages ?? []).filter(
            (message) => message.agentId === agentId
          )
        : [],
    [agentId, query.data?.queuedMessages, supportsLark]
  );
  const rows = useMemo(
    () =>
      messages.map((message) => ({
        ...message,
        id: larkRelayQueueRowId(message.botId, message.messageId),
        testID: larkRelayQueueRowId(message.botId, message.messageId),
        sourceLabel: t("composer.queue.larkPending"),
      })),
    [messages, t]
  );
  const disabled =
    !isConnected ||
    input.disabled ||
    input.otherEditActive ||
    state.pending ||
    state.editing !== null ||
    messages.some((message) => message.editing);
  const find = useCallback(
    (id: string) => rows.find((row) => row.id === id),
    [rows]
  );
  const onEdit = useCallback(
    (id: string) => {
      if (disabled) return;
      const message = find(id);
      if (message) void editor.begin(message);
    },
    [disabled, editor, find]
  );
  const onRemove = useCallback(
    (id: string) => {
      if (disabled) return;
      const message = find(id);
      if (message)
        void editor.perform({
          type: "remove",
          botId: message.botId,
          messageId: message.messageId,
        });
    },
    [disabled, editor, find]
  );
  const onSteer = useCallback(
    async (id: string) => {
      if (disabled) return;
      const message = find(id);
      if (message)
        await editor.perform({
          type: "steer",
          botId: message.botId,
          messageId: message.messageId,
        });
    },
    [disabled, editor, find]
  );
  const onReorder = useCallback(
    (ordered: readonly QueuedMessageRowView[]) => {
      if (disabled) return;
      const requestedIds = new Set(ordered.map((row) => row.id));
      if (requestedIds.size !== ordered.length) return;
      const next = ordered.flatMap((row) => {
        const message = find(row.id);
        return message ? [message] : [];
      });
      next.push(...rows.filter((row) => !requestedIds.has(row.id)));
      void editor.perform({
        type: "reorder",
        order: next.map(({ botId, messageId }) => ({ botId, messageId })),
      });
    },
    [disabled, editor, find, rows]
  );
  const onMove = useCallback(
    (id: string, direction: "up" | "down") => {
      const index = rows.findIndex((row) => row.id === id);
      const target = direction === "up" ? index - 1 : index + 1;
      if (index < 0 || target < 0 || target >= rows.length) return;
      const next = [...rows];
      [next[index], next[target]] = [next[target]!, next[index]!];
      onReorder(next);
    },
    [onReorder, rows]
  );
  const cancel = useCallback(() => {
    void editor.cancel();
  }, [editor]);
  const submit = useCallback(
    (text: string) => {
      if (!editor.blocksSubmit()) return false;
      void editor.submit(text);
      return true;
    },
    [editor]
  );
  return {
    messages: rows,
    supported,
    disabled,
    onEdit,
    onRemove,
    onSteer,
    onReorder,
    onMove,
    isEditing: state.editing !== null,
    busy: state.pending,
    blocksSubmit: state.editing !== null || state.pending,
    error: state.error,
    cancel,
    submit,
  };
}
