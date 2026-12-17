import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  CliLoginProfilesConfigSchema,
  CliLoginProfileSchema,
  CliLoginStateSchema,
  createBytedcliLoginProfile,
  type CliLoginCommandResult,
  type CliLoginProfile,
  type CliLoginProfileOperation,
} from "@getpaseo/protocol/tools/cli-login-profiles";
import { z } from "zod";
import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { clearBytedcliLoginPending, runBytedcliLogin } from "./bytedcli-login-runner.js";

const RUN_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const ADAPTER_TIMEOUT_MS = 2_000;
const ADAPTER_OUTPUT_BYTES = 64 * 1024;
const AdapterResultSchema = z.object({
  loginState: CliLoginStateSchema,
  summary: z.string().max(16 * 1024),
});

interface CommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  error: string | null;
}

const writes = new Map<string, Promise<unknown>>();

async function readConfig(home: string) {
  const path = resolve(home, "cli-login-profiles.json");
  let raw: string | null = null;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const source = raw === null ? { profiles: [] } : JSON.parse(raw);
  const parsed = CliLoginProfilesConfigSchema.parse(source);
  return { path, raw, source: source as { profiles: Record<string, unknown>[] }, parsed };
}

async function writeConfig(config: Awaited<ReturnType<typeof readConfig>>) {
  CliLoginProfilesConfigSchema.parse(config.source);
  await mkdir(resolve(config.path, ".."), { recursive: true, mode: 0o700 });
  const temporary = `${config.path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(config.source, null, 2)}\n`, { mode: 0o600 });
    let current: string | null = null;
    try {
      current = await readFile(config.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (current !== config.raw) throw new Error("CLI 登录配置已发生变更，请刷新后重试。");
    await rename(temporary, config.path);
  } finally {
    await rm(temporary, { force: true });
  }
}

function serializeWrite<T>(home: string, action: () => Promise<T>): Promise<T> {
  const key = resolve(home);
  const previous = writes.get(key) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(action);
  writes.set(key, current);
  void current
    .finally(() => {
      if (writes.get(key) === current) writes.delete(key);
    })
    .catch(() => undefined);
  return current;
}

function runCommand(command: string, args: string[]): Promise<CommandResult> {
  return new Promise((resolveResult) => {
    execFile(
      command,
      args,
      {
        encoding: "utf8",
        timeout: RUN_TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT_BYTES,
        env: process.env,
      },
      (error, stdout, stderr) => {
        if (error) {
          const commandError = error as Error & { code?: string | number };
          resolveResult({
            exitCode: typeof commandError.code === "number" ? commandError.code : null,
            stdout,
            stderr,
            error: typeof commandError.code === "number" ? null : commandError.message,
          });
          return;
        }
        resolveResult({ exitCode: 0, stdout, stderr, error: null });
      },
    );
  });
}

function maskSecrets(value: string): string {
  return value.replace(/[A-Za-z0-9_\-./=]{20,}/g, (token) => {
    if (token.length <= 8) return token;
    return `${token.slice(0, 4)}…${token.slice(-4)}`;
  });
}

function runCustomAdapter(
  adapter: NonNullable<CliLoginProfile["customAdapter"]>,
  operation: CliLoginProfileOperation,
  result: CommandResult,
): Promise<CliLoginCommandResult> {
  // Raw CLI output and parser diagnostics stay on the Host, including failures.
  const failure = (error: string): CliLoginCommandResult => ({
    exitCode: result.exitCode,
    stdout: "",
    stderr: "",
    error,
  });
  if (result.error) return Promise.resolve(failure("CLI 命令无法执行或超时，请检查命令后重试。"));
  return new Promise((resolveResult) => {
    const child = execFile(
      process.execPath,
      ["--input-type=module", "-e", adapter.code],
      {
        encoding: "utf8",
        timeout: ADAPTER_TIMEOUT_MS,
        killSignal: "SIGKILL",
        maxBuffer: ADAPTER_OUTPUT_BYTES,
      },
      (error, stdout) => {
        if (error) {
          const message = error.killed
            ? "自定义适配器执行超时（2 秒）或输出超过限制。"
            : "自定义适配器执行失败或输出超过限制，请检查解析脚本。";
          resolveResult(failure(message));
          return;
        }
        try {
          const parsed = AdapterResultSchema.safeParse(JSON.parse(stdout));
          if (!parsed.success) {
            resolveResult(failure("自定义适配器必须返回合法的 loginState 和 summary 字段。"));
            return;
          }
          resolveResult({
            exitCode: result.exitCode,
            stdout: parsed.data.summary,
            stderr: "",
            error: null,
            loginState: parsed.data.loginState,
          });
        } catch {
          resolveResult(failure("自定义适配器输出不是合法 JSON，请检查解析脚本。"));
        }
      },
    );
    child.stdin?.on("error", () => {
      /* Early script exit is handled by the callback. */
    });
    child.stdin?.end(
      JSON.stringify({
        operation,
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
      }),
    );
  });
}

