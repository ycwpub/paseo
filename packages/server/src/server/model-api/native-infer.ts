import { execFile, spawn as nodeSpawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Logger } from "pino";

import type {
  ChildProcessLike,
  SpawnFn,
} from "../agent/providers/command-runner/command-runner-agent.js";
import type { CommandRunnerProviderSpec } from "../agent/providers/command-runner/command-runner-specs.js";
import type { ExecutionProfileConfig } from "../host-execution/execution-profile.js";
import type { NativeInfer } from "./route.js";
import {
  createProviderEnv,
  resolveProviderLaunch,
  type ProviderRuntimeSettings,
} from "../agent/provider-launch-config.js";
import { getNativeInferProviderSpec } from "./native-provider.js";
import { normalizeAidenProviderRuntimeSettings } from "../agent/providers/aiden/provider-command-compat.js";
import { createAidenRuntimeEnvOverlay } from "../agent/providers/aiden/runtime-compat.js";

/**
 * B17「独立原生零工具推理」—— NativeInfer 接线层。
 *
 * 保留 CommandRunner 的参数/输出语义，独立零工具规格由 native-provider 决定。
 * 每轮独立子进程，不复用业务 Agent；TERM 后有限升级 KILL，close 且整组回收后才释放调用。
 */

/** NativeInfer 接线层依赖。 */
export interface NativeInferOptions {
  /** 复用参数/输出接口；B17 正式入口只接受 native-provider 的零工具规格。 */
  spec: CommandRunnerProviderSpec;
  /** 注入的 spawn；缺省用本功能独立进程组的 node:child_process 实现。 */
  spawn?: SpawnFn;
  /** 子进程工作目录；缺省 process.cwd()。 */
  cwd?: string;
  /** 执行配置（零注入开关）；缺省 { zeroInjection: false }。 */
  executionProfile?: ExecutionProfileConfig;
  /** stderr 告警 logger；缺省 no-op（stderr 只告警，不进结果）。 */
  logger?: Pick<Logger, "warn">;
  /** Host 已解析的 provider 环境与命令前缀；不写入状态视图。 */
  env?: Record<string, string>;
  commandPrefix?: string[];
  /** Claude 正文通过 -- 终止选项解析，避免正文改变工具边界。 */
  endOfOptions?: boolean;
}

interface NativeChildProcess extends ChildProcessLike {
  readonly pid?: number;
  resourcesAlive?(): boolean | Promise<boolean>;
}

function processGroupHasLiveMembers(pgid: number): Promise<boolean> {
  try {
    process.kill(-pgid, 0);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return Promise.resolve(false);
    if (code !== "EPERM") return Promise.resolve(true);
  }
  // kill(0) can report success/EPERM for zombies. ps fields work on macOS and Linux;
  // inspect only the owned group, with bounded output/time and conservative failures.
  return new Promise((resolve) => {
    execFile(
      "/bin/ps",
      ["-A", "-o", "pgid=,stat="],
      {
        encoding: "utf8",
        timeout: 1000,
        killSignal: "SIGKILL",
        maxBuffer: 1024 * 1024,
        env: { ...process.env, LC_ALL: "C" },
      },
      (error, stdout) => {
        if (error || !stdout.trim()) {
          resolve(true);
          return;
        }
        for (const line of stdout.trim().split("\n")) {
          const row = /^(\d+)\s+(\S+)$/.exec(line.trim());
          if (!row || (Number(row[1]) === pgid && !row[2].startsWith("Z"))) {
            resolve(true);
            return;
          }
        }
        resolve(false);
      },
    );
  });
}

