import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ModelSourceConfig } from "@getpaseo/protocol/model-sources";

const execFileAsync = promisify(execFile);

export const MODEL_SOURCE_DEFAULT_TIMEOUT_MS = 10_000;
export const MODEL_SOURCE_MAX_RESPONSE_BYTES = 1024 * 1024;
const FERRY_TOKEN_HEADER = "x-ferry-token";

export interface FetchModelSourceOptions {
  timeoutMs?: number;
  maxBytes?: number;
  env?: Record<string, string | undefined>;
  /** Resolves the local Ferry daemon token without persisting it to config. */
  loadFerryToken?: () => Promise<string | undefined>;
}

function expandEnvTemplate(value: string, env: Record<string, string | undefined>): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => {
    const resolved = env[name];
    if (resolved === undefined) {
      throw new Error(`Model source header environment variable "${name}" is not set`);
    }
    return resolved;
  });
}

export async function loadFerryDaemonToken(): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("ferry", ["status", "--json"], {
      timeout: MODEL_SOURCE_DEFAULT_TIMEOUT_MS,
    });
    const parsed = JSON.parse(stdout) as {
      daemon?: { runtime?: { token?: unknown } };
    };
    const token = parsed?.daemon?.runtime?.token;
    return typeof token === "string" && token.trim() ? token : undefined;
  } catch {
    return undefined;
  }
}

function resolveHeaders(
  source: ModelSourceConfig,
  env: Record<string, string | undefined>,
  token: string | undefined,
): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(source.headers ?? {})) {
    headers[name] = expandEnvTemplate(value, env);
  }
  if (source.format === "ferry" && token) {
    const hasToken = Object.keys(headers).some((name) => name.toLowerCase() === FERRY_TOKEN_HEADER);
    if (!hasToken) headers[FERRY_TOKEN_HEADER] = token;
  }
  return headers;
}

async function readLimitedText(response: Response, maxBytes: number): Promise<string> {
  const body = response.body;
  if (!body) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error(`Model source response exceeded ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  const buffer = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
  return buffer.toString("utf8");
}

export async function fetchModelSourcePayload(
  source: ModelSourceConfig,
  options: FetchModelSourceOptions = {},
): Promise<unknown> {
  let url: URL;
  try {
    url = new URL(source.url);
  } catch {
    throw new Error("Model source URL is invalid");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Model source URL must use http or https");
  }

  const env = options.env ?? process.env;
  let token: string | undefined;
  if (source.format === "ferry") {
    const hasConfiguredToken = Object.keys(source.headers ?? {}).some(
      (name) => name.toLowerCase() === FERRY_TOKEN_HEADER,
    );
    if (!hasConfiguredToken) {
      token = await (options.loadFerryToken ?? loadFerryDaemonToken)();
    }
  }
  const headers = resolveHeaders(source, env, token);

  const timeoutMs = options.timeoutMs ?? MODEL_SOURCE_DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MODEL_SOURCE_MAX_RESPONSE_BYTES;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  timeout.unref?.();
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { accept: "application/json", ...headers },
      signal: controller.signal,
      redirect: "follow",
    });
    if (!response.ok) {
      throw new Error(`Model source responded with HTTP ${response.status}`);
    }
    const text = await readLimitedText(response, maxBytes);
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new Error("Model source returned invalid JSON");
    }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`Model source request timed out after ${timeoutMs}ms`, { cause: error });
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
