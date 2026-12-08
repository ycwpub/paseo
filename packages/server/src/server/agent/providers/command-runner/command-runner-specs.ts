/**
 * command-runner 通用适配器的纯数据规格表。
 *
 * 定义 3 个「每轮 spawn 子进程捕获 stdout/NDJSON」的本地 runner 规格：
 * mir（native-rpc，exec stdout）、mojo（stream-json）、dsh（native-rpc，NDJSON JSON-RPC）。
 *
 * buildArgs 只负责派生「不含 prompt」的启动参数序列（base/resume/model/tools），
 * prompt 的注入形态由 promptFlag 决定：有 promptFlag（如 mir 的 `-p`）时 prompt 以
 * `[flag, prompt]` 拼在参数最前；无 promptFlag（mojo/dsh）时 prompt 作为最后一个
 * 位置参数追加。二进制可执行名、resume/model/tools/cancel 语义以
 * `docs/superpowers/specs/2026-12-02-botmux-native-http-providers.md` 与
 * botmux 参考实现（src/mir-runner.ts、src/adapters/backend/mojo-backend.ts、
 * src/adapters/cli/dsh.ts）为准。
 */

/** dsh 的默认 profile 名，与 botmux 的 DEFAULT_DSH_PROFILE 一致。 */
const DEFAULT_DSH_PROFILE = "botmux";

/** buildArgs 的输入：可选 resume 会话句柄与可选模型。 */
export interface CommandRunnerBuildArgsInput {
  resumeId?: string;
  model?: string;
}

/** parseOutput 的纯函数签名：把一段（可能含多行）原始输出抽取为文本片段。 */
export type CommandRunnerParseOutput = (chunk: string) => string[];

/**
 * 单个 command-runner provider 的规格。
 *
 * - `buildArgs`：派生「不含 prompt」的启动参数序列。
 * - `promptFlag`：prompt 经该 flag 注入 spawn args（如 mir 的 `-p <prompt>`），
 *   且位于参数最前；缺省时 prompt 作为最后一个位置参数追加。
 * - `resume` / `resumeArg`：是否支持经 CLI 续接，以及如何把原生会话 id 拼入参数。
 * - `modelFlag`：用户显式配置 model 时透传的 flag（如 `--model`）。
 * - `parseOutput`：输出解析器（plain vs ndjson），纯函数、失败行跳过不阻断；服务流式
 *   timeline，全量抽取是正确的。
 * - `reduceFinal`：final reducer，与流式 `parseOutput` 分离，只作用于最终回答。输入为
 *   完整原始累积输出（raw stdout，未经 parseOutput 展平），返回最终回答；缺省
 *   （undefined）时最终回答原样返回累积文本（mir 即此形态）。
 */
export interface CommandRunnerProviderSpec {
  id: string;
  executable: string;
  buildArgs(input?: CommandRunnerBuildArgsInput): string[];
  promptFlag?: string;
  resume?: boolean;
  resumeArg?(id: string): string[];
  modelFlag?: string;
  parseOutput(chunk: string): string[];
  reduceFinal?(rawOutput: string): string;
}

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);

/** 与 terminal-tui 内部同款的最小 ANSI 剥离正则（纯函数可单测）。 */
const ANSI_SEQUENCE_PATTERN = new RegExp(
  `${ESC}(?:[@-Z\\\\-_]|\\[[0-?]*[ -/]*[@-~]|\\].*?(?:${BEL}|${ESC}\\\\))`,
  "g",
);

function stripAnsiSequences(input: string): string {
  return input.replace(ANSI_SEQUENCE_PATTERN, "");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptySegments(values: Array<string | undefined>): string[] {
  const out: string[] = [];
  for (const value of values) {
    if (typeof value === "string" && value.length > 0) {
      out.push(value);
    }
  }
  return out;
}

/** 纯文本输出：剥离 ANSI、归一化换行、按行切分并过滤空行。 */
function parsePlainText(chunk: string): string[] {
  return stripAnsiSequences(chunk)
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0);
}

