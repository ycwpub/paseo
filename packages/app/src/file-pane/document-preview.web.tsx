import React, { useCallback, useEffect, useState } from "react";
import { documentPreviewEndpoint, fetchDocumentPreview } from "./document-preview-model";
import { useHosts } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { resolveFilePreviewReadTarget } from "@/file-explorer/preview-target";

export interface DocumentPreviewProps {
  serverId: string;
  workspaceRoot: string;
  path: string;
  revision?: string | number;
  active: boolean;
}
type State =
  | { target: string; status: "loading" }
  | { target: string; status: "error"; error: string }
  | { target: string; status: "ready"; url: string };
const containerStyle = {
  position: "absolute",
  inset: 0,
  display: "flex",
  flexDirection: "column",
  background: "#fff",
  color: "#18181b",
  zIndex: 1,
} as const;
const titleStyle = { padding: 8 };
const errorStyle = { padding: 16 };
const viewerStyle = { flex: 1, border: 0, minHeight: 0 };

export function DocumentPreview(props: DocumentPreviewProps) {
  const hosts = useHosts();
  const client = useSessionStore((state) => state.sessions[props.serverId]?.client ?? null);
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<State | null>(null);
  const onRetry = useCallback(() => setRetry((value) => value + 1), []);
  const target = JSON.stringify([
    props.serverId,
    props.workspaceRoot,
    props.path,
    props.revision,
    props.active,
    retry,
  ]);

  useEffect(() => {
    const abort = new AbortController();
    let url: string | null = null;
    setState({ target, status: "loading" });
    if (!props.active) return () => abort.abort();
    void (async () => {
      try {
        const endpoint = documentPreviewEndpoint(
          hosts.find((host) => host.serverId === props.serverId),
        );
        if (!endpoint)
          throw new Error("此 Host 没有可用的直连 HTTP 预览通道；不会将文件上传到外部服务");
        if (!client) throw new Error("Host 已断开连接");
        const readTarget = resolveFilePreviewReadTarget({
          path: props.path,
          workspaceRoot: props.workspaceRoot,
        });
        if (!readTarget) throw new Error("无法解析预览文件路径");
        const token = await client.requestDownloadToken(readTarget.cwd, readTarget.path);
        abort.signal.throwIfAborted();
        if (token.error || !token.token) throw new Error(token.error ?? "无法授权预览文件");
        const blob = await fetchDocumentPreview({
          endpoint,
          token: token.token,
          signal: abort.signal,
        });
        abort.signal.throwIfAborted();
        url = URL.createObjectURL(blob);
        setState({ target, status: "ready", url });
      } catch (error) {
        if (!abort.signal.aborted)
          setState({
            target,
            status: "error",
            error: error instanceof Error ? error.message : "文档预览失败",
          });
      }
    })();
    return () => {
      abort.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [target, client, hosts, props.path, props.workspaceRoot, props.active, props.serverId]);

  const visible = state?.target === target ? state : null;
  let content = <div role="status">正在准备本地预览...</div>;
  if (visible?.status === "ready" && navigator.pdfViewerEnabled === false) {
    content = (
      <div role="alert" style={errorStyle}>
        此浏览器不支持内嵌 PDF 预览。请下载 PDF，使用本地阅读器打开；文件不会上传到外部服务。
        <a
          href={visible.url}
          download={props.path
            .split(/[/\\]/)
            .pop()!
            .replace(/\.[^.]*$/, ".pdf")}
        >
          下载 PDF，使用本地阅读器打开
        </a>
      </div>
    );
  } else if (visible?.status === "ready") {
    // Browser PDF plugins cannot load inside a sandboxed iframe. Only validated PDF Blob bytes reach this viewer.
    content = (
      // oxlint-disable-next-line react/iframe-missing-sandbox
      <iframe
        title="PDF 文档预览"
        data-testid="document-pdf-viewer"
        src={visible.url}
        referrerPolicy="no-referrer"
        style={viewerStyle}
      />
    );
  } else if (visible?.status === "error") {
    content = (
      <div role="alert" style={errorStyle}>
        {visible.error}
        <button type="button" onClick={onRetry}>
          重试预览
        </button>
      </div>
    );
  }
  return (
    <div data-testid="document-preview" style={containerStyle}>
      <div style={titleStyle}>本地文档预览: {props.path.split(/[/\\]/).pop()}</div>
      {content}
    </div>
  );
}
