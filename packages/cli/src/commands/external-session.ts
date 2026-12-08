import { Command } from "commander";
import {
  runLocalExternalSessionDiscover,
  type ExternalSessionDiscoverResult,
} from "@getpaseo/server/extensions";
import { parseConnectionUri, parseHostPort } from "@getpaseo/protocol/daemon-endpoints";
import {
  withOutput,
  type CommandOptions,
  type OutputSchema,
  type SingleResult,
} from "../output/index.js";
import { addDaemonHostOption, addJsonOption } from "../utils/command-options.js";
import { getDaemonHost, normalizeDaemonHost, resolveDaemonPassword } from "../utils/client.js";

export interface ExternalSessionOptions extends CommandOptions {}

const schema: OutputSchema<ExternalSessionDiscoverResult> = {
  // 无 pid 时退化为空串占位，避免崩溃。
  idField: (result) => result.processes.map((process) => process.pid).join(","),
  columns: [
    {
      header: "PID",
      field: (result) => result.sessions.map((session) => session.identity.pid).join(","),
    },
    {
      header: "可执行",
      field: (result) => result.sessions.map((session) => session.identity.executable).join(","),
    },
    {
      header: "独占",
      field: (result) => result.sessions.map((session) => session.exclusiveLease).join(","),
    },
  ],
  renderHuman: (result) => JSON.stringify(result, null, 2),
};

export async function runExternalSessionList(): Promise<
  SingleResult<ExternalSessionDiscoverResult>
