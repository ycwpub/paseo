import { execFile } from "node:child_process";
import type { BytedcliLarkAuthStatus } from "@getpaseo/protocol/messages";
import { findExecutable } from "../executable-resolution/executable-resolution.js";

const STATUS_TIMEOUT_MS = 10_000;
const LOGIN_TIMEOUT_MS = 30_000;
const VERIFY_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

export interface BytedcliLarkAuthStartResult extends BytedcliLarkAuthStatus {
  authorizationUrl: string | null;
}

export interface BytedcliLarkAuthCommandOptions {
  timeoutMs: number;
  maxBufferBytes: number;
  env: NodeJS.ProcessEnv;
}

export interface BytedcliLarkAuthCommandRunner {
  (
    file: string,
    args: readonly string[],
    options: BytedcliLarkAuthCommandOptions,
  ): Promise<{ stdout: string; stderr: string }>;
}

export interface BytedcliLarkAuthServiceOptions {
  findExecutable?: (name: string) => Promise<string | null>;
  runCommand?: BytedcliLarkAuthCommandRunner;
  env?: NodeJS.ProcessEnv;
}

const defaultCommandRunner: BytedcliLarkAuthCommandRunner = (file, args, options) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      {
        encoding: "utf8",
        timeout: options.timeoutMs,
        maxBuffer: options.maxBufferBytes,
        env: options.env,
      },
      (error, stdout, stderr) => {
        if (error) {
          const commandError = error as Error & { stdout?: string; stderr?: string };
          commandError.stdout = stdout;
          commandError.stderr = stderr;
          reject(commandError);
          return;
        }
        resolve({ stdout, stderr });
      },
    );
  });

function createCommandEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...source,
    BYTEDCLI_NO_AUTO_UPGRADE: "1",
  };
  for (const key of [
    "LARKSUITE_CLI_USER_ACCESS_TOKEN",
    "LARKSUITE_CLI_APP_ID",
    "LARKSUITE_CLI_BRAND",
    "LARKSUITE_CLI_APP_SECRET",
    "LARKSUITE_CLI_TENANT_ACCESS_TOKEN",
    "LARK_CLI_APP_ID",
    "LARK_CLI_APP_SECRET",
    "FEISHU_BOT_APP_ID",
    "FEISHU_BOT_APP_SECRET",
  ])
    delete env[key];
  return env;
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function parseJsonValues(raw: string): unknown[] {
  const direct = parseJson(raw.trim());
  if (direct !== null) return [direct];
  return raw
    .split(/\r?\n/u)
    .map((line) => parseJson(line.trim()))
    .filter((value) => value !== null);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function walkValues(value: unknown, path: string[] = []): Array<{ path: string; value: unknown }> {
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) => walkValues(entry, [...path, String(index)]));
  }
  const record = asRecord(value);
  if (!record) return [{ path: path.join("."), value }];
  return Object.entries(record).flatMap(([key, entry]) => walkValues(entry, [...path, key]));
}

function findString(values: unknown[], pattern: RegExp): string | null {
  for (const value of values) {
    for (const entry of walkValues(value)) {
      if (pattern.test(entry.path) && typeof entry.value === "string" && entry.value.trim()) {
        return entry.value.trim();
      }
    }
  }
  return null;
}

function normalizeAuthorizationUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function commandErrorParts(error: unknown): string[] {
  const candidate = error as Error & { stdout?: unknown; stderr?: unknown };
  return [candidate.stdout, candidate.stderr].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
}

function safeCommandError(error: unknown, fallback: string): Error {
  const candidate = error as Error | undefined;
  const message = candidate?.message?.trim();
  return new Error(message && !/token|device[_ -]?code/iu.test(message) ? message : fallback);
}

export class BytedcliLarkAuthService {
  private readonly resolveExecutable: (name: string) => Promise<string | null>;
  private readonly runCommand: BytedcliLarkAuthCommandRunner;
  private readonly env: NodeJS.ProcessEnv;
  private pendingCompletionToken: string | null = null;

  constructor(options: BytedcliLarkAuthServiceOptions = {}) {
    this.resolveExecutable = options.findExecutable ?? findExecutable;
    this.runCommand = options.runCommand ?? defaultCommandRunner;
    this.env = createCommandEnvironment(options.env ?? process.env);
  }

