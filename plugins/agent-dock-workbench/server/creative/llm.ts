import type { Endpoint, AssistInput, AssistResult } from "../../shared/creative.js";
import { formatAssistContext } from "./assist-context.js";
export { formatAssistContext } from "./assist-context.js";

export function normalizeUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("LLM_INVALID_URL");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error("LLM_INVALID_URL");
  return url.toString().replace(/\/+$/, "");
}
export function requestUrl(endpoint: Pick<Endpoint, "baseUrl" | "format">): string {
  const base = normalizeUrl(endpoint.baseUrl);
  const suffix = {
    "openai-chat": "/chat/completions",
    "openai-responses": "/responses",
    "anthropic-messages": "/messages",
  }[endpoint.format];
  if (base.endsWith(suffix)) return base;
  return `${base}${/\/v\d+(?:beta)?$/.test(base) ? "" : "/v1"}${suffix}`;
}
export interface TextInput {
  prompt: string;
  systemPrompt?: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}
export interface TextResult {
  text: string;
  model: string;
  truncated: boolean;
}
type Json = Record<string, unknown>;
const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
const items = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const MAX_BYTES = 2 * 1024 * 1024;
function contentText(value: unknown): string {
  if (typeof value === "string") return value;
  return items(value)
    .map((entry) => {
      const item = record(entry);
      return typeof item.text === "string" ? item.text : "";
    })
    .join("");
}
interface Decoded {
  text: string;
  terminal: boolean;
  truncated: boolean;
}
function chat(payload: Json, streaming: boolean): Decoded {
  const choice = record(items(payload.choices)[0]);
  return {
    text: contentText(record(streaming ? choice.delta : choice.message).content),
    terminal: Boolean(choice.finish_reason),
    truncated: choice.finish_reason === "length",
  };
}
function responses(payload: Json, streaming: boolean): Decoded {
  const data = record(payload.response ?? payload);
  let text = "";
  if (
    streaming &&
    payload.type === "response.output_text.delta" &&
    typeof payload.delta === "string"
  )
    text = payload.delta;
  if (!streaming)
    text =
      typeof payload.output_text === "string"
        ? payload.output_text
        : items(payload.output)
            .flatMap((value) => items(record(value).content))
            .filter((value) => record(value).type === "output_text")
            .map((value) => contentText(record(value).text))
            .join("");
  return {
    text,
    terminal:
      payload.type === "response.completed" ||
      payload.type === "response.incomplete" ||
      data.status === "completed" ||
      data.status === "incomplete",
    truncated:
      data.status === "incomplete" ||
      record(data.incomplete_details).reason === "max_output_tokens",
  };
}
function anthropic(payload: Json, streaming: boolean): Decoded {
  const delta = record(payload.delta),
    reason = delta.stop_reason ?? payload.stop_reason;
  let text = "";
  if (streaming && payload.type === "content_block_delta" && delta.type === "text_delta")
    text = contentText(delta.text);
  if (!streaming)
    text = items(payload.content)
      .filter((value) => record(value).type === "text")
      .map((value) => contentText(record(value).text))
      .join("");
  return {
    text,
    terminal: payload.type === "message_stop" || (!streaming && Boolean(reason)),
    truncated: reason === "max_tokens",
  };
}
class TextStream {
  text = "";
  terminal = false;
  truncated = false;
  constructor(
    private readonly endpoint: Endpoint,
    private readonly onDelta?: (text: string) => void | Promise<void>,
  ) {}
  async consume(payload: Json, streaming: boolean) {
    if (payload.error || payload.type === "error" || payload.type === "response.failed")
      throw new Error("LLM_UPSTREAM_ERROR");
    const decoded = {
      "openai-chat": chat,
      "openai-responses": responses,
      "anthropic-messages": anthropic,
    }[this.endpoint.format](payload, streaming);
    this.terminal ||= decoded.terminal;
    this.truncated ||= decoded.truncated;
    this.text += decoded.text;
    if (this.text.length > MAX_BYTES) throw new Error("LLM_REPLY_LIMIT");
    if (decoded.text) await this.onDelta?.(decoded.text);
  }
}
function parseJson(text: string, code: string): Json {
  try {
    return record(JSON.parse(text));
  } catch {
    throw new Error(code);
  }
}
async function boundedJson(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<Json> {
  const decoder = new TextDecoder();
  let text = "",
    bytes = 0;
  while (true) {
    const next = await reader.read();
    bytes += next.value?.length ?? 0;
    if (bytes > MAX_BYTES) throw new Error("LLM_REPLY_LIMIT");
    text += decoder.decode(next.value, { stream: !next.done });
    if (next.done) return parseJson(text, "LLM_INVALID_JSON");
  }
}
async function readSse(reader: ReadableStreamDefaultReader<Uint8Array>, state: TextStream) {
  const decoder = new TextDecoder();
  let buffer = "",
    data: string[] = [];
  const line = async (value: string) => {
    if (value) {
      if (value.startsWith("data:")) data.push(value.slice(5).replace(/^ /, ""));
      return;
    }
    if (!data.length) return;
    const joined = data.join("\n");
    data = [];
    if (joined === "[DONE]") {
      state.terminal = true;
      return;
    }
    await state.consume(parseJson(joined, "LLM_INVALID_SSE"), true);
  };
  while (!state.terminal) {
    const next = await reader.read();
    buffer += decoder.decode(next.value, { stream: !next.done });
    if (buffer.length + data.join("").length > MAX_BYTES) throw new Error("LLM_EVENT_LIMIT");
    let match: RegExpExecArray | null;
    while ((match = /\r\n|\n|\r(?!$)/.exec(buffer))) {
      const current = buffer.slice(0, match.index);
      buffer = buffer.slice(match.index + match[0].length);
      await line(current);
      if (state.terminal) break;
    }
    if (next.done) {
      if (buffer) await line(buffer.replace(/\r$/, ""));
      await line("");
      break;
    }
  }
  if (!state.terminal) throw new Error("LLM_STREAM_ABANDONED");
}
function requestBody(endpoint: Endpoint, input: TextInput): Json {
  const system = input.systemPrompt ?? endpoint.systemPrompt,
    maxTokens = input.maxTokens ?? endpoint.maxTokens;
  const common = {
    model: endpoint.model,
    stream: true,
    temperature: input.temperature ?? endpoint.temperature,
  };
  if (endpoint.format === "openai-chat")
    return {
      ...common,
      messages: [
        ...(system ? [{ role: "system", content: system }] : []),
        { role: "user", content: input.prompt },
      ],
      ...(maxTokens ? { max_tokens: maxTokens } : {}),
    };
  if (endpoint.format === "openai-responses")
    return {
      ...common,
      input: input.prompt,
      instructions: system,
      ...(maxTokens ? { max_output_tokens: maxTokens } : {}),
    };
  return {
    ...common,
    system,
    messages: [{ role: "user", content: input.prompt }],
    max_tokens: maxTokens ?? 4096,
  };
}
function requestHeaders(endpoint: Endpoint): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "text/event-stream",
  };
  if (endpoint.format === "anthropic-messages") {
    const bearer = endpoint.auth === "bearer";
    headers[bearer ? "authorization" : "x-api-key"] = bearer
      ? `Bearer ${endpoint.apiKey ?? ""}`
      : (endpoint.apiKey ?? "");
    headers["anthropic-version"] = "2023-06-01";
  } else headers.authorization = `Bearer ${endpoint.apiKey ?? ""}`;
  return headers;
}
function sanitizedFailure(error: unknown, timedOut: boolean, signal?: AbortSignal): Error {
  if (timedOut) return new Error("LLM_TIMEOUT");
  if (signal?.aborted) return new Error("LLM_ABORTED");
  if (error instanceof Error && /^LLM_[A-Z_]+$/.test(error.message)) return error;
  return new Error("LLM_NETWORK_ERROR");
}

