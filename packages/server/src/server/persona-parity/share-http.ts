import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createAssistantShareHandler } from "../personal-experience/shares.js";
import type { AssistantShareService } from "../personal-experience/shares.js";
import { createAssistantSharePageHandler } from "../personal-experience/share-page.js";
import type { PersonaParityRuntime } from "./runtime.js";

/** Refreshes only the token-bound original snapshot before the existing read-only share handler. */
export function refreshedAssistantShareHandler(
  runtime: PersonaParityRuntime,
  options: { origin: string },
) {
  if (!runtime.assistantShares) throw new Error("Original Assistant shares unavailable");
  const original = createAssistantShareHandler(runtime.assistantShares, options);
  const origin = new URL(options.origin).origin;
  return async (request: Request) => {
    const url = new URL(request.url);
    const token = request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if (
      url.origin === origin &&
      request.method === "GET" &&
      url.pathname === "/persona-shares/view" &&
      token
    ) {
      const row = runtime.options.database.read((sql) =>
        sql.get<{ owner_id: string; payload: string }>(
          "SELECT owner_id,payload FROM experience_shares WHERE token_hash=?",
          createHash("sha256").update(token).digest("hex"),
        ),
      );
      if (row) {
        const stored = JSON.parse(row.payload) as {
          revoked: boolean;
          view: { expiresAt: number };
          request: { conversationId: string };
        };
        if (!stored.revoked && stored.view.expiresAt > Date.now()) {
          try {
            await runtime.options.assistantShares?.prepare?.(
              row.owner_id,
              stored.request.conversationId,
            );
          } catch {
            return Response.json(
              { error: "UNTRUSTED_SOURCE" },
              {
                status: 503,
                headers: {
                  "cache-control": "no-store",
                  "referrer-policy": "no-referrer",
                  "x-content-type-options": "nosniff",
                },
              },
            );
          }
        }
      }
    }
    return original(request);
  };
}

export function nodeAssistantShareHandler(
  runtime: PersonaParityRuntime,
  options: { origin: string },
) {
  const handler = refreshedAssistantShareHandler(runtime, options);
  return async (
    request: IncomingMessage & { protocol: string; originalUrl: string },
    response: ServerResponse,
  ) => {
    const headers = new Headers();
    if (typeof request.headers.authorization === "string")
      headers.set("authorization", request.headers.authorization);
    const result = await handler(
      new Request(`${request.protocol}://${request.headers.host}${request.originalUrl}`, {
        method: request.method,
        headers,
      }),
    );
    if (!result) return false;
    response.statusCode = result.status;
    result.headers.forEach((value, key) => response.setHeader(key, value));
    response.end(Buffer.from(await result.arrayBuffer()));
    return true;
  };
}

/** User-openable public share page, image export and unlock/snapshot endpoints. */
export function nodeAssistantSharePageHandler(
  service: AssistantShareService,
  options: { origin: string },
) {
  const handler = createAssistantSharePageHandler(service, options);
  return async (
    request: IncomingMessage & { protocol: string; originalUrl: string },
    response: ServerResponse,
  ) => {
    const headers = new Headers();
    if (typeof request.headers.authorization === "string")
      headers.set("authorization", request.headers.authorization);
    const result = await handler(
      new Request(`${request.protocol}://${request.headers.host}${request.originalUrl}`, {
        method: request.method,
        headers,
      }),
    );
    if (!result) return false;
    response.statusCode = result.status;
    result.headers.forEach((value, key) => response.setHeader(key, value));
    response.end(Buffer.from(await result.arrayBuffer()));
    return true;
  };
}