async function findProfile(
  home: string,
  id: string,
): Promise<{
  profile: CliLoginProfile | null;
  error: string | null;
}> {
  try {
    const config = await readConfig(home);
    const profile = config.parsed.profiles.find((entry) => entry.id === id);
    if (profile?.adapter && profile.customAdapter) {
      return { profile: null, error: "同一 CLI 配置只能选择一个适配器。" };
    }
    return { profile: profile ?? null, error: profile ? null : `未知 CLI：${id}` };
  } catch (error) {
    return { profile: null, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function listCliLoginProfiles(home: string, requestId: string) {
  const configPath = resolve(home, "cli-login-profiles.json");
  let profiles: CliLoginProfile[] = [];
  let configError: string | null = null;
  try {
    profiles = CliLoginProfilesConfigSchema.parse(
      JSON.parse(await readFile(configPath, "utf8")),
    ).profiles;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      configError = `无法读取 CLI 登录配置：${error instanceof Error ? error.message : String(error)}`;
    }
  }
  return { requestId, profiles, configPath, configError, error: null };
}

export function saveCliLoginProfile(home: string, profile: CliLoginProfile) {
  return serializeWrite(home, async () => {
    try {
      profile = CliLoginProfileSchema.parse(profile);
      if (profile.adapter && profile.customAdapter)
        throw new Error("同一 CLI 配置只能选择一个适配器。");
      const config = await readConfig(home);
      const index = config.source.profiles.findIndex((entry) => entry.id === profile.id);
      const previous = config.source.profiles[index];
      if (profile.adapter === "bytedcli") {
        profile = {
          ...createBytedcliLoginProfile(profile.command),
          id: profile.id,
          name: profile.name,
        };
      }
      if (index < 0) config.source.profiles.push(profile);
      else config.source.profiles[index] = profile;
      await writeConfig(config);
      if (
        previous &&
        (previous.adapter !== profile.adapter || previous.command !== profile.command)
      ) {
        await clearBytedcliLoginPending(home, profile.id);
      }
      return { profile, error: null };
    } catch (error) {
      return { profile: null, error: error instanceof Error ? error.message : String(error) };
    }
  });
}

export function deleteCliLoginProfile(home: string, id: string) {
  return serializeWrite(home, async () => {
    try {
      const config = await readConfig(home);
      config.source.profiles = config.source.profiles.filter((entry) => entry.id !== id);
      await writeConfig(config);
      await clearBytedcliLoginPending(home, id);
      return { id, error: null };
    } catch (error) {
      return { id, error: error instanceof Error ? error.message : String(error) };
    }
  });
}

export async function runCliLoginProfile(
  home: string,
  id: string,
  operation: "status" | "login" | "refresh" | "credential",
) {
  const { profile, error: findError } = await findProfile(home, id);
  if (findError || !profile) {
    return { id, operation, result: null, error: findError ?? "未知 CLI" };
  }
  if (profile.adapter === "bytedcli") {
    return { id, operation, result: await runBytedcliLogin(home, profile, operation), error: null };
  }
  const args = {
    status: profile.statusArgs,
    login: profile.loginArgs,
    refresh: profile.refreshArgs,
    credential: profile.credentialArgs,
  }[operation];
  if (!args || args.length === 0) {
    return { id, operation, result: null, error: `CLI「${profile.name}」未配置该操作的命令` };
  }
  const result = await runCommand(profile.command, args);
  if (profile.customAdapter) {
    return {
      id,
      operation,
      result: await runCustomAdapter(profile.customAdapter, operation, result),
      error: null,
    };
  }
  if (operation === "credential") {
    result.stdout = maskSecrets(result.stdout);
    result.stderr = maskSecrets(result.stderr);
  }
  return { id, operation, result, error: null };
}

export function dispatchCliLoginProfileMessage(
  message: SessionInboundMessage,
  paseoHome: string,
  emit: (message: SessionOutboundMessage) => void,
): Promise<void> | undefined {
  switch (message.type) {
    case "daemon.cli_login_profiles.list.request":
      return listCliLoginProfiles(paseoHome, message.requestId).then((payload) => {
        emit({ type: "daemon.cli_login_profiles.list.response", payload });
        return;
      });
    case "daemon.cli_login_profile.save.request":
      return saveCliLoginProfile(paseoHome, message.profile).then((payload) => {
        emit({
          type: "daemon.cli_login_profile.save.response",
          payload: { requestId: message.requestId, ...payload },
        });
        return;
      });
    case "daemon.cli_login_profile.delete.request":
      return deleteCliLoginProfile(paseoHome, message.id).then((payload) => {
        emit({
          type: "daemon.cli_login_profile.delete.response",
          payload: { requestId: message.requestId, ...payload },
        });
        return;
      });
    case "daemon.cli_login_profile.run.request":
      return runCliLoginProfile(paseoHome, message.id, message.operation).then((payload) => {
        emit({
          type: "daemon.cli_login_profile.run.response",
          payload: { requestId: message.requestId, ...payload },
        });
        return;
      });
    default:
      return undefined;
  }
}
