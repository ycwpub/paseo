import type { IncomingMessage, ServerResponse } from "node:http";
import { IngressError } from "./ingress.js";
import type { RouterService } from "./service.js";

/** Returns false for unrelated paths so the host retains its own HTTP routing. */
export function createRouterHttpHandler(service: RouterService) {
  return async (request: IncomingMessage, response: ServerResponse): Promise<boolean> => {
    const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
    const match = pathname.match(/^\/api\/sources\/([^/]+)\/(events(?:\/test)?|github\/webhook)$/);
    const health = pathname === "/api/health/sources-router";
    if (!match && !health) return false;
    const send = (status: number, value: unknown) => {
      response.statusCode = status;
      response.setHeader("content-type", "application/json; charset=utf-8");
      response.end(JSON.stringify(value));
    };
    if (request.method !== (health ? "GET" : "POST")) {
      response.setHeader("allow", health ? "GET" : "POST");
      send(405, {
        error: { code: "METHOD_NOT_ALLOWED", message: "不支持的方法" },
      });
      return true;
    }
    if (health) {
      send(200, { ok: true, module: "sources-router" });
      return true;
    }
    try {
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += bytes.length;
        if (size > 1024 * 1024) {
          send(413, {
            error: {
              code: "PAYLOAD_TOO_LARGE",
              message: "正文超过 1 MiB 上限",
            },
          });
          request.resume();
          return true;
        }
        chunks.push(bytes);
      }
      const input = {
        sourceId: decodeURIComponent(match![1]!),
        body: Buffer.concat(chunks).toString("utf8"),
        headers: request.headers,
        github: match![2] === "github/webhook",
      };
      if (match![2] === "events/test") send(200, await service.dryRun(input));
      else {
        const result = await service.ingest(input);
        send(result.duplicate ? 200 : 202, result);
      }
    } catch (error) {
      let statusCode = 500;
      let code = "INTERNAL_ERROR";
      if (error instanceof IngressError) {
        statusCode = error.statusCode;
        code = error.code;
      } else if (error instanceof URIError) {
        statusCode = 400;
        code = "INVALID_PATH";
      }
      if (!response.writableEnded)
        send(statusCode, {
          error: {
            code,
            message: error instanceof IngressError ? error.message : "事件处理失败，请查看路由诊断",
          },
        });
    }
    return true;
  };
}
