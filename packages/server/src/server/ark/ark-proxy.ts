import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { WireApi } from "@getpaseo/protocol/ark-models";
import { object, text, convertArkRequest, readArkReply, writeArkReply } from "./ark-wire.js";
import { arkSseEvents, ArkStreamWriter, convertArkStream, waitArkDrain } from "./ark-stream.js";
import { redactArkEvents } from "./ark-redaction.js";

const PATHS: Record<WireApi, string> = {
  responses: "/responses",
  chat_completions: "/chat/completions",
  messages: "/messages",
};
const MAX_BODY = 8 * 1024 * 1024;
export interface ArkProxyOptions {
  baseUrl: string;
  wireApi: WireApi;
  endpoint: string;
  apiKey: string;
  fetchImplementation?: typeof fetch;
}
export interface ArkProxy {
  baseUrl: string;
  token: string;
  close: () => Promise<void>;
}
function authorized(value: unknown, token: string): boolean {
  if (typeof value !== "string") return false;
  const supplied = Buffer.from(value.replace(/^Bearer /i, ""));
  const expected = Buffer.from(token);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
function sendJson(response: ServerResponse, status: number, value: unknown) {
  response.statusCode = status;
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify(value));
}
async function readBody(request: IncomingMessage, signal: AbortSignal) {
  signal.throwIfAborted();
  const chunks = await new Promise<Buffer[]>((resolve, reject) => {
    const buffers: Buffer[] = [];
    let bytes = 0;
    const cleanup = () => {
      request.off("data", onData);
      request.off("end", onEnd);
      request.off("error", onError);
      request.off("close", onClose);
      signal.removeEventListener("abort", onAbort);
    };
    const onError = (error: Error) => {
      cleanup();
      request.pause();
      reject(error);
    };
    const onData = (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_BODY) onError(new Error("Ark request body exceeds size limit"));
      else buffers.push(Buffer.from(chunk));
    };
    const onEnd = () => {
      cleanup();
      resolve(buffers);
    };
    const onClose = () => onError(new Error("Ark request body ended prematurely"));
    const onAbort = () => onError(new Error("Ark request was cancelled"));
    request.on("data", onData);
    request.once("end", onEnd);
    request.once("error", onError);
    request.once("close", onClose);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  signal.throwIfAborted();
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("Expected a JSON request object");
  return object(parsed);
}
async function writeUpstream(
  response: ServerResponse,
  upstream: Response,
  source: WireApi,
  options: ArkProxyOptions,
  body: Record<string, unknown>,
  sanitize: (value: string) => string,
  token: string,
) {
  if (!upstream.ok) {
    const errorBody = sanitize(await readUpstreamText(upstream, 16384, true));
    sendJson(response, upstream.status, {
      error: { message: `Ark upstream ${upstream.status}: ${errorBody}` },
    });
    return;
  }
  const streaming = upstream.headers.get("content-type")?.includes("text/event-stream");
  if (body.stream === true && streaming && upstream.body) {
    const events = redactArkEvents(arkSseEvents(upstream.body), [options.apiKey, token]);
    if (source === options.wireApi) {
      response.setHeader("content-type", "text/event-stream");
      response.setHeader("cache-control", "no-cache");
      response.flushHeaders();
      for await (const event of events) {
        const writable = response.write(
          `${event.event ? `event: ${event.event}\n` : ""}data: ${sanitize(event.data)}\n\n`,
        );
        if (!writable) await waitArkDrain(response);
        const type =
          event.event || text(object(event.data === "[DONE]" ? {} : JSON.parse(event.data)).type);
        if (
          event.data === "[DONE]" ||
          /^(response\.(completed|incomplete|failed)|message_stop)$/.test(type)
        )
          break;
      }
      response.end();
    } else {
      const writer = new ArkStreamWriter(
        source,
        response,
        `ark-${randomBytes(12).toString("hex")}`,
        options.endpoint,
      );
      writer.finish(await convertArkStream(options.wireApi, upstream, writer, events));
    }
    return;
  }
  if (streaming) throw new Error("Upstream returned a stream for a non-streaming request");
  const raw = sanitize(await readUpstreamText(upstream, 32 * 1024 * 1024));
  const result = object(JSON.parse(raw));
  if (body.stream === true) {
    const reply = readArkReply(options.wireApi, result);
    new ArkStreamWriter(source, response, reply.id, reply.model).finish(reply);
  } else
    sendJson(
      response,
      200,
      source === options.wireApi
        ? result
        : writeArkReply(source, readArkReply(options.wireApi, result)),
    );
}
async function readUpstreamText(
  response: Response,
  limit: number,
  truncate = false,
): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (size + chunk.value.byteLength > limit) {
        if (!truncate) throw new Error("Ark upstream reply exceeds size limit");
        chunks.push(chunk.value.subarray(0, limit - size));
        await reader.cancel();
        break;
      }
      size += chunk.value.byteLength;
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}
function failureStatus(phase: string, aborted: boolean, message: string): number {
  if (aborted) return 504;
  if (phase === "request") return message === "Ark request body exceeds size limit" ? 413 : 400;
  return 502;
}
function closeIncompleteBody(request: IncomingMessage, response: ServerResponse) {
  if (request.complete) return;
  // Flush the error response before destroying an unfinished incoming body and its socket.
  if (response.writableFinished || response.destroyed) request.destroy();
  else response.once("finish", () => request.destroy());
}
export function createArkProxyHandler(
  options: ArkProxyOptions,
  token = randomBytes(32).toString("hex"),
) {
  const controllers = new Set<AbortController>();
  let closed = false;
  const upstreamUrl = `${options.baseUrl.replace(/\/+$/, "")}${PATHS[options.wireApi]}`;
  const sanitize = (message: string) =>
    message.replaceAll(options.apiKey, "[redacted]").replaceAll(token, "[redacted]");
  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    if (closed) {
      sendJson(response, 403, { error: { message: "Ark transport was revoked" } });
      return;
    }
    if (!authorized(request.headers.authorization ?? request.headers["x-api-key"], token)) {
      sendJson(response, 401, { error: { message: "Invalid local Ark proxy token" } });
      return;
    }
    const route = new URL(request.url ?? "/", "http://127.0.0.1").pathname.replace(
      /^\/v1(?=\/|$)/,
      "",
    );
    if (request.method === "GET" && route === "/models") {
      sendJson(response, 200, {
        object: "list",
        data: [{ id: options.endpoint, object: "model", owned_by: "paseo-ark" }],
      });
      return;
    }
    const source = (Object.keys(PATHS) as WireApi[]).find((wire) => PATHS[wire] === route);
    if (request.method !== "POST" || !source) {
      sendJson(response, 404, { error: { message: "Unknown Ark proxy route" } });
      return;
    }
    if (controllers.size >= 4) {
      sendJson(response, 429, { error: { message: "Ark concurrent request limit reached" } });
      return;
    }
    const controller = new AbortController();
    controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), 120000);
    timer.unref();
    const onAborted = () => controller.abort();
    const onClose = () => {
      if (!response.writableEnded) controller.abort();
    };
    request.once("aborted", onAborted);
    response.once("close", onClose);
    let phase: "request" | "upstream" = "request";
    try {
      const body = await readBody(request, controller.signal);
      const converted = convertArkRequest(source, options.wireApi, body, options.endpoint);
      phase = "upstream";
      const upstream = await (options.fetchImplementation ?? fetch)(upstreamUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${options.apiKey}`,
          ...(options.wireApi === "messages"
            ? { "x-api-key": options.apiKey, "anthropic-version": "2023-06-01" }
            : {}),
        },
        body: JSON.stringify(converted),
        signal: controller.signal,
        redirect: "error",
      });
      await writeUpstream(response, upstream, source, options, body, sanitize, token);
    } catch (error) {
      if (!response.destroyed && !response.writableEnded) {
        if (controller.signal.aborted || !request.complete) {
          response.shouldKeepAlive = false;
          if (!response.headersSent) response.setHeader("connection", "close");
        }
        const message = sanitize(
          error instanceof Error ? error.message : "Ark proxy request failed",
        );
        if (response.headersSent) {
          response.write(
            `event: error\ndata: ${JSON.stringify({ type: "error", error: { type: "api_error", message } })}\n\n`,
          );
          response.end();
        } else
          sendJson(response, failureStatus(phase, controller.signal.aborted, message), {
            error: { message },
          });
      }
    } finally {
      clearTimeout(timer);
      request.off("aborted", onAborted);
      response.off("close", onClose);
      closeIncompleteBody(request, response);
      controller.abort();
      controllers.delete(controller);
    }
  };
  return {
    token,
    handle,
    close: () => {
      closed = true;
      for (const controller of controllers) controller.abort();
    },
  };
}
export async function startArkProxy(options: ArkProxyOptions): Promise<ArkProxy> {
  const handler = createArkProxyHandler(options);
  const server = createServer((request, response) => {
    void handler.handle(request, response);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Cannot resolve local Ark proxy address");
  let closing: Promise<void> | undefined;
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    token: handler.token,
    close: () =>
      (closing ??= new Promise<void>((resolve, reject) => {
        handler.close();
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
        server.closeAllConnections();
      })),
  };
}