/** 通用 NDJSON 行解析：逐行 JSON.parse，抽文本字段，失败行跳过（不阻断）。 */
function parseNdjsonLines(
  chunk: string,
  extractText: (record: Record<string, unknown>) => string[],
): string[] {
  const segments: string[] = [];
  for (const rawLine of chunk.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0) {
      continue;
    }
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      // 非法 JSON 行跳过，不阻断（真实流里可能是被切半或噪声行）。
      continue;
    }
    if (!isRecord(record)) {
      continue;
    }
    segments.push(...extractText(record));
  }
  return segments;
}

/** mojo stream-json：抽取 text_delta/text 的 `text` 与 result 的 `result` 文本字段。 */
function extractMojoText(record: Record<string, unknown>): string[] {
  const type = record["type"];
  if (type === "text_delta" || type === "text") {
    return nonEmptySegments([typeof record["text"] === "string" ? record["text"] : undefined]);
  }
  if (type === "result") {
    return nonEmptySegments([typeof record["result"] === "string" ? record["result"] : undefined]);
  }
  return [];
}

/** dsh JSON-RPC：抽取 session.event → assistant/message 内容块里的 text 字段。 */
function extractDshText(record: Record<string, unknown>): string[] {
  if (record["method"] !== "session.event" || !isRecord(record["params"])) {
    return [];
  }
  const event = record["params"]["event"];
  if (!isRecord(event) || event["type"] !== "assistant/message" || !isRecord(event["data"])) {
    return [];
  }
  const message = event["data"]["message"];
  if (!isRecord(message) || !Array.isArray(message["content"])) {
    return [];
  }
  const texts: string[] = [];
  for (const block of message["content"]) {
    if (isRecord(block) && block["type"] === "text" && typeof block["text"] === "string") {
      texts.push(block["text"]);
    }
  }
  return texts;
}

/**
 * mojo final reducer：最终回答为最后一个 `result` 事件的 `result` 字段，中间的
 * `text`/`text_delta` 不算 final；无 `result` 时以全量 text 兜底（保持现状累积语义）。
 * 依据 botmux `mojo-backend.ts` 的事件契约：`{type:"result", status, result, ...}`，
 * `result` 是 string，见 `handleResult`（仅无 text 流时补发 `ev.result`，但不改
 * 「result 即轮次边界」的语义）。
 */
function reduceMojoFinal(rawOutput: string): string {
  let lastResult: string | undefined;
  for (const rawLine of rawOutput.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0) {
      continue;
    }
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(record)) {
      continue;
    }
    if (record["type"] === "result" && typeof record["result"] === "string") {
      lastResult = record["result"];
    }
  }
  if (lastResult !== undefined) {
    return lastResult.trim();
  }
  // 兜底：无 result 记录时退回全量 text（text/text_delta）拼接，保持现状语义。
  return parseNdjsonLines(rawOutput, extractMojoText).join("\n").trim();
}

/**
 * dsh final reducer：最终回答为最后一条 `assistant/message`，其多个 text block 无分隔
 * 拼接（不是全部 assistant/message 累积，也不是用换行分隔 block）。依据 botmux
 * `dsh-runner.ts` 的 `handleSessionEvent`：每步一条 assistant/message，最终回答是最后
 * 一条的 text，`textBuffer = parts.join('')`（替换而非追加）。
 */
function reduceDshFinal(rawOutput: string): string {
  let lastText = "";
  for (const rawLine of rawOutput.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0) {
      continue;
    }
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(record)) {
      continue;
    }
    if (record["method"] !== "session.event" || !isRecord(record["params"])) {
      continue;
    }
    const event = record["params"]["event"];
    if (!isRecord(event) || event["type"] !== "assistant/message" || !isRecord(event["data"])) {
      continue;
    }
    const message = event["data"]["message"];
    if (!isRecord(message) || !Array.isArray(message["content"])) {
      continue;
    }
    const parts: string[] = [];
    for (const block of message["content"]) {
      if (isRecord(block) && block["type"] === "text" && typeof block["text"] === "string") {
        parts.push(block["text"]);
      }
    }
    lastText = parts.join("");
  }
  return lastText.trim();
}

