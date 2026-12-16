import { execFile } from "node:child_process";
import { resolve } from "node:path";
import {
  createBytedcliLoginProfile,
  type CliLoginCommandResult,
  type CliLoginProfile,
  type CliLoginProfileOperation,
  type CliLoginState,
} from "@getpaseo/protocol/tools/cli-login-profiles";
import { findExecutable } from "../../executable-resolution/executable-resolution.js";
import {
  readBytedcliPending,
  removeBytedcliPending,
  writeBytedcliPending,
  type BytedcliLoginPending,
} from "./bytedcli-login-pending.js";

const RUN_BUDGET_MS = 50_000;
const PENDING_TTL_MS = 10 * 60_000;
type Execute = (command: string, args: string[], timeout: number) => Promise<CliLoginCommandResult>;
interface RunnerOptions {
  execute?: Execute;
  now?: () => number;
}
const operations = new Map<string, Promise<unknown>>();

function serialized<T>(home: string, id: string, action: () => Promise<T>): Promise<T> {
  const key = `${resolve(home)}\0${id}`;
  const current = (operations.get(key) ?? Promise.resolve()).catch(() => undefined).then(action);
  operations.set(key, current);
  void current
    .finally(() => {
      if (operations.get(key) === current) operations.delete(key);
    })
    .catch(() => undefined);
  return current;
}

export function clearBytedcliLoginPending(home: string, id: string) {
  return serialized(home, id, () => removeBytedcliPending(home, id));
}

const executeCommand: Execute = (command, args, timeout) =>
  new Promise((done) => {
    execFile(
      command,
      args,
      { encoding: "utf8", timeout, maxBuffer: 2 * 1024 * 1024, env: process.env },
      (error, stdout, stderr) => {
        const code = (error as (Error & { code?: string | number }) | null)?.code;
        const failureCode = typeof code === "number" ? code : null;
        done({
          exitCode: error ? failureCode : 0,
          stdout,
          stderr,
          error: error && typeof code !== "number" ? "Command failed" : null,
        });
      },
    );
  });

type JsonObject = Record<string, unknown>;
function object(value: unknown): JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : {};
}
function textValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
function parse(output: CliLoginCommandResult) {
  try {
    return object(JSON.parse(output.stdout));
  } catch {
    return {};
  }
}
function result(
  loginState: CliLoginState,
  stdout: string,
  error: string | null = null,
): CliLoginCommandResult {
  const stateCode = loginState === "unauthenticated" ? 1 : 0;
  return {
    loginState,
    exitCode: error ? null : stateCode,
    stdout,
    stderr: "",
    error,
  };
}
function pendingResult(pending: BytedcliLoginPending, error: string | null = null) {
  return result(
    "pending",
    `等待浏览器授权，完成后点击「刷新凭证」。${pending.url ? `\n${pending.url}` : ""}`,
    error,
  );
}
function loginUrl(data: JsonObject, token: string): string | null {
  const challenge = object(data.challenge);
  const value = textValue(
    data.verification_uri_complete ??
      data.verificationUriComplete ??
      challenge.preferredUrl ??
      challenge.browserUrl ??
      challenge.verificationUriComplete,
  );
  if (!value || value.includes(token)) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
}
function accountSummary(data: JsonObject): string {
  const auth = object(data.bytecloud_auth);
  const identity = object(auth.identity);
  const safe = (value: unknown) =>
    (textValue(value) ?? "")
      .slice(0, 200)
      .replace(/\p{Cc}/gu, " ")
      .replace(/[A-Za-z0-9_\-./=]{24,}/g, "••••");
  const account = safe(identity.email ?? identity.username);
  // The refresh credential bounds how long login can be renewed; access tokens are short-lived.
  const expiry = [auth.refreshTokenExpiresAt, auth.expiresAt, data.token_expires_at]
    .map(textValue)
    .find((value) => value !== null && Number.isFinite(Date.parse(value)));
  const localExpiry = expiry
    ? new Date(expiry).toLocaleString("zh-CN", {
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZoneName: "short",
      })
    : "";
  return ["已登录", account && `账号：${account}`, localExpiry && `登录有效期：${localExpiry}`]
    .filter(Boolean)
    .join("\n");
}