export async function textRequest(
  endpoint: Endpoint,
  input: TextInput,
  signal?: AbortSignal,
  onDelta?: (text: string) => void | Promise<void>,
): Promise<TextResult> {
  const controller = new AbortController();
  let timedOut = false;
  const abort = () => controller.abort();
  if (signal?.aborted) throw new Error("LLM_ABORTED");
  signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(
    () => {
      timedOut = true;
      controller.abort();
    },
    input.timeoutMs ?? endpoint.timeoutMs ?? 90000,
  );
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await fetch(requestUrl(endpoint), {
      method: "POST",
      headers: requestHeaders(endpoint),
      body: JSON.stringify(requestBody(endpoint, input)),
      signal: controller.signal,
      redirect: "manual",
    });
    if (!response.ok) {
      await response.body?.cancel();
      const code = (
        {
          401: "LLM_UNAUTHORIZED",
          403: "LLM_FORBIDDEN",
          404: "LLM_ENDPOINT_NOT_FOUND",
          429: "LLM_RATE_LIMITED",
        } as Record<number, string>
      )[response.status];
      throw new Error(
        code ??
          (response.status >= 300 && response.status < 400
            ? "LLM_ENDPOINT_REDIRECT"
            : "LLM_UPSTREAM_ERROR"),
      );
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (!response.body) throw new Error("LLM_EMPTY_REPLY");
    reader = response.body.getReader();
    const state = new TextStream(endpoint, onDelta);
    if (contentType.includes("application/json")) {
      await state.consume(await boundedJson(reader), false);
    } else {
      if (!contentType.includes("text/event-stream")) throw new Error("LLM_ENDPOINT_NOT_SSE");
      await readSse(reader, state);
    }
    if (!state.text.trim()) throw new Error("LLM_EMPTY_REPLY");
    return { text: state.text, model: endpoint.model, truncated: state.truncated };
  } catch (error) {
    // Never attach upstream causes: they can include credentials and request bodies.
    throw sanitizedFailure(error, timedOut, signal);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    await reader?.cancel().catch(() => {});
  }
}

