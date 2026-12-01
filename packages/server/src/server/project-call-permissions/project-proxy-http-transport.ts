import http, { type ServerResponse } from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { checkServerIdentity } from "node:tls";
import { X509Certificate } from "node:crypto";
import {
  projectProxyUrlAuthority,
  projectProxyUrlRequestTarget,
} from "./project-proxy-request-target.js";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
export const PROXY_UPSTREAM_TIMEOUT_MS = 30_000;

const HOP_BY_HOP = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
];

export function hopByHopHeaders(connection: string | null | undefined): Set<string> {
  return new Set([
    ...HOP_BY_HOP,
    ...(connection?.split(",").map((name) => name.trim().toLowerCase()) ?? []),
  ]);
}

export function requestPinnedAddress(
  url: URL,
  selected: { address: string; family: number },
  init: RequestInit | undefined,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const { hostname, port, authority } = projectProxyUrlAuthority(url);
    headers.host = authority;
    const requestFn = url.protocol === "https:" ? https.request : http.request;
    const request = requestFn(
      {
        hostname: selected.address,
        family: selected.family,
        port,
        path: projectProxyUrlRequestTarget(url),
        method: init?.method ?? "GET",
        headers,
        ...(url.protocol === "https:"
          ? {
              servername: isIP(hostname) ? "" : hostname,
              // SNI-less connections must not share a session or socket across target identities.
              ...(isIP(hostname) ? { agent: false as const } : {}),
              checkServerIdentity: (
                _host: string,
                certificate: Parameters<typeof checkServerIdentity>[1],
              ) => {
                if (!isIP(hostname)) return checkServerIdentity(hostname, certificate);
                // Match IP SANs directly; IDNA conversion in some Node versions rejects bare IPv6.
                if (new X509Certificate(certificate.raw).checkIP(hostname)) return undefined;
                return Object.assign(new Error("Project proxy upstream certificate IP mismatch"), {
                  code: "ERR_TLS_CERT_ALTNAME_INVALID",
                });
              },
            }
          : {}),
        signal: init?.signal ?? undefined,
      },
      (response) => {
        try {
          const responseHeaders = new Headers();
          for (const [name, value] of Object.entries(response.headers)) {
            if (Array.isArray(value)) {
              for (const item of value) responseHeaders.append(name, item);
            } else if (value !== undefined) {
              responseHeaders.set(name, value);
            }
          }
          const status = response.statusCode ?? 502;
          const bodyless = init?.method === "HEAD" || [204, 205, 304].includes(status);
          if (bodyless) response.resume();
          resolve(
            new Response(
              bodyless
                ? null
                : (Readable.toWeb(response, {
                    strategy: { highWaterMark: 0 },
                  }) as ReadableStream<Uint8Array>),
              { status, statusText: response.statusMessage ?? "", headers: responseHeaders },
            ),
          );
        } catch (error) {
          response.destroy();
          reject(error);
        }
      },
    );
    request.once("error", reject);
    request.setTimeout(PROXY_UPSTREAM_TIMEOUT_MS, () => {
      request.destroy(new Error("Project proxy upstream became idle"));
    });
    const body = init?.body;
    request.end(typeof body === "string" || body instanceof Uint8Array ? body : undefined);
  });
}

export async function sendProxyResponse(
  response: ServerResponse,
  upstream: Response,
  signal: AbortSignal,
): Promise<void> {
  const headers: http.OutgoingHttpHeaders = {};
  const excluded = hopByHopHeaders(upstream.headers.get("connection"));
  upstream.headers.forEach((value, name) => {
    if (!excluded.has(name) && name !== "set-cookie") headers[name] = value;
  });
  const cookies = upstream.headers.getSetCookie();
  if (cookies.length && !excluded.has("set-cookie")) headers["set-cookie"] = cookies;
  if (upstream.body && Number(headers["content-length"]) > MAX_RESPONSE_BYTES) {
    await upstream.body.cancel();
    throw new Error(`Project proxy response exceeds ${MAX_RESPONSE_BYTES} bytes`);
  }
  response.writeHead(upstream.status, headers);
  if (!upstream.body) {
    response.end();
    return;
  }
  response.flushHeaders();
  let total = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      total += chunk.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        callback(new Error(`Project proxy response exceeds ${MAX_RESPONSE_BYTES} bytes`));
      } else {
        callback(null, chunk);
      }
    },
  });
  // Node and DOM declare different BYOB overloads for the same runtime stream.
  const body = upstream.body as unknown as NodeReadableStream<Uint8Array>;
  await pipeline(Readable.fromWeb(body), limit, response, { signal });
}
