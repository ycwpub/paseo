import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Request, RequestHandler, Response } from "express";
import type { Logger } from "pino";
import { authorizeLoopbackRequest, type AuthRejectReason } from "./auth.js";
import type { ModelApiConfig } from "./config.js";
import {
  parseChatCompletionRequestBody,
  validateResponseOutput,
  type ChatCompletionRequest,
} from "./protocol.js";
import type { ModelInvocation, ModelInvocationService, StartRejectReason } from "./service.js";

/**
 * B17 loopback 模型 API —— route 接线。
 *
 * 只负责 loopback 守卫 / 鉴权 / bounded body 协议 / 调用状态机 / 响应组装。
 * `nativeInfer` 是注入 port（独立 no-tool runtime 的进程 spawn 属后续接线，不在本文件实现），
 * 不直接 spawn provider 进程，也不执行客户端 tools。
 */

/** Agent Chat Completions 端点路径（对外提供 Agent 能力），同时作为幂等 id 的 route 分量。 */
export const AGENT_API_CHAT_COMPLETIONS_PATH = "/api/agent/chat/completions";

/** 旧模型 API 路径，保留以兼容现有 Chat Completions 客户端。 */
export const MODEL_API_CHAT_COMPLETIONS_PATH = "/api/model/chat/completions";

/** 注入的 native 推理 port：request/signal 由 route 提供，进程清理属接线层职责。 */
export type NativeInfer = (
  request: ChatCompletionRequest,
  model: string,
  signal: AbortSignal,
) => Promise<string>;

export interface ModelApiRouteInput {
  /** 静态配置或按请求读取的当前配置；缺失或 enabled=false 时拒绝新调用。 */
  config: ModelApiConfig | (() => ModelApiConfig | undefined);
  service: ModelInvocationService;
  nativeInfer: NativeInfer;
  logger: Pick<Logger, "warn">;
}

function readRouteConfig(input: ModelApiRouteInput): ModelApiConfig | undefined {
  return typeof input.config === "function" ? input.config() : input.config;
}

export interface ModelApiStatusRouteInput {
  service: ModelInvocationService;
}

/** 参考 lark OAuth 回调路由的确定性 loopback 判定。 */
function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  return (
    address === "127.0.0.1" ||
    address === "::1" ||
    address === "::ffff:127.0.0.1" ||
    address.startsWith("127.")
  );
}

/** 由 client token + route + 原始请求体 digest 生成稳定幂等 id；同 body 重放 → 同 id。 */
function computeInvocationId(clientToken: string, rawBody: string): string {
  return createHash("sha256")
    .update(clientToken)
    .update(AGENT_API_CHAT_COMPLETIONS_PATH)
    .update(rawBody)
    .digest("hex");
}

/** bounded body：按 maxBodyBytes 上限读取原始 body 字符串，超限抛错。 */
async function readRequestBody(request: IncomingMessage, maxBytes: number): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += Buffer.byteLength(chunk);
    if (size > maxBytes) throw new Error("request body exceeds maxBodyBytes");
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts).toString("utf8");
}

function headerValue(value: string | string[] | undefined): string | null {
  return typeof value === "string" ? value : null;
}

function authRejectStatus(reason: AuthRejectReason): number {
  // missing-token / invalid-token → 401；origin-rejected / model-not-granted → 403。
  return reason === "missing-token" || reason === "invalid-token" ? 401 : 403;
}

function startRejectStatus(reason: StartRejectReason): number {
  // invalid-id → 400；concurrency-limit / capacity-limit → 429。
  return reason === "invalid-id" ? 400 : 429;
}

function renderInvocationStatus(invocation: ModelInvocation): {
  id: string;
  model: string;
  status: string;
  result: string | null;
  error: string | null;
} {
  return {
    id: invocation.id,
    model: invocation.model,
    status: invocation.status,
    result: invocation.result,
    error: invocation.error,
  };
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "unknown error";
}

function respondTerminalFailure(response: Response, state: ModelInvocation | null): void {
  if (state?.status === "cancelled") {
    response.status(409).json({ error: "model invocation cancelled" });
  } else if (state?.error === "deadline exceeded") {
    response.status(408).json({ error: "deadline exceeded" });
  } else {
    response.status(500).json({ error: "model invocation failed" });
  }
}