> {
  try {
    return {
      type: "single" as const,
      data: await runLocalExternalSessionDiscover(),
      schema,
    };
  } catch (error) {
    // 纯读命令，无敏感上下文，可透传中文信息。
    throw {
      code: "EXTERNAL_SESSION_DISCOVERY_FAILED",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

/** 受控 daemon HTTP 操作（attach/send/detach/list/discover），供错误码与脱敏统一。 */
type TerminalOp = "ATTACH" | "SEND" | "DETACH" | "LIST_BINDINGS" | "DISCOVER";

const OP_LABELS: Record<TerminalOp, string> = {
  ATTACH: "attach",
  SEND: "send",
  DETACH: "detach",
  LIST_BINDINGS: "list-bindings",
  DISCOVER: "discover",
};

/** 把 daemon host 解析为 HTTP origin。terminal route 仅 TCP loopback 可达，IPC 目标明确拒绝。 */
function resolveDaemonHttpOrigin(host: string): string {
  const normalized = normalizeDaemonHost(host);
  if (normalized === null) {
    throw { code: "EXTERNAL_SESSION_INVALID_TARGET", message: `无效的 daemon 目标：${host}` };
  }
  if (normalized.startsWith("tcp://")) {
    const parsed = parseConnectionUri(normalized);
    const hostPart = parsed.isIpv6 ? `[${parsed.host}]` : parsed.host;
    return `http://${hostPart}:${parsed.port}`;
  }
  if (normalized.startsWith("unix://") || normalized.startsWith("pipe://")) {
    throw {
      code: "EXTERNAL_SESSION_UNSUPPORTED_TARGET",
      message: "外部会话接管需经 TCP loopback daemon，IPC socket 目标不支持 HTTP route",
    };
  }
  const { host: hostPart, port, isIpv6 } = parseHostPort(normalized);
  return `http://${isIpv6 ? `[${hostPart}]` : hostPart}:${port}`;
}

function extractReason(body: unknown): string | undefined {
  if (typeof body === "object" && body !== null) {
    const record = body as Record<string, unknown>;
    if (typeof record.reason === "string") return record.reason;
    if (typeof record.error === "string") return record.error;
  }
  return undefined;
}

/**
 * 经 HTTP 调 daemon 的 /api/terminal/* route（受 daemon bearer 保护）。
 * 复用 Node 全局 fetch（与 hub transport 一致），不新造黑盒通道。
 * 注意：input 仅进请求 body，绝不出现在 message / 日志里。
 */
async function callDaemonTerminal<T>(
  op: TerminalOp,
  input: {
    origin: string;
    path: string;
    method: "GET" | "POST";
    body?: unknown;
    token?: string;
  },
): Promise<T> {
  const headers: Record<string, string> = {};
  if (input.token !== undefined && input.token.length > 0) {
    headers.authorization = `Bearer ${input.token}`;
  }
  if (input.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  let response: Response;
  try {
    response = await fetch(`${input.origin}${input.path}`, {
      method: input.method,
      headers,
      ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw {
      code: `EXTERNAL_SESSION_${op}_FAILED`,
      message: `无法连接 daemon（${input.origin}）：${message}`,
    };
  }
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (response.status < 200 || response.status >= 300) {
    const reason = extractReason(body);
    throw {
      code: `EXTERNAL_SESSION_${op}_FAILED`,
      message: reason
        ? `外部会话${OP_LABELS[op]}失败（HTTP ${response.status}）：${reason}`
        : `外部会话${OP_LABELS[op]}失败（HTTP ${response.status}）`,
    };
  }
  return body as T;
}

function singleResultSchema<T>(): OutputSchema<T> {
  return {
    idField: () => "",
    columns: [],
    renderHuman: (result) => JSON.stringify(result.data, null, 2),
  };
}

/** 必填数值解析：非有限数抛 EXTERNAL_SESSION_INVALID_ARGS。 */
function requireNumber(value: unknown, flag: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw { code: "EXTERNAL_SESSION_INVALID_ARGS", message: `${flag} 必须为合法数字` };
  }
  return parsed;
}

function requireString(value: unknown, flag: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw { code: "EXTERNAL_SESSION_INVALID_ARGS", message: `${flag} 必填` };
  }
  return value;
}

interface AttachResult {
  binding: unknown;
}

export async function runExternalSessionAttach(
  options: ExternalSessionOptions,
): Promise<SingleResult<AttachResult>> {
  const pid = requireNumber(options.pid, "--pid");
  const startTime = requireNumber(options.startTime, "--start-time");
  const executable = requireString(options.executable, "--executable");
  const host = getDaemonHost({ target: options.daemonTarget });
  const origin = resolveDaemonHttpOrigin(host);
  const token = resolveDaemonPassword(host);
  const binding = await callDaemonTerminal<{ binding: unknown }>("ATTACH", {
    origin,
    path: "/api/terminal/attach",
    method: "POST",
    token,
    body: {
      identity: { pid, startTime, executable },
      exclusiveLease: options.exclusive === true,
      requireIsolation: options.requireIsolation === true,
      ...(options.maxCursor === undefined
        ? {}
        : { maxCursor: requireNumber(options.maxCursor, "--max-cursor") }),
      ...(options.leaseTtlMs === undefined
        ? {}
        : { leaseTtlMs: requireNumber(options.leaseTtlMs, "--lease-ttl-ms") }),
    },
  });
  return {
    type: "single" as const,
    data: { binding: binding.binding },
    schema: singleResultSchema<AttachResult>(),
  };
}

interface SendResult {
  binding: unknown;
}

export async function runExternalSessionSend(
  options: ExternalSessionOptions,
): Promise<SingleResult<SendResult>> {
  const bindingId = requireString(options.binding, "--binding");
  const input = requireString(options.input, "--input");
  const generation = requireNumber(options.generation, "--generation");
  const cursor = requireNumber(options.cursor, "--cursor");
  const snapshotPid = requireNumber(options.snapshotPid, "--snapshot-pid");
  const snapshotStartTime = requireNumber(options.snapshotStartTime, "--snapshot-start-time");
  const snapshotExecutable = requireString(options.snapshotExecutable, "--snapshot-executable");
  const host = getDaemonHost({ target: options.daemonTarget });
  const origin = resolveDaemonHttpOrigin(host);
  const token = resolveDaemonPassword(host);
  const binding = await callDaemonTerminal<{ binding: unknown }>("SEND", {
    origin,
    path: "/api/terminal/send",
    method: "POST",
    token,
    // input 仅进入请求 body，不进日志/错误信息。
    body: {
      bindingId,
      input,
      expectedGeneration: generation,
      expectedCursor: cursor,
      snapshot: { pid: snapshotPid, startTime: snapshotStartTime, executable: snapshotExecutable },
    },
  });
  return {
    type: "single" as const,
    data: { binding: binding.binding },
    schema: singleResultSchema<SendResult>(),
  };
}

interface DetachResult {
  detached: boolean;
}

export async function runExternalSessionDetach(
  options: ExternalSessionOptions,
): Promise<SingleResult<DetachResult>> {
  const bindingId = requireString(options.binding, "--binding");
  const host = getDaemonHost({ target: options.daemonTarget });
  const origin = resolveDaemonHttpOrigin(host);
  const token = resolveDaemonPassword(host);
  const result = await callDaemonTerminal<{ detached: boolean }>("DETACH", {
    origin,
    path: "/api/terminal/detach",
    method: "POST",
    token,
    body: { bindingId },
  });
  return {
    type: "single" as const,
    data: { detached: result.detached },
    schema: singleResultSchema<DetachResult>(),
  };
}

interface ListBindingsResult {
  bindings: unknown[];
}

export async function runExternalSessionListBindings(
  options: ExternalSessionOptions,
): Promise<SingleResult<ListBindingsResult>> {
  const host = getDaemonHost({ target: options.daemonTarget });
  const origin = resolveDaemonHttpOrigin(host);
  const token = resolveDaemonPassword(host);
  const result = await callDaemonTerminal<{ bindings: unknown[] }>("LIST_BINDINGS", {
    origin,
    path: "/api/terminal/list",
    method: "GET",
    token,
  });
  return {
    type: "single" as const,
    data: { bindings: result.bindings },
    schema: singleResultSchema<ListBindingsResult>(),
  };
}

interface DiscoverResult {
  sessions: unknown[];
  processes: unknown[];
}

export async function runExternalSessionDiscover(
  options: ExternalSessionOptions,
): Promise<SingleResult<DiscoverResult>> {
  const host = getDaemonHost({ target: options.daemonTarget });
  const origin = resolveDaemonHttpOrigin(host);
  const token = resolveDaemonPassword(host);
  const result = await callDaemonTerminal<{ sessions: unknown[]; processes: unknown[] }>(
    "DISCOVER",
    {
      origin,
      path: "/api/terminal/discover",
      method: "GET",
      token,
    },
  );
  return {
    type: "single" as const,
    data: { sessions: result.sessions, processes: result.processes },
    schema: singleResultSchema<DiscoverResult>(),
  };
}

/** `external-session list` 子命令；discovery 为纯 OS 枚举，无需 daemon。 */
export function createExternalSessionCommand(): Command {
  const command = new Command("external-session").description("外部原生会话实时接管（B15）");
  addJsonOption(
    command.command("list").description("枚举可接管的外部原生会话（discovery）"),
  ).action(withOutput((_opts: ExternalSessionOptions, _cmd: Command) => runExternalSessionList()));

  addJsonAndHost(
    command.command("attach").description("接管一个外部原生会话（经 daemon HTTP route）"),
  )
    .requiredOption("--pid <number>", "目标进程 PID")
    .requiredOption("--start-time <number>", "目标进程启动时间戳（毫秒）")
    .requiredOption("--executable <string>", "目标进程可执行名")
    .option("--exclusive", "请求独占租约")
    .option("--require-isolation", "要求进程隔离")
    .option("--max-cursor <number>", "最大光标上限")
    .option("--lease-ttl-ms <number>", "租约 TTL（毫秒）")
    .action(
      withOutput((opts: ExternalSessionOptions, _cmd: Command) => runExternalSessionAttach(opts)),
    );

  addJsonAndHost(
    command.command("send").description("向已接管会话写入输入（经 daemon HTTP route）"),
  )
    .requiredOption("--binding <id>", "绑定 ID")
    .requiredOption("--input <text>", "要写入的输入文本")
    .requiredOption("--generation <number>", "期望代数")
    .requiredOption("--cursor <number>", "期望光标")
    .requiredOption("--snapshot-pid <number>", "快照进程 PID（重核身份）")
    .requiredOption("--snapshot-start-time <number>", "快照进程启动时间戳（毫秒）")
    .requiredOption("--snapshot-executable <string>", "快照进程可执行名")
    .action(
      withOutput((opts: ExternalSessionOptions, _cmd: Command) => runExternalSessionSend(opts)),
    );

  addJsonAndHost(command.command("detach").description("释放外部会话绑定（经 daemon HTTP route）"))
    .requiredOption("--binding <id>", "绑定 ID")
    .action(
      withOutput((opts: ExternalSessionOptions, _cmd: Command) => runExternalSessionDetach(opts)),
    );

  addJsonAndHost(
    command.command("list-bindings").description("列出 daemon 当前外部会话绑定"),
  ).action(
    withOutput((opts: ExternalSessionOptions, _cmd: Command) =>
      runExternalSessionListBindings(opts),
    ),
  );

  addJsonAndHost(command.command("discover").description("经 daemon 枚举外部原生会话")).action(
    withOutput((opts: ExternalSessionOptions, _cmd: Command) => runExternalSessionDiscover(opts)),
  );

  return command;
}

function addJsonAndHost<T extends Command>(cmd: T): T {
  return addDaemonHostOption(addJsonOption(cmd));
}