/** mir：`mircli -p <prompt> --output-format text --session-id <id> -y`。 */
function buildMirArgs(input: CommandRunnerBuildArgsInput = {}): string[] {
  const args = ["--output-format", "text"];
  if (input.resumeId) {
    args.push("--session-id", input.resumeId);
  }
  args.push("-y");
  return args;
}

/** mojo：`mojo -p --output-format stream-json --include-partial [-r <sid>] [--model <model>]`。 */
function buildMojoArgs(input: CommandRunnerBuildArgsInput = {}): string[] {
  const args = ["-p", "--output-format", "stream-json", "--include-partial"];
  if (input.resumeId) {
    args.push("-r", input.resumeId);
  }
  if (input.model) {
    args.push("--model", input.model);
  }
  return args;
}

/** dsh：`dsh --profile <profile> [--model <model>]`。 */
function buildDshArgs(input: CommandRunnerBuildArgsInput = {}): string[] {
  const args = ["--profile", DEFAULT_DSH_PROFILE];
  if (input.model) {
    args.push("--model", input.model);
  }
  return args;
}

/** 3 个 command-runner ID 的规格表，与 SPEC 表逐 ID 对应。 */
export const COMMAND_RUNNER_PROVIDER_SPECS: readonly CommandRunnerProviderSpec[] = [
  {
    id: "mir",
    executable: "mircli",
    promptFlag: "-p",
    resume: true,
    resumeArg: (id) => ["--session-id", id],
    // model 无、cancel 无（coverage 口径），interrupt 仅 kill 子进程。
    buildArgs: buildMirArgs,
    parseOutput: parsePlainText,
  },
  {
    id: "mojo",
    executable: "mojo",
    resume: true,
    resumeArg: (id) => ["-r", id],
    modelFlag: "--model",
    buildArgs: buildMojoArgs,
    parseOutput: (chunk) => parseNdjsonLines(chunk, extractMojoText),
    reduceFinal: reduceMojoFinal,
  },
  {
    id: "dsh",
    executable: "dsh",
    modelFlag: "--model",
    // resume 无（每次新 session），questions/usage 不解析。
    buildArgs: buildDshArgs,
    parseOutput: (chunk) => parseNdjsonLines(chunk, extractDshText),
    reduceFinal: reduceDshFinal,
  },
];

/** 3 个 command-runner ID 的集合，供 provider-registry 分支判断与默认不注册口径使用。 */
export const COMMAND_RUNNER_PROVIDER_IDS: ReadonlySet<string> = new Set(
  COMMAND_RUNNER_PROVIDER_SPECS.map((spec) => spec.id),
);

/** 按 provider id 查规格；未命中返回 undefined。 */
export function getCommandRunnerProviderSpec(id: string): CommandRunnerProviderSpec | undefined {
  return COMMAND_RUNNER_PROVIDER_SPECS.find((spec) => spec.id === id);
}

/** 供单测直接复用的纯函数导出（buildArgs 语义不变的前提下便于逐 ID 断言）。 */
export const COMMAND_RUNNER_PARSE = {
  plain: parsePlainText,
  mojo: (chunk: string): string[] => parseNdjsonLines(chunk, extractMojoText),
  dsh: (chunk: string): string[] => parseNdjsonLines(chunk, extractDshText),
};

/** 供单测直接复用的 final reducer 纯函数导出（mir 缺省原样，无对应导出）。 */
export const COMMAND_RUNNER_REDUCE_FINAL = {
  mojo: reduceMojoFinal,
  dsh: reduceDshFinal,
};