export function runBytedcliLogin(
  home: string,
  profile: CliLoginProfile,
  operation: CliLoginProfileOperation,
  options: RunnerOptions = {},
): Promise<CliLoginCommandResult> {
  const deadline = (options.now ?? Date.now)() + RUN_BUDGET_MS;
  return serialized(home, profile.id, () => run(home, profile, operation, options, deadline));
}

async function run(
  home: string,
  profile: CliLoginProfile,
  operation: CliLoginProfileOperation,
  options: RunnerOptions,
  deadline: number,
): Promise<CliLoginCommandResult> {
  const now = options.now ?? Date.now;
  let pending: BytedcliLoginPending | null = null;
  try {
    pending = await readBytedcliPending(home, profile.id, profile.command, now());
    const command = options.execute
      ? profile.command
      : await findExecutable(profile.command, { probe: false });
    if (!command)
      return result(
        pending ? "pending" : "unknown",
        "",
        "未找到 bytedcli，请安装 CLI 或指定其可执行文件路径。",
      );
    const execute = async (args: string[]) => {
      const remaining = deadline - now();
      if (remaining <= 0) throw new Error("Time budget exceeded");
      return (options.execute ?? executeCommand)(command, args, remaining);
    };
    const preset = createBytedcliLoginProfile(command);
    const checkStatus = async (force = false): Promise<CliLoginCommandResult> => {
      const output = await execute(force ? preset.refreshArgs : preset.statusArgs);
      const json = parse(output);
      const data = object(json.data);
      if (
        output.error ||
        output.exitCode !== 0 ||
        json.status !== "success" ||
        typeof data.authenticated !== "boolean"
      ) {
        return pending
          ? pendingResult(pending, "无法查询登录态，请稍后重试。")
          : result("unknown", "", "无法查询 bytedcli 登录态，请检查网络和 CLI 版本后重试。");
      }
      if (data.authenticated) {
        await removeBytedcliPending(home, profile.id);
        pending = null;
        return result("authenticated", accountSummary(data));
      }
      return pending
        ? pendingResult(pending)
        : result("unauthenticated", "未登录，请点击「登录」。");
    };
    if (operation === "refresh" && pending)
      return await completePending(home, profile.id, pending, execute, checkStatus);
    const checked = await checkStatus(operation === "refresh");
    if (operation !== "login" || checked.loginState !== "unauthenticated") return checked;
    const output = await execute(preset.loginArgs);
    const json = parse(output);
    const data = object(json.data);
    const token = textValue(data.complete_token ?? data.completeToken);
    if (
      output.error ||
      output.exitCode !== 0 ||
      json.status !== "success" ||
      !token ||
      token.length > 65_536
    )
      return result("unknown", "", "无法开始 bytedcli 授权，请检查网络和 CLI 版本后重试。");
    pending = {
      command: profile.command,
      token,
      url: loginUrl(data, token),
      expiresAt: now() + PENDING_TTL_MS,
    };
    await writeBytedcliPending(home, profile.id, pending);
    return pendingResult(pending);
  } catch {
    return pending
      ? pendingResult(pending, "授权操作未完成，请稍后重试。")
      : result("unknown", "", "bytedcli 操作未完成，请检查 CLI、网络或 Host 文件权限后重试。");
  }
}

async function completePending(
  home: string,
  id: string,
  pending: BytedcliLoginPending,
  execute: (args: string[]) => Promise<CliLoginCommandResult>,
  checkStatus: () => Promise<CliLoginCommandResult>,
) {
  const output = await execute([
    "--no-auto-upgrade",
    "--json",
    "auth",
    "login",
    "--complete",
    pending.token,
  ]);
  const json = parse(output);
  const data = object(json.data);
  const code = textValue(object(json.error).code)
    ?.replace(/^BYTECLOUD_AUTH_LOGIN_/, "")
    .toLowerCase();
  const state = textValue(data.login_status ?? data.loginStatus ?? data.status) ?? code;
  if (["expired", "denied", "invalid_ticket", "timeout"].includes(state ?? "")) {
    await removeBytedcliPending(home, id);
    return result(
      "unauthenticated",
      state === "denied" ? "授权被拒绝，请重新登录。" : "授权已失效，请重新登录。",
    );
  }
  if (!output.error && output.exitCode === 0 && json.status === "success") {
    if (state === "pending") return pendingResult(pending);
    if (state === "success" || state === "authenticated" || data.authenticated === true)
      return checkStatus();
  }
  return pendingResult(pending, "暂时无法完成授权，请稍后点击「刷新凭证」重试。");
}
