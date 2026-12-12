import type express from "express";
import { renderAgentShareHtml, renderAgentSharePng } from "./agent-share-renderer.js";
import type { AgentShareStore } from "./agent-share-store.js";

interface AgentShareHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string | Buffer;
}

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
} as const;

function renderRevokedShareHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow,noarchive">
  <title>分享已被撤销</title>
  <style>body{margin:0;padding:48px 24px;background:#f4f5f7;color:#172033;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif}main{max-width:720px;margin:0 auto;padding:32px;border:1px solid #d9dee8;border-radius:16px;background:#fff}h1{margin:0 0 12px;font-size:24px}p{margin:0;color:#667085}</style>
</head>
<body><main><h1>分享已被撤销</h1><p>该分享链接已失效，无法继续查看。</p></main></body>
</html>`;
}

export async function createAgentShareHttpResponse(
  store: AgentShareStore,
  shareId: string,
  format: "html" | "image",
): Promise<AgentShareHttpResponse> {
  const snapshot = await store.get(shareId);
  if (!snapshot) {
    if (format === "html") {
      return {
        status: 404,
        headers: {
          ...SECURITY_HEADERS,
          "Content-Type": "text/html; charset=utf-8",
        },
        body: renderRevokedShareHtml(),
      };
    }
    return {
      status: 404,
      headers: {
        ...SECURITY_HEADERS,
        "Content-Type": "text/plain; charset=utf-8",
      },
      body: "分享已被撤销",
    };
  }
  if (format === "image") {
    return {
      status: 200,
      headers: {
        ...SECURITY_HEADERS,
        "Content-Type": "image/png",
        "Access-Control-Allow-Origin": "*",
        "Content-Disposition": `inline; filename="paseo-conversation-${snapshot.id}.png"`,
      },
      body: snapshot.imageBase64
        ? Buffer.from(snapshot.imageBase64, "base64")
        : await renderAgentSharePng(snapshot),
    };
  }
  return {
    status: 200,
    headers: {
      ...SECURITY_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
    },
    body: renderAgentShareHtml(snapshot),
  };
}

function sendResponse(response: express.Response, result: AgentShareHttpResponse): void {
  response.status(result.status);
  for (const [name, value] of Object.entries(result.headers)) response.setHeader(name, value);
  response.send(result.body);
}

export function mountAgentShareRoutes(app: express.Express, store: AgentShareStore): void {
  app.get("/share/:shareId", (request, response, next) => {
    void createAgentShareHttpResponse(store, request.params.shareId, "html").then(
      (result) => sendResponse(response, result),
      next,
    );
  });
  app.get("/share/:shareId/image.png", (request, response, next) => {
    void createAgentShareHttpResponse(store, request.params.shareId, "image").then(
      (result) => sendResponse(response, result),
      next,
    );
  });
  app.get("/share/:shareId/image.svg", (request, response) => {
    response.redirect(308, `/share/${encodeURIComponent(request.params.shareId)}/image.png`);
  });
}
