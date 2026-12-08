import type { IncomingMessage } from "node:http";
import type { Request, Response } from "express";
import type { Logger } from "pino";
import {
  discoverExternalSessions,
  isValidProcessIdentity,
  normalizeProcessIdentity,
  type ProcessIdentity,
} from "./external-session-discovery.js";
import type { ExternalSessionAdapter } from "./external-session-adapter.js";
import type {
  AttachRequest,
  ExternalSessionManager,
  SendRequest,
} from "./external-session-manager.js";

/**
 * B15 外部实时接管 —— daemon 侧 loopback HTTP route 接线。
 *
 * 把 ExternalSessionManager（daemon 内存态状态机）与 ExternalSessionAdapter（真实 OS 边界
 * 的 tty 写/进程枚举）暴露为 loopback route，供 CLI 经 RPC 调用。attach/send/detach 是受控
 * 写操作：manager 是 daemon 内存态，send 写 tty 必须经 daemon 的 adapter，因此这些 route 由
 * bootstrap 挂在 daemon bearer 中间件之后（受 daemon bearer 保护）。
 *
 * 本文件只做：loopback 守卫 + bounded body 解析 + manager/adapter 编排；不自带鉴权中间件。
 * 真实 tty 写与进程归属校验的 OS 边界（macOS pty master 侧、lsof/fuser 归属）属最终阶段另验。
 */

/** 与 model-api/route.js 的私有 isLoopbackAddress 同款纯函数（该函数未导出，故此处复制）。 */
function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  return (
    address === "127.0.0.1" ||
    address === "::1" ||
    address === "::ffff:127.0.0.1" ||
    address.startsWith("127.")
  );
}

/** bounded body：按 maxBytes 上限读取原始 body 字符串，超限抛错（同 model-api/route.js 语义）。 */
async function readRequestBody(request: IncomingMessage, maxBytes: number): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += Buffer.byteLength(chunk);
    if (size > maxBytes) {
      throw new Error("request body exceeds maxBodyBytes");
    }
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts).toString("utf8");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 从 body 解析进程身份。pid/startTime/executable 必填（route 最小校验）；uid/sourceEndpoint/
 * nativeSession 可选。空串 sourceEndpoint/nativeSession 归一为 null，与 discovery 语义一致。
 */
function parseIdentity(value: unknown): ProcessIdentity | null {
  if (!isRecord(value)) {
    return null;
  }
  const { pid, startTime, executable } = value;
  if (typeof pid !== "number" || typeof startTime !== "number") {
    return null;
  }
  if (typeof executable !== "string" || executable.length === 0) {
    return null;
  }
  const identity = normalizeProcessIdentity({
    pid,
    startTime,
    executable,
    uid: typeof value.uid === "number" ? value.uid : null,
    sourceEndpoint: typeof value.sourceEndpoint === "string" ? value.sourceEndpoint : null,
    nativeSession: typeof value.nativeSession === "string" ? value.nativeSession : null,
  });
  return isValidProcessIdentity(identity) ? identity : null;
}

export interface ExternalSessionRouteOptions {
  manager: ExternalSessionManager;
  adapter: ExternalSessionAdapter;
  /** bounded body 上限，默认 64_000 字节。 */
  maxBodyBytes?: number;
  logger?: Pick<Logger, "warn">;
}

const DEFAULT_MAX_BODY_BYTES = 64_000;

interface RouteContext {
  manager: ExternalSessionManager;
  adapter: ExternalSessionAdapter;
  maxBodyBytes: number;
  logger: Pick<Logger, "warn">;
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "unknown error";
}

/** loopback 守卫：非本机来源一律 403，不读 body、不执行 manager/adapter。 */
function guardLoopback(req: Request, res: Response): boolean {
  if (!isLoopbackAddress(req.socket.remoteAddress)) {
    res.status(403).json({ error: "terminal API 只允许本机访问" });
    return false;
  }
  return true;
}

/** 有界读 body + JSON 解析；失败已写响应并返回 null。 */
async function readJsonBody(
  req: Request,
  res: Response,
  context: RouteContext,
): Promise<Record<string, unknown> | null> {
  let raw: string;
  try {
    raw = await readRequestBody(req, context.maxBodyBytes);
  } catch {
    res.status(400).json({ error: "request body exceeds maxBodyBytes" });
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    res.status(400).json({ error: "invalid request body" });
    return null;
  }
  if (!isRecord(parsed)) {
    res.status(400).json({ error: "invalid request body" });
    return null;
  }
  return parsed;
}

