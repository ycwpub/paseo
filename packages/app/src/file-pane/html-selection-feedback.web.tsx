import React, { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useWorkspaceAttachmentsStore } from "@/attachments/workspace-attachments-store";
import { ownWorkspaceAttachment } from "@/composer/attachments/scoped-workspace-cleanup";
import { withPreviewCsp } from "@/file-panels/html-preview-csp";
import {
  createPreviewFeedbackAttachment,
  htmlSelectionBridge,
  previewFeedbackScope,
  readPreviewSelection,
  type PreviewElementSelection,
} from "./html-selection-bridge";

export interface HtmlFeedbackContext {
  serverId: string;
  workspaceId: string;
  sessionKey: string | null;
  path: string;
  revision: number;
  active: boolean;
}
const toolbarStyle = {
  position: "absolute",
  top: 36,
  right: 8,
  zIndex: 2,
  maxWidth: 340,
  padding: 8,
  background: "#fff",
  color: "#18181b",
  border: "1px solid #d4d4d8",
  borderRadius: 6,
} as const;

export function HtmlSelectionFeedback({
  html,
  context,
  conversationPicker,
}: {
  html: string;
  context: HtmlFeedbackContext;
  conversationPicker?: React.ReactNode;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const current = useRef(context);
  current.current = context;
  const bridge = useRef<{
    frame: HTMLIFrameElement;
    documentToken: string;
    nonce: string | null;
  } | null>(null);
  const [ready, setReady] = useState(false);
  const [frame, setFrame] = useState<HTMLIFrameElement | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selection, setSelection] = useState<PreviewElementSelection | null>(
    null
  );
  const [comment, setComment] = useState("");
  const [added, setAdded] = useState(false);
  const { serverId, workspaceId, sessionKey, path, revision, active } = context;

  useLayoutEffect(() => {
    const parent = anchor.current?.parentElement;
    if (!parent) return;
    const scan = () =>
      setFrame(
        parent.querySelector<HTMLIFrameElement>(
          'iframe[data-testid="file-html-preview"]'
        )
      );
    scan();
    const observer = new MutationObserver(scan);
    observer.observe(parent, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    setReady(false);
    setSelecting(false);
    setSelection(null);
    setComment("");
    setAdded(false);
    if (!frame || !active || !sessionKey) return;
    const owner = {
      frame,
      documentToken: crypto.randomUUID(),
      nonce: null as string | null,
    };
    bridge.current = owner;
    const onMessage = (event: MessageEvent) => {
      if (
        bridge.current !== owner ||
        !current.current.active ||
        current.current.sessionKey !== sessionKey
      )
        return;
      if (event.source !== frame.contentWindow || event.origin !== "null")
        return;
      if (
        event.data?.type === "paseo.preview.ready" &&
        event.data.documentToken === owner.documentToken
      ) {
        setReady(true);
        return;
      }
      if (
        event.data?.type === "paseo.preview.closed" &&
        event.data.documentToken === owner.documentToken
      ) {
        bridge.current = null;
        setSelection(null);
        setSelecting(false);
        setReady(false);
        return;
      }
      if (
        owner.nonce &&
        event.data?.type === "paseo.preview.cancelled" &&
        event.data.documentToken === owner.documentToken &&
        event.data.nonce === owner.nonce
      ) {
        owner.nonce = null;
        setSelecting(false);
        setSelection(null);
        return;
      }
      const value = readPreviewSelection({
        event,
        source: frame.contentWindow,
        nonce: owner.nonce,
      });
      if (!value) return;
      owner.nonce = null;
      setSelecting(false);
      setSelection(value);
      setComment("");
    };
    window.addEventListener("message", onMessage);
    frame.srcdoc = withPreviewCsp(
      htmlSelectionBridge(owner.documentToken) + html
    );
    return () => {
      bridge.current = null;
      window.removeEventListener("message", onMessage);
    };
  }, [frame, html, serverId, workspaceId, sessionKey, path, revision, active]);

  const cancel = useCallback(() => {
    const owner = bridge.current;
    if (owner) {
      owner.nonce = null;
      owner.frame.contentWindow?.postMessage(
        { type: "paseo.preview.cancel", documentToken: owner.documentToken },
        "*"
      );
    }
    setSelection(null);
    setSelecting(false);
  }, []);

  const start = useCallback(() => {
    const owner = bridge.current;
    if (!owner || !ready || !active || !sessionKey) return;
    owner.nonce = crypto.randomUUID();
    setSelection(null);
    setAdded(false);
    setSelecting(true);
    owner.frame.contentWindow?.postMessage(
      {
        type: "paseo.preview.select",
        documentToken: owner.documentToken,
        nonce: owner.nonce,
      },
      "*"
    );
  }, [ready, active, sessionKey]);

  const attach = useCallback(() => {
    if (!selection || !bridge.current || !sessionKey || !active) return;
    const scopeKey = previewFeedbackScope(serverId, sessionKey);
    useWorkspaceAttachmentsStore.getState().addWorkspaceAttachment({
      scopeKey,
      attachment: ownWorkspaceAttachment(
        {
          kind: "browser_element",
          attachment: createPreviewFeedbackAttachment({
            path,
            selection,
            comment,
          }),
        },
        scopeKey
      ),
    });
    cancel();
    setAdded(true);
  }, [selection, sessionKey, active, serverId, path, comment, cancel]);
  const onComment = useCallback(
    (event: React.ChangeEvent<HTMLTextAreaElement>) =>
      setComment(event.target.value),
    []
  );

  return (
    <div
      ref={anchor}
      data-testid="html-selection-feedback"
      hidden={!frame}
      style={toolbarStyle}
    >
      {conversationPicker}
      <button
        type="button"
        disabled={!ready || !active || !sessionKey}
        onClick={start}
      >
        选择元素反馈
      </button>
      {selecting && (
        <>
          <span role="status">点击预览中的元素</span>
          <button type="button" onClick={cancel}>
            取消
          </button>
        </>
      )}
      {!sessionKey && (
        <span role="status">请选择当前 Workspace 的反馈对话</span>
      )}
      {added && <span role="status">已添加到当前对话</span>}
      {selection && (
        <div>
          <div>
            {selection.tag}: {selection.selector}
          </div>
          <textarea
            aria-label="元素反馈"
            maxLength={4000}
            value={comment}
            onChange={onComment}
          />
          <button type="button" onClick={attach}>
            添加到当前对话
          </button>
          <button type="button" onClick={cancel}>
            取消
          </button>
        </div>
      )}
    </div>
  );
}