async function completeInvocation(
  input: ModelApiRouteInput,
  parsed: ChatCompletionRequest,
  grantedModel: string,
  id: string,
  response: Response,
): Promise<void> {
  // 状态机拥有取消端口；断连和截止走同一个端口，推理回收后再解绑。
  const controller = new AbortController();
  const unbind = input.service.bindAbort(id, () => controller.abort());
  let disconnected = response.destroyed;
  const onDisconnect = () => {
    disconnected = true;
    input.service.cancel(id);
  };
  response.on("close", onDisconnect);
  if (disconnected) onDisconnect();
  const invocation = input.service.get(id)!;
  const deadlineTimer = setTimeout(
    () => input.service.fail(id, "deadline exceeded"),
    Math.max(0, invocation.deadlineAt - Date.now()),
  );

  let result: string;
  try {
    result = await input.nativeInfer(parsed, grantedModel, controller.signal);
  } catch (error) {
    input.service.fail(id, toErrorMessage(error));
    if (disconnected) return;
    const state = input.service.get(id);
    if (state?.status === "cancelled") {
      response.status(409).json({ error: "model invocation cancelled" });
    } else if (state?.error === "deadline exceeded") {
      response.status(408).json({ error: "deadline exceeded" });
    } else {
      input.logger.warn({ err: error }, "Model API native inference failed");
      response.status(500).json({ error: "model invocation failed" });
    }
    return;
  } finally {
    clearTimeout(deadlineTimer);
    response.off("close", onDisconnect);
    unbind();
  }

  if (disconnected) return;
  // 即使原生实现迟到 resolve，也不能把已取消或已截止的调用渲染成成功。
  const state = input.service.reconcile(id);
  if (state?.status !== "running") {
    respondTerminalFailure(response, state);
    return;
  }

  // response_format=json_schema 时先校验输出，失败则 fail 并 422。
  const validationError = validateResponseOutput(parsed.response_format, result);
  if (validationError) {
    input.service.fail(id, validationError);
    response.status(422).json({ error: validationError });
    return;
  }

  const completed = input.service.complete(id, result);
  if (!completed) {
    respondTerminalFailure(response, input.service.reconcile(id));
    return;
  }
  // 非流式 Chat Completions 子集；不宣称完整 OpenAI API。
  response.json({
    id,
    model: grantedModel,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: result },
        finish_reason: "stop",
      },
    ],
  });
}

async function handleChatCompletion(
  input: ModelApiRouteInput,
  request: Request,
  response: Response,
): Promise<void> {
  // 1. loopback 守卫：非本机来源一律 403，不读 body、不鉴权。
  if (!isLoopbackAddress(request.socket.remoteAddress)) {
    response.status(403).json({ error: "Agent API 只允许本机访问" });
    return;
  }
  const config = readRouteConfig(input);
  if (!config?.enabled) {
    response.status(503).json({ error: "Agent API 未开启" });
    return;
  }

  // 2. bounded body + 协议解析；超限或非法 JSON/zod → 400。
  let parsed: ChatCompletionRequest;
  let raw: string;
  try {
    raw = await readRequestBody(request, config.maxBodyBytes);
    parsed = parseChatCompletionRequestBody(config, raw);
  } catch {
    response.status(400).json({ error: "invalid request body" });
    return;
  }

  // 3. 鉴权：token + Origin + model 授权；拒绝时不执行模型调用。
  const decision = authorizeLoopbackRequest(config, {
    authorization: headerValue(request.headers.authorization),
    origin: headerValue(request.headers.origin),
    model: parsed.model,
  });
  if (!decision.allow) {
    response.status(authRejectStatus(decision.reason)).json({ error: decision.reason });
    return;
  }

  // 4. 幂等 id + start；重复 start 走 reconcile，不因失败改 id。
  const id = computeInvocationId(config.clientToken, raw);
  const startOutcome = input.service.start({
    id,
    model: decision.model,
    deadlineMs: config.defaultDeadlineMs,
    maxConcurrency: config.maxConcurrency,
  });
  if (!startOutcome.ok) {
    if (startOutcome.reason === "duplicate-id") {
      const existing = input.service.reconcile(id);
      response.json(
        existing
          ? renderInvocationStatus(existing)
          : { id, model: decision.model, status: "unknown", result: null, error: null },
      );
      return;
    }
    response.status(startRejectStatus(startOutcome.reason)).json({ error: startOutcome.reason });
    return;
  }

  await completeInvocation(input, parsed, decision.model, id, response);
}

export function createModelApiRoute(input: ModelApiRouteInput): RequestHandler {
  return (request, response) => {
    void handleChatCompletion(input, request, response).catch((error: unknown) => {
      input.logger.warn({ err: error }, "Agent API chat completion handler failed");
      if (!response.headersSent && !response.destroyed) {
        response.status(500).json({ error: "internal error" });
      }
    });
  };
}

function handleInvocationStatus(
  input: ModelApiStatusRouteInput,
  request: Request,
  response: Response,
): void {
  // 状态/取消同样仅 loopback；invocation id 是高熵 digest，本身即 capability。
  if (!isLoopbackAddress(request.socket.remoteAddress)) {
    response.status(403).json({ error: "Agent API 只允许本机访问" });
    return;
  }
  const id = request.params.id;
  if (!id) {
    response.status(400).json({ error: "missing invocation id" });
    return;
  }

  // POST /:id/cancel → cancel；GET /:id → get + reconcile（终态幂等）。
  const invocation =
    request.method === "POST" ? input.service.cancel(id) : input.service.reconcile(id);
  if (!invocation) {
    response.status(404).json({ error: "unknown invocation" });
    return;
  }
  response.json(renderInvocationStatus(invocation));
}

export function createModelApiStatusRoute(input: ModelApiStatusRouteInput): RequestHandler {
  return (request, response) => {
    handleInvocationStatus(input, request, response);
  };
}