export function assistPrompt(input: AssistInput): TextInput {
  const actions: Partial<Record<NonNullable<AssistInput["action"]>, string>> = {
    concise: "大幅精简冗余。",
    structure: "结构化分点。",
  };
  const modes = {
    prompt_write: "起草可执行提示词，包含目标、范围、约束、验证和预期输出",
    prompt_optimize: "优化提示词并完整保留原意",
    message_polish: "润色聊天消息，保留斜杠命令、技术细节和原意",
    title_generate: `生成不超过${titleLength(input.context, 22)}字的精准中文标题`,
    description_polish: "起草或润色简短说明",
    regex_generate:
      '输出JSON对象 {"pattern":"JS正则","flags":"","explanation":"说明"}，禁止灾难回溯，不加围栏',
  };
  const placeholders = [...new Set(input.text.match(/\{\{[^{}\n]+\}\}/g) ?? [])];
  const draft =
    input.text.length > 6000
      ? `${input.text.slice(0, 4200)}\n[中段省略]\n${input.text.slice(-1800)}`
      : input.text;
  return {
    prompt: JSON.stringify({
      draft,
      instruction: input.instruction,
      action: input.action,
      context: formatAssistContext(input.context, input.text),
    }),
    systemPrompt: `你是中文文本编辑。${modes[input.mode]}。只输出最终可回填正文，无开场白、外层引号或围栏。不得编造事实、权限、地址。必须逐字保留占位符：${placeholders.join("、")}。${actions[input.action ?? "write"] ?? ""}`,
    temperature: 0.3,
    timeoutMs: input.timeoutMs,
  };
}
export async function assist(
  endpoint: Endpoint,
  input: AssistInput,
  signal?: AbortSignal,
  onDelta?: (text: string) => void | Promise<void>,
): Promise<AssistResult> {
  const result = await textRequest(endpoint, assistPrompt(input), signal, onDelta);
  let text = result.text.replace(/\r\n/g, "\n").trim();
  const fenced = text.match(/^```[\w-]*[ \t]*\n([\s\S]*?)\n```$/);
  if (fenced && !fenced[1]!.includes("\n```")) text = fenced[1]!.trim();
  text = text.replace(/^(?:好的[，,。\s]*|以下是[^\n：:]*[：:]\s*)/, "").trim();
  if (!text) throw new Error("LLM_EMPTY_REPLY");
  if (input.mode === "regex_generate") {
    return { ...result, text, ...regexOutput(text) };
  }
  for (const variable of input.text.match(/\{\{[^{}\n]+\}\}/g) ?? [])
    if (!text.includes(variable)) throw new Error("LLM_VARIABLE_LOST");
  if (input.mode === "title_generate")
    text = sanitizeTitle(text, Math.max(titleLength(input.context, 60), 32));
  return { ...result, text };
}
function regexOutput(text: string) {
  let pattern = "",
    flags = "",
    explanation = "";
  const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  try {
    const parsed = record(JSON.parse(json));
    if (typeof parsed.pattern === "string") pattern = parsed.pattern.trim();
    if (typeof parsed.flags === "string") flags = parsed.flags;
    if (typeof parsed.explanation === "string") explanation = parsed.explanation;
  } catch {
    /* Literal and plain-regex fallbacks below. */
  }
  if (!pattern)
    pattern = text
      .split("\n")[0]!
      .trim()
      .replace(/^`+|`+$/g, "");
  const literal = pattern.match(/^\/(.+)\/([a-z]*)$/i);
  if (literal) {
    pattern = literal[1]!;
    flags ||= literal[2]!;
  }
  flags = [...new Set([...flags].filter((flag) => "dgimsuvy".includes(flag)))].join("");
  if (!pattern || pattern.length > 2000) throw new Error("LLM_INVALID_REGEX");
  if (/\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]/.test(pattern))
    throw new Error("LLM_UNSAFE_REGEX");
  try {
    RegExp(pattern, flags);
  } catch {
    throw new Error("LLM_INVALID_REGEX");
  }
  return { pattern, flags, explanation };
}
function titleLength(context: AssistInput["context"], fallback: number): number {
  return typeof context?.maxChars === "number" &&
    Number.isFinite(context.maxChars) &&
    context.maxChars > 0
    ? Math.min(Math.floor(context.maxChars), 1000)
    : fallback;
}
export function sanitizeTitle(input: string, maxChars = 60): string {
  let text = input;
  text =
    text
      .split("\n")
      .map((line) => line.trim())
      .find(Boolean) ?? "";
  text = text
    .replace(/^#+\s*/, "")
    .replace(/^(?:[-*]|\d+[.)\]])\s+/, "")
    .replace(/^(?:标题|会话标题|名称)[：:]\s*/, "")
    .trim()
    .replace(/^\*\*([\s\S]+)\*\*$/, "$1");
  for (const [open, close] of [
    ['"', '"'],
    ["'", "'"],
    ["“", "”"],
    ["「", "」"],
    ["『", "』"],
    ["《", "》"],
    ["【", "】"],
  ])
    if (text.startsWith(open!) && text.endsWith(close!))
      text = text.slice(open!.length, -close!.length).trim();
  text = text
    .replace(/[。！？!?.]+$/, "")
    .replace(/\s+/g, " ")
    .slice(0, maxChars)
    .trim();
  return text;
}
