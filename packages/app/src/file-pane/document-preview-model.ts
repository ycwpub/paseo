import type { HostProfile } from "@/types/host-connection";
import { buildDaemonWebSocketUrl } from "@/utils/daemon-endpoints";

const EXTENSIONS = new Set([
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "odt",
  "ods",
  "odp",
  "rtf",
]);
export const DOCUMENT_PREVIEW_MAX_BYTES = 20 * 1024 * 1024;

export function isDocumentPreviewPath(path: string): boolean {
  return EXTENSIONS.has(path.split(".").pop()?.toLowerCase() ?? "");
}

export function documentPreviewEndpoint(
  host: HostProfile | undefined
): { url: string; headers: Record<string, string> } | null {
  const connection = host?.connections.find(
    (entry) => entry.type === "directTcp"
  );
  if (!connection) return null;
  const url = new URL(
    buildDaemonWebSocketUrl(connection.endpoint, {
      useTls: connection.useTls ?? false,
    })
  );
  url.protocol = url.protocol === "wss:" ? "https:" : "http:";
  url.pathname = "/api/files/preview";
  url.search = "";
  url.hash = "";
  url.username = "";
  url.password = "";
  return {
    url: url.href,
    headers: host?.password ? { Authorization: `Bearer ${host.password}` } : {},
  };
}

export async function fetchDocumentPreview(input: {
  endpoint: { url: string; headers: Record<string, string> };
  token: string;
  signal: AbortSignal;
}): Promise<Blob> {
  const url = new URL(input.endpoint.url);
  url.searchParams.set("token", input.token);
  const response = await fetch(url, {
    headers: input.endpoint.headers,
    signal: input.signal,
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
  });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const error =
      body &&
      typeof body === "object" &&
      "error" in body &&
      typeof body.error === "string"
        ? body.error
        : "文档预览失败，请更新 Host 或重试";
    throw new Error(error);
  }
  if (response.headers.get("content-type")?.split(";")[0] !== "application/pdf")
    throw new Error("Host 未返回 PDF 预览");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Host 未返回预览内容");
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      length += next.value.byteLength;
      if (length > DOCUMENT_PREVIEW_MAX_BYTES)
        throw new Error("预览文件超过 20 MB");
      chunks.push(new Uint8Array(next.value));
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  const blob = new Blob(chunks, { type: "application/pdf" });
  if ((await blob.slice(0, 5).text()) !== "%PDF-")
    throw new Error("Host 返回了无效的 PDF");
  return blob;
}
