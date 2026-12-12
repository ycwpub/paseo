import type { IncomingMessage, ServerResponse } from "node:http";

type Invoke = (pluginId: string, method: string, input: unknown) => Promise<unknown>;
const statuses: Record<string, number> = {
  INVALID_SIGNATURE: 401,
  INVALID_TIMESTAMP: 401,
  STALE_EVENT: 401,
  SOURCE_NOT_FOUND: 404,
  SOURCE_DISABLED: 409,
  SOURCE_SECRET_MISSING: 503,
  REPO_NOT_ALLOWED: 403,
  PAYLOAD_TOO_LARGE: 413,
  INVALID_EVENT: 400,
};

/** Signed source admission happens inside the native plugin before any event dispatch. */
export function createWorkbenchIngress(invoke: Invoke) {
  return async (request: IncomingMessage, response: ServerResponse): Promise<boolean> => {
    const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
    const match = pathname.match(/^\/api\/sources\/([^/]+)\/(events(?:\/test)?|github\/webhook)$/);
    if (!match) return false;
    const send = (status: number, value: unknown) => {
      response.statusCode = status;
      response.setHeader("content-type", "application/json; charset=utf-8");
      response.end(JSON.stringify(value));
    };
    if (request.method !== "POST") {
      response.setHeader("allow", "POST");
      send(405, { error: { code: "METHOD_NOT_ALLOWED" } });
      return true;
    }
    try {
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += bytes.length;
        if (size > 1024 * 1024) {
          send(413, { error: { code: "PAYLOAD_TOO_LARGE" } });
          request.resume();
          return true;
        }
        chunks.push(bytes);
      }
      const input = {
        sourceId: decodeURIComponent(match[1]!),
        body: Buffer.concat(chunks).toString("utf8"),
        headers: request.headers,
        github: match[2] === "github/webhook",
      };
      const result = (await invoke(
        "agent-dock-workbench",
        match[2] === "events/test" ? "router.http-dry-run" : "router.http-ingress",
        input,
      )) as { ok: boolean; statusCode: number; result?: unknown; error?: unknown };
      if (
        typeof result?.ok !== "boolean" ||
        !Number.isInteger(result.statusCode) ||
        result.statusCode < 200 ||
        result.statusCode > 599
      )
        throw new Error("Invalid native ingress result");
      send(result.statusCode, result.ok ? result.result : { error: result.error });
    } catch (error) {
      const code =
        error instanceof URIError
          ? "INVALID_EVENT"
          : Object.keys(statuses).find(
              (candidate) => error instanceof Error && error.message.includes(`${candidate}:`),
            );
      send(code ? statuses[code]! : 503, { error: { code: code ?? "ROUTER_UNAVAILABLE" } });
    }
    return true;
  };
}