async function handleAttach(context: RouteContext, req: Request, res: Response): Promise<void> {
  if (!guardLoopback(req, res)) {
    return;
  }
  const body = await readJsonBody(req, res, context);
  if (body === null) {
    return;
  }
  const identity = parseIdentity(body.identity);
  if (identity === null) {
    res.status(400).json({ reason: "invalid-identity" });
    return;
  }
  const request: AttachRequest = {
    identity,
    exclusiveLease: body.exclusiveLease === true,
    requireIsolation: body.requireIsolation === true,
    maxCursor: typeof body.maxCursor === "number" ? body.maxCursor : undefined,
    leaseTtlMs: typeof body.leaseTtlMs === "number" ? body.leaseTtlMs : undefined,
  };
  const outcome = context.manager.attach(request);
  if (!outcome.ok) {
    res.status(400).json({ reason: outcome.reason });
    return;
  }
  res.json({ binding: outcome.binding });
}

async function handleSend(context: RouteContext, req: Request, res: Response): Promise<void> {
  if (!guardLoopback(req, res)) {
    return;
  }
  const body = await readJsonBody(req, res, context);
  if (body === null) {
    return;
  }
  const { bindingId, input, expectedGeneration, expectedCursor } = body;
  const snapshot = parseIdentity(body.snapshot);
  if (
    typeof bindingId !== "string" ||
    typeof input !== "string" ||
    typeof expectedGeneration !== "number" ||
    typeof expectedCursor !== "number" ||
    snapshot === null
  ) {
    res.status(400).json({ error: "invalid request body" });
    return;
  }
  const request: SendRequest = {
    bindingId,
    input,
    expectedGeneration,
    expectedCursor,
    snapshot,
  };
  const outcome = context.manager.send(request);
  if (!outcome.ok) {
    res.status(400).json({ reason: outcome.reason });
    return;
  }
  const binding = outcome.binding;
  if (binding.sourceEndpoint === null) {
    res.status(400).json({ reason: "endpoint-missing" });
    return;
  }
  // manager.send 已做状态机校验并递增 generation/cursor；此处写真实 tty 为 best-effort：
  // 写失败不回滚已递增的 generation（互斥前进，避免旧 generation 重放进入新进程）。
  // 注意：input 内容绝不进 logger，日志只记录错误对象。
  try {
    await context.adapter.sendInput(binding.sourceEndpoint, input);
  } catch (error) {
    context.logger.warn({ err: toErrorMessage(error) }, "外部会话输入写入失败");
    res.status(500).json({ error: "send input failed" });
    return;
  }
  res.json({ binding });
}

async function handleDetach(context: RouteContext, req: Request, res: Response): Promise<void> {
  if (!guardLoopback(req, res)) {
    return;
  }
  const body = await readJsonBody(req, res, context);
  if (body === null) {
    return;
  }
  const { bindingId } = body;
  if (typeof bindingId !== "string") {
    res.status(400).json({ error: "invalid request body" });
    return;
  }
  res.json({ detached: context.manager.detach(bindingId) });
}

function handleList(context: RouteContext, req: Request, res: Response): void {
  if (!guardLoopback(req, res)) {
    return;
  }
  res.json({ bindings: context.manager.list() });
}

async function handleDiscover(context: RouteContext, req: Request, res: Response): Promise<void> {
  if (!guardLoopback(req, res)) {
    return;
  }
  try {
    const processes = await context.adapter.listProcesses();
    const sessions = discoverExternalSessions(processes);
    res.json({ sessions, processes });
  } catch (error) {
    context.logger.warn({ err: toErrorMessage(error) }, "外部会话发现失败");
    res.status(500).json({ error: "discover failed" });
  }
}

export function createExternalSessionRoute(options: ExternalSessionRouteOptions): {
  attach: (req: Request, res: Response) => Promise<void>;
  send: (req: Request, res: Response) => Promise<void>;
  detach: (req: Request, res: Response) => Promise<void>;
  list: (req: Request, res: Response) => void;
  discover: (req: Request, res: Response) => Promise<void>;
} {
  const context: RouteContext = {
    manager: options.manager,
    adapter: options.adapter,
    maxBodyBytes: options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES,
    logger: options.logger ?? { warn: () => undefined },
  };
  return {
    attach: (req, res) => handleAttach(context, req, res),
    send: (req, res) => handleSend(context, req, res),
    detach: (req, res) => handleDetach(context, req, res),
    list: (req, res) => handleList(context, req, res),
    discover: (req, res) => handleDiscover(context, req, res),
  };
}