  async getStatus(): Promise<BytedcliLarkAuthStatus> {
    const executable = await this.resolveExecutable("bytedcli");
    if (!executable) {
      this.pendingCompletionToken = null;
      return {
        installed: false,
        loggedIn: false,
        state: "not_installed",
        message: "未安装 bytedcli",
        userName: null,
      };
    }
    try {
      const result = await this.execute(executable, ["lark", "auth", "status", "--json"], {
        timeoutMs: STATUS_TIMEOUT_MS,
      });
      return this.parseStatus([result.stdout, result.stderr]);
    } catch (error) {
      const parts = commandErrorParts(error);
      if (parts.length > 0) {
        const parsed = this.parseStatus(parts);
        if (parsed.state !== "error") return parsed;
      }
      return {
        installed: true,
        loggedIn: false,
        state: "error",
        message: "无法检查 bytedcli 飞书登录状态",
        userName: null,
      };
    }
  }

  async startAuthorization(): Promise<BytedcliLarkAuthStartResult> {
    const executable = await this.resolveExecutable("bytedcli");
    if (!executable) {
      return {
        installed: false,
        loggedIn: false,
        state: "not_installed",
        message: "未安装 bytedcli",
        userName: null,
        authorizationUrl: null,
      };
    }
    this.pendingCompletionToken = null;
    try {
      const result = await this.execute(
        executable,
        ["lark", "auth", "login", "--recommend", "--no-wait", "--json"],
        { timeoutMs: LOGIN_TIMEOUT_MS },
      );
      const values = [...parseJsonValues(result.stdout), ...parseJsonValues(result.stderr)];
      const authorizationUrl = normalizeAuthorizationUrl(
        findString(
          values,
          /(^|\.)(verification_url|verificationUrl|verification_uri_complete|verificationUriComplete|authorization_url|authorizationUrl|login_url|loginUrl|preferred_url|preferredUrl)$/u,
        ),
      );
      this.pendingCompletionToken = findString(
        values,
        /(^|\.)(device_code|deviceCode|complete_token|completeToken)$/u,
      );
      if (!authorizationUrl) {
        const status = this.parseStatus([result.stdout, result.stderr]);
        if (status.loggedIn) return { ...status, authorizationUrl: null };
        throw new Error("bytedcli 未返回飞书授权链接");
      }
      return {
        installed: true,
        loggedIn: false,
        state: "needs_authorization",
        message: "请打开授权链接完成 bytedcli 飞书登录",
        userName: null,
        authorizationUrl,
      };
    } catch (error) {
      this.pendingCompletionToken = null;
      throw safeCommandError(error, "无法启动 bytedcli 飞书登录");
    }
  }

  async verifyAuthorization(): Promise<BytedcliLarkAuthStatus> {
    const executable = await this.resolveExecutable("bytedcli");
    if (!executable) return this.getStatus();
    const completionToken = this.pendingCompletionToken;
    if (completionToken) {
      try {
        await this.execute(
          executable,
          ["lark", "auth", "login", "--device-code", completionToken, "--json"],
          { timeoutMs: VERIFY_TIMEOUT_MS },
        );
        this.pendingCompletionToken = null;
      } catch (error) {
        throw safeCommandError(error, "bytedcli 飞书授权尚未完成，请完成授权后重试");
      }
    }
    return this.getStatus();
  }

  private async execute(
    executable: string,
    args: readonly string[],
    options: { timeoutMs: number },
  ): Promise<{ stdout: string; stderr: string }> {
    return this.runCommand(executable, args, {
      timeoutMs: options.timeoutMs,
      maxBufferBytes: MAX_OUTPUT_BYTES,
      env: this.env,
    });
  }

  private parseStatus(rawParts: readonly string[]): BytedcliLarkAuthStatus {
    const values = rawParts.flatMap(parseJsonValues);
    const statusValue = values.find((value) => {
      const identities = asRecord(asRecord(value)?.["identities"]);
      return asRecord(identities?.["user"]) !== null;
    });
    const user = asRecord(asRecord(asRecord(statusValue)?.["identities"])?.["user"]);
    if (!user) {
      return {
        installed: true,
        loggedIn: false,
        state: "error",
        message: "bytedcli 未返回飞书用户登录状态",
        userName: null,
      };
    }
    const available = user["available"] === true;
    const status = typeof user["status"] === "string" ? user["status"] : "";
    const userName = typeof user["userName"] === "string" ? user["userName"].trim() || null : null;
    if (available) {
      return {
        installed: true,
        loggedIn: true,
        state: "ready",
        message:
          status === "needs_refresh"
            ? "User identity: needs refresh (will auto-refresh on next user API call)"
            : "bytedcli 飞书用户身份已登录",
        userName,
      };
    }
    return {
      installed: true,
      loggedIn: false,
      state: "needs_authorization",
      message:
        typeof user["message"] === "string" && user["message"].trim()
          ? user["message"].trim()
          : "bytedcli 飞书用户身份未登录",
      userName,
    };
  }
}
