import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ZodError } from "zod";
import type { PersonalExperienceService } from "./service.js";
import { portalPage } from "./portal-page.js";

const prefix = "/persona-review";
const limit = 32768;
function headers(nonce?: string) {
  return {
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "content-security-policy": `default-src 'none'; script-src ${nonce ? `'nonce-${nonce}'` : "'none'"}; style-src ${nonce ? `'nonce-${nonce}'` : "'none'"}; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    "permissions-policy": "camera=(), microphone=(), geolocation=()",
  };
}
function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: headers() });
}
async function body(request: Request): Promise<unknown> {
  if (!request.headers.get("content-type")?.startsWith("application/json"))
    throw new Error("UNSUPPORTED_MEDIA_TYPE");
  const reader = request.body?.getReader();
  if (!reader) throw new Error("INVALID_REQUEST");
  let length = 0;
  const chunks: Uint8Array[] = [];
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    length += next.value.length;
    if (length > limit) {
      await reader.cancel();
      throw new Error("PAYLOAD_TOO_LARGE");
    }
    chunks.push(next.value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("INVALID_REQUEST");
  }
}
const status: Record<string, number> = {
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  UNAUTHORIZED: 401,
  REVOKED: 410,
  EXPIRED: 410,
  RATE_LIMITED: 429,
  IDEMPOTENCY_CONFLICT: 409,
  INVALID_ANCHOR: 400,
  INVALID_THREAD: 400,
  INVALID_REQUEST: 400,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  DEMO_READ_ONLY: 403,
};

function errorResponse(error: unknown) {
  let code = "INTERNAL_ERROR";
  if (error instanceof ZodError) code = "INVALID_REQUEST";
  else if (error instanceof Error && status[error.message]) code = error.message;
  return json({ error: code }, status[code] ?? 500);
}

export function createReviewHandler(
  service: PersonalExperienceService,
  options: { origin: string },
) {
  const origin = new URL(options.origin);
  if (
    origin.protocol !== "https:" ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  )
    throw new Error("Review requires a canonical HTTPS origin");
  return async (request: Request): Promise<Response | undefined> => {
    const url = new URL(request.url);
    if (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) return undefined;
    if (url.origin !== origin.origin) return json({ error: "FORBIDDEN" }, 403);
    if (request.method === "POST" && request.headers.get("origin") !== origin.origin)
      return json({ error: "FORBIDDEN" }, 403);
    if (request.method === "GET" && (url.pathname === prefix || url.pathname === `${prefix}/`)) {
      const nonce = randomBytes(18).toString("base64");
      return new Response(portalPage(nonce), {
        headers: { ...headers(nonce), "content-type": "text/html; charset=utf-8" },
      });
    }
    try {
      if (request.method === "POST" && url.pathname === `${prefix}/unlock`)
        return json(
          await service.unlockInvite(
            (await body(request)) as Parameters<typeof service.unlockInvite>[0],
          ),
        );
      const secret =
        request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1] ?? "";
      if (request.method === "GET" && url.pathname === `${prefix}/snapshot`)
        return json(service.readReview(secret));
      if (request.method === "POST" && url.pathname === `${prefix}/comment`)
        return json(
          service.comment(secret, (await body(request)) as Parameters<typeof service.comment>[1]),
        );
      return json({ error: "NOT_FOUND" }, 404);
    } catch (error) {
      return errorResponse(error);
    }
  };
}

// Optional adapter for a dedicated HTTPS-facing parent server. Never register a static directory.
export function createNodeReviewHandler(
  service: PersonalExperienceService,
  options: { origin: string },
) {
  const handler = createReviewHandler(service, options);
  return async (request: IncomingMessage, response: ServerResponse): Promise<boolean> => {
    const url = new URL(request.url ?? "/", options.origin);
    if (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) return false;
    if (request.headers.host !== new URL(options.origin).host) {
      response.writeHead(403, headers());
      response.end();
      return true;
    }
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of request) {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      length += data.length;
      if (length > limit) {
        response.writeHead(413, headers());
        response.end();
        return true;
      }
      chunks.push(data);
    }
    const inputHeaders = new Headers();
    for (const [key, value] of Object.entries(request.headers))
      if (value !== undefined)
        inputHeaders.set(key, Array.isArray(value) ? value.join(",") : value);
    const result = await handler(
      new Request(url, {
        method: request.method,
        headers: inputHeaders,
        ...(request.method === "GET" || request.method === "HEAD"
          ? {}
          : { body: Buffer.concat(chunks) }),
      }),
    );
    if (!result) return false;
    response.writeHead(result.status, Object.fromEntries(result.headers));
    response.end(Buffer.from(await result.arrayBuffer()));
    return true;
  };
}

export function reviewInviteUrl(origin: string, secret: string) {
  const url = new URL(prefix, origin);
  if (url.protocol !== "https:" || !/^[A-Za-z0-9_-]{43}$/.test(secret))
    throw new Error("INVALID_INVITE_URL");
  url.hash = new URLSearchParams({ token: secret }).toString();
  return url.toString();
}