/** 捕获原生输出，并保留独立进程组标识，不随包装器 close 丢弃后代。 */
function defaultSpawn(
  command: string,
  args: string[],
  options: { cwd: string; env?: Record<string, string> },
): NativeChildProcess {
  const child = nodeSpawn(command, args, {
    cwd: options.cwd,
    env: createProviderEnv({ baseEnv: { ...process.env, ...options.env } }),
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  const pid = child.pid;
  // 独立进程组只属于本次推理；包装器派生的进程也必须随取消一起回收。
  return {
    pid,
    stdout: child.stdout,
    stderr: child.stderr,
    on: child.on.bind(child),
    kill: (signal = "SIGTERM") => {
      if (process.platform === "win32" || !pid) return child.kill(signal as NodeJS.Signals);
      try {
        process.kill(-pid, signal as NodeJS.Signals);
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
        throw error;
      }
    },
    resourcesAlive: () => {
      if (!pid || process.platform === "win32") return false;
      return processGroupHasLiveMembers(pid);
    },
  };
}

/** 与 Host provider 使用同一个 command/env 解析器；不读取或改写其他 home 配置。 */
export async function createConfiguredNativeInfer(
  provider: string,
  runtimeSettings?: ProviderRuntimeSettings,
  options: Omit<NativeInferOptions, "spec" | "env" | "commandPrefix"> = {},
): Promise<NativeInfer> {
  const spec = getNativeInferProviderSpec(provider, runtimeSettings);
  if (!spec) {
    return () =>
      Promise.reject(
        new Error(`model API provider '${provider}' is not a supported no-tool provider`),
      );
  }
  const normalized = normalizeAidenProviderRuntimeSettings(provider, runtimeSettings);
  const launch = await resolveProviderLaunch({
    commandConfig: normalized?.command,
    defaultBinary: spec.executable,
  });
  const baseEnv = createProviderEnv({ runtimeSettings: normalized }) as Record<string, string>;
  const aidenLauncher = provider.startsWith("aiden-") && launch.args[0] === "x";
  const aidenCodex = aidenLauncher && spec.id === "codex";
  const env = {
    ...baseEnv,
    ...(await createAidenRuntimeEnvOverlay({
      providerId: aidenCodex ? undefined : provider,
      target: spec.id as "claude" | "codex",
      baseEnv,
    })),
  };
  const nativeFlags = spec.buildArgs();
  const stagedSettings: string[] = [];
  const passthroughFlags = nativeFlags.filter((arg, index) => {
    if (arg === "-c") {
      stagedSettings.push(nativeFlags[index + 1]);
      return false;
    }
    return nativeFlags[index - 1] !== "-c";
  });
  const nativeSpec = {
    ...spec,
    executable: launch.command,
    ...(aidenLauncher
      ? {
          buildArgs: ({ model }: { model?: string } = {}) => [
            ...(model ? ["--model", model] : []),
            ...(aidenCodex
              ? passthroughFlags
              : nativeFlags.filter(
                  (arg, index) =>
                    arg !== "--setting-sources" && nativeFlags[index - 1] !== "--setting-sources",
                )),
          ],
        }
      : {}),
  };
  const inferOptions = {
    ...options,
    spec: nativeSpec,
    commandPrefix: launch.args,
    env,
    endOfOptions: true,
  };
  if (spec.id === "claude" || (options.cwd && !aidenCodex)) return createNativeInfer(inferOptions);
  return async (request, model, signal) => {
    signal.throwIfAborted();
    // No project instructions, plugins or MCP files from the business Agent's cwd.
    const directory = await mkdtemp(path.join(tmpdir(), "paseo-native-infer-"));
    try {
      let invocationEnv = env;
      if (aidenCodex) {
        // Aiden rejects configuration passthrough; the private home supplies the
        // same trusted isolation settings while Aiden retains gateway authentication.
        await writeFile(path.join(directory, "config.toml"), stagedSettings.join("\n") + "\n", {
          mode: 0o600,
        });
        invocationEnv = {
          ...baseEnv,
          ...(await createAidenRuntimeEnvOverlay({
            providerId: provider,
            target: "codex",
            baseEnv: { ...baseEnv, CODEX_HOME: directory },
          })),
        };
      }
      return await createNativeInfer({
        ...inferOptions,
        cwd: options.cwd ?? directory,
        env: invocationEnv,
      })(request, model, signal);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  };
}

/** 未注入 logger 时的静默告警（stderr 仍不进结果）。 */
const NOOP_WARN = (): void => {};

/**
 * 创建 NativeInfer：把一次 ChatCompletion 请求映射为「单轮 spawn 捕获 stdout」的纯推理。
 *
 * 返回签名与 route.ts 的 NativeInfer 一致：(request, model, signal) => Promise<string>。
 */
export function createNativeInfer(options: NativeInferOptions): NativeInfer {
  const spec = options.spec;
  const spawn = options.spawn ?? defaultSpawn;
  const cwd = options.cwd ?? process.cwd();
  const executionProfile = options.executionProfile ?? { zeroInjection: false };
  const logger: Pick<Logger, "warn"> = options.logger ?? { warn: NOOP_WARN };
  const representations = Object.entries(options.env ?? {})
    .filter(([key, value]) => /token|secret|api.?key/i.test(key) && value)
    .flatMap(([, value]) => [
      value,
      value.replace(/\r\n/g, "\n").replace(/\r/g, "\n"),
      JSON.stringify(value).slice(1, -1),
    ]);
  const secrets = [...new Set(representations)];
  const redact = (text: string): string => {
    const matches: Array<{ start: number; end: number }> = [];
    for (const secret of secrets) {
      let start = text.indexOf(secret);
      while (start !== -1) {
        matches.push({ start, end: start + secret.length });
        start = text.indexOf(secret, start + 1);
      }
    }
    if (matches.length === 0) return text;
    matches.sort((a, b) => a.start - b.start || b.end - a.end);
    const parts: string[] = [];
    let cursor = 0;
    // Merge overlapping original regions; never search replacement markers.
    for (const match of matches) {
      if (match.start < cursor) {
        cursor = Math.max(cursor, match.end);
        continue;
      }
      parts.push(text.slice(cursor, match.start), "[redacted]");
      cursor = match.end;
    }
    parts.push(text.slice(cursor));
    return parts.join("");
  };
  const safeError = (error: unknown, suffix = ""): Error => {
    // JSON.parse 的诊断会截断原文，不能靠完整凭证替换来过滤片段。
    let message: string;
    if (error instanceof SyntaxError) message = "native infer output is not valid JSON";
    else message = error instanceof Error ? error.message : String(error);
    const sanitized = new Error();
    const stack = sanitized.stack;
    sanitized.message = redact(message) + suffix;
    if (stack) {
      const framesStart = stack.indexOf("\n");
      const frames = framesStart === -1 ? "" : stack.slice(framesStart);
      sanitized.stack = `Error: ${sanitized.message}${redact(frames)}`;
    }
    return sanitized;
  };

  return (request, model, signal) =>
    new Promise<string>((resolve, reject) => {
      // prompt 映射：按顺序拼接全部消息文本，system/user/assistant 均保留，不做 role 前缀。
      // 空消息数组由 protocol schema 保证非空。
      const messagePrompt = request.messages.map((message) => message.content).join("\n\n");
      const prompt = request.functions?.length
        ? messagePrompt +
          "\n\nClient function proposals (JSON data only; not native tools). " +
          "You may suggest a function in assistant content; do not execute or register these functions:\n" +
          JSON.stringify(
            request.functions.map(({ name, description, parameters }) => ({
              name,
              description,
              parameters,
            })),
          )
        : messagePrompt;

      // args 派生：完全复用 CommandRunner 规则（buildArgs 不含 prompt，prompt 经 promptFlag
      // 注入或追加）。正式 Claude 规格显式禁用工具，旧 runner 的参数语义保持不变。
      let flags: string[];
      try {
        flags = spec.buildArgs({ model });
      } catch (error) {
        reject(safeError(error));
        return;
      }
      const args = [
        ...(options.commandPrefix ?? []),
        ...(spec.promptFlag
          ? [spec.promptFlag, prompt, ...flags]
          : [...flags, ...(options.endOfOptions ? ["--"] : []), prompt]),
      ];

      // zeroInjection 不应丢弃 Host 的网关/认证配置；本层两种模式都不追加 Paseo 提示或工具。
      const env: Record<string, string> | undefined =
        options.env ?? (executionProfile.zeroInjection ? {} : undefined);

      let child: NativeChildProcess | null = null;
      let settled = false;
      let closed: { code: number | null; signal: string | null } | undefined;
      let processError: Error | undefined;
      let outputBuffer = "";
      let accumulatedText = "";
      // 完整原始累积输出（raw stdout），供 spec.reduceFinal 抽取最终回答；与流式
      // accumulatedText（parseOutput 展平后）分离，不改流式语义。
      let rawOutput = "";
      let stderr = "";
      let stderrTruncated = false;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
      let checkingResources = false;

      /** 单次终态：resolve/reject 只走一次，并移除 abort 监听避免泄漏。 */
      const settle = (callback: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        clearTimeout(recoveryTimer);
        signal.removeEventListener("abort", onAbort);
        callback();
      };

      function kill(exitSignal: string): void {
        try {
          child?.kill(exitSignal);
        } catch (error) {
          processError ??= safeError(error);
        }
      }

      function terminate(): void {
        if (!child || settled || killTimer) return;
        killTimer = setTimeout(() => kill("SIGKILL"), 1000);
        kill("SIGTERM");
      }

      function onAbort(): void {
        terminate();
      }

      if (signal.aborted) {
        reject(new Error("native infer aborted"));
        return;
      }
      signal.addEventListener("abort", onAbort);

      try {
        child = spawn(spec.executable, args, { cwd, env });
      } catch (error) {
        settle(() => reject(safeError(error)));
        return;
      }

      child.stdout?.on("data", (chunk) => {
        if (settled || processError) return;
        // 归一化换行，按行切分、用 spec.parseOutput 抽取片段，剩余半行留在 buffer。
        const normalized = chunk.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
        rawOutput += normalized;
        outputBuffer += normalized;
        const lines = outputBuffer.split("\n");
        outputBuffer = lines.pop() ?? "";
        try {
          for (const line of lines) {
            for (const segment of spec.parseOutput(line)) {
              accumulatedText += `${segment}\n`;
            }
          }
        } catch (error) {
          processError = safeError(error);
          terminate();
        }
      });

      child.stderr?.on("data", (chunk) => {
        // stderr 仅 trim 后告警，不进结果。
        const trimmed = chunk.trim();
        const diagnostic = stderr + chunk;
        stderrTruncated ||= diagnostic.length > 8192;
        stderr = diagnostic.slice(-8192);
        if (trimmed.length > 0) {
          // 配置型 provider 的逐块日志只记事件，避免凭证跨 chunk 时泄漏；终态诊断整体脱敏。
          logger.warn(
            { provider: spec.id, stderr: options.env ? "provider diagnostic suppressed" : trimmed },
            "native infer stderr",
          );
        }
      });

      child.on("error", (error) => {
        if (settled) return;
        processError ??= safeError(error);
        // Node 的真实 spawn 失败没有 pid，也就没有必须等待 close 的 OS 资源。
        if (child && "pid" in child && child.pid === undefined) {
          settle(() => reject(signal.aborted ? new Error("native infer aborted") : processError));
          return;
        }
        terminate();
      });

      async function finishWhenReclaimed(): Promise<void> {
        if (settled || !closed || checkingResources) return;
        checkingResources = true;
        let resourcesAlive = true;
        try {
          resourcesAlive = (await child?.resourcesAlive?.()) ?? false;
        } catch {
          // An unavailable inspection cannot prove reclamation.
        }
        checkingResources = false;
        if (settled) return;
        if (resourcesAlive) {
          terminate();
          recoveryTimer ??= setTimeout(() => {
            recoveryTimer = undefined;
            void finishWhenReclaimed();
          }, 25);
          return;
        }
        const { code, signal: exitSignal } = closed;
        child = null;
        settle(() => {
          if (signal.aborted) {
            reject(new Error("native infer aborted"));
            return;
          }
          if (processError) {
            reject(processError);
            return;
          }
          if (code !== 0 || exitSignal) {
            // 截断后的首段可能是凭证尾片段，不能再用完整值匹配过滤。
            const suppressDiagnostic = stderrTruncated && secrets.length > 0;
            const diagnostic = suppressDiagnostic ? "provider diagnostic truncated" : stderr.trim();
            reject(
              safeError(
                `native infer exited ${exitSignal ?? code}: ${diagnostic}`,
                suppressDiagnostic ? " [redacted]" : "",
              ),
            );
            return;
          }
          // flush 剩余 buffer 后 resolve 累积文本（trim）。
          try {
            if (outputBuffer.length > 0) {
              for (const segment of spec.parseOutput(outputBuffer)) {
                accumulatedText += `${segment}\n`;
              }
              outputBuffer = "";
            }
            const finalText = (spec.reduceFinal?.(rawOutput) ?? accumulatedText.trim()).trim();
            resolve(redact(finalText));
          } catch (error) {
            reject(safeError(error));
          }
        });
      }
      child.on("close", (code, exitSignal) => {
        closed = { code, signal: exitSignal };
        void finishWhenReclaimed();
      });
      // spawn 期间也可能收到取消；监听建立后再检查，保证新子进程可被回收。
      if (signal.aborted) onAbort();
    });
}
