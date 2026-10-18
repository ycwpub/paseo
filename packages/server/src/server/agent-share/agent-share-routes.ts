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

export async function createAgentShareHttpResponse(
  store: AgentShareStore,
  shareId: string,
  format: "html" | "image",
): Promise<AgentShareHttpResponse> {
  const snapshot = store.get(shareId);
  if (!snapshot) {
    return {
      status: 404,
      headers: {
        ...SECURITY_HEADERS,
        "Content-Type": "text/plain; charset=utf-8",
      },
      body: "分享不存在或已撤销",
    };
  }
  if (format === "image") {
    return {
      status: 200,
      headers: {
        ...SECURITY_HEADERS,
        "Content-Type": "image/png",
        "Content-Disposition": `inline; filename="paseo-conversation-${snapshot.id}.png"`,
      },
      body: await renderAgentSharePng(snapshot),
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
