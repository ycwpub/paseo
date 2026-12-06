import { randomUUID } from "node:crypto";
import type {
  HelperInstallState,
  HelperInstallTask,
} from "@getpaseo/protocol/security/helper-install-rpc-schemas";

export interface PreparedHelperInstall {
  directory: string;
  command: string;
  args: string[];
  cleanup(): Promise<void>;
}

export class HelperInstallCleanupError extends Error {
  constructor(public readonly cleanup: () => Promise<void>) {
    super("helper 编译临时目录清理失败");
  }
}
export interface HelperAuthorizationProcess {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): Promise<void>;
}
export interface HelperInstallDependencies {
  supported(): boolean | Promise<boolean>;
  inspect(): Promise<{
    ready: boolean;
    path: string | null;
    reason: string;
    installationBlockedReason?: string | null;
  }>;
  prepare(options: { signal: AbortSignal }): Promise<PreparedHelperInstall>;
  spawn(
    command: string,
    args: string[],
    callbacks: {
      onData(data: string): void;
      onExit(code: number): void;
    },
  ): HelperAuthorizationProcess;
  timeoutMs?: number;
  retentionMs?: number;
}

interface Installation {
  owner: object;
  task: HelperInstallTask;
  abort: AbortController;
  prepared?: PreparedHelperInstall;
  cleanup?: () => Promise<void>;
  process?: HelperAuthorizationProcess;
  output?: (data: string) => void;
  timer: ReturnType<typeof setTimeout>;
  outputBytes: number;
  inputBytes: number;
  preparation?: Promise<void>;
  settling: boolean;
  failureReason?: string;
}

function running(task: HelperInstallTask): boolean {
  return (
    task.phase === "preparing" ||
    task.phase === "awaiting_authorization" ||
    task.phase === "installing"
  );
}

// One installation per Host. No terminal text or input is retained for replay.
export class HelperInstallService {
  private installation: Installation | null = null;
  constructor(private readonly deps: HelperInstallDependencies) {}

  async status(owner: object): Promise<HelperInstallState> {
    const supported = await this.deps.supported();
    const inspected = supported
      ? await this.deps.inspect()
      : { ready: false, path: null, reason: "helper 安装仅支持 Debian 或 VE Linux" };
    return {
      ...inspected,
      supported,
      task: this.installation?.owner === owner ? { ...this.installation.task } : null,
    };
  }

  async start(owner: object): Promise<HelperInstallState> {
    if (!(await this.deps.supported())) throw new Error("当前 Host 不支持 Linux helper");
    if (this.installation && (running(this.installation.task) || this.installation.settling)) {
      if (this.installation.owner !== owner) throw new Error("其他连接正在安装 helper");
      return this.status(owner);
    }
    if (this.installation) clearTimeout(this.installation.timer);
    const job: Installation = {
      owner,
      task: { id: randomUUID(), phase: "preparing", error: null },
      abort: new AbortController(),
      timer: setTimeout(
        () => this.finish(job, "failed", "安装或管理员授权超时"),
        this.deps.timeoutMs ?? 300_000,
      ),
      outputBytes: 0,
      inputBytes: 0,
      settling: false,
    };
    job.timer.unref?.();
    this.installation = job;
    job.preparation = this.prepare(job);
    return this.status(owner);
  }

  private async prepare(job: Installation): Promise<void> {
    try {
      const inspected = await this.deps.inspect();
      job.abort.signal.throwIfAborted();
      if (inspected.installationBlockedReason) throw new Error(inspected.installationBlockedReason);
      const prepared = await this.deps.prepare({ signal: job.abort.signal });
      // Settling owns all cleanup, including artifacts delivered after cancellation.
      job.prepared = prepared;
      if (this.installation !== job || !running(job.task)) {
        return;
      }
      job.task.phase = "awaiting_authorization";
    } catch (error) {
      if (error instanceof HelperInstallCleanupError) job.cleanup = error.cleanup;
      if (running(job.task))
        this.finish(
          job,
          "failed",
          error instanceof Error ? error.message.slice(0, 2000) : "无法准备 helper",
        );
    }
  }

  subscribe(owner: object, id: string, output: (data: string) => void): void {
    const job = this.owned(owner, id);
    job.output = output;
    if (job.task.phase !== "awaiting_authorization" || job.process || !job.prepared) return;
    try {
      // Start only once the authorization view has attached; never replay prompts or input.
      job.process = this.deps.spawn(job.prepared.command, job.prepared.args, {
        onData: (data) => {
          if (!running(job.task)) return;
          // Retain only known static diagnoses, never arbitrary terminal output.
          if (
            /not in the sudoers|not allowed to execute|authentication failure|incorrect password/iu.test(
              data,
            )
          ) {
            job.failureReason = "管理员授权被拒绝，请确认目标 Host 的 sudo 权限后重试";
          } else if (/unable to execute \/usr\/bin\/python3|python3.*No such file/iu.test(data)) {
            job.failureReason = "目标 Host 缺少系统 Python 3，请安装 python3 后重试";
          } else if (
            /安装目录必须|现有 helper 路径不安全|Too many levels of symbolic links/u.test(data)
          ) {
            job.failureReason = "安装路径不安全，请管理员检查 root 属主、父目录权限和符号链接";
          } else if (/SHA256 校验失败/u.test(data)) {
            job.failureReason = "编译产物摘要校验失败，请重试安装";
          }
          job.outputBytes += Buffer.byteLength(data);
          if (job.outputBytes > 256 * 1024) {
            this.finish(job, "failed", "授权终端输出超过限制");
            return;
          }
          job.output?.(data);
        },
        onExit: (code) => {
          void this.complete(job, code);
        },
      });
      job.task.phase = "installing";
    } catch {
      this.finish(job, "failed", "无法启动 sudo 授权终端，请确认目标 Host 已安装 sudo");
    }
  }

  input(owner: object, id: string, data: string): void {
    const job = this.owned(owner, id);
    if (!job.process || !running(job.task)) throw new Error("授权终端已关闭");
    job.inputBytes += Buffer.byteLength(data);
    if (Buffer.byteLength(data) > 4096 || job.inputBytes > 32 * 1024) {
      this.finish(job, "failed", "授权终端输入超过限制");
      return;
    }
    job.process.write(data);
  }

  resize(owner: object, id: string, cols: number, rows: number): void {
    const job = this.owned(owner, id);
    if (cols < 10 || cols > 300 || rows < 2 || rows > 100) return;
    job.process?.resize(cols, rows);
  }

  cancel(owner: object, id: string): void {
    const job = this.owned(owner, id);
    if (running(job.task)) this.finish(job, "cancelled", "安装已取消");
  }

  detach(owner: object): void {
    const job = this.installation;
    if (job?.owner === owner && running(job.task)) this.finish(job, "cancelled", "授权连接已断开");
  }

  private owned(owner: object, id: string): Installation {
    const job = this.installation;
    if (!job || job.owner !== owner || job.task.id !== id)
      throw new Error("无权访问此 helper 安装任务");
    return job;
  }

  private async complete(job: Installation, code: number): Promise<void> {
    job.process = undefined;
    job.task.exitCode = code;
    if (!running(job.task)) return;
    if (code !== 0) {
      this.finish(
        job,
        "failed",
        job.failureReason ?? `管理员授权或安装失败（退出码 ${code}），请检查当前授权终端提示后重试`,
      );
      return;
    }
    try {
      const status = await this.deps.inspect();
      if (!running(job.task)) return;
      this.finish(
        job,
        status.ready ? "succeeded" : "failed",
        status.ready ? null : status.reason || "helper 安装完成但网络隔离验证未通过",
      );
    } catch {
      this.finish(job, "failed", "helper 验证失败");
    }
  }

  private finish(job: Installation, phase: HelperInstallTask["phase"], error: string | null): void {
    if (!running(job.task)) return;
    job.task = { ...job.task, phase, error };
    job.settling = true;
    job.abort.abort();
    clearTimeout(job.timer);
    job.output = undefined;
    void this.settle(job);
  }

  private async settle(job: Installation): Promise<void> {
    try {
      await Promise.all([job.process?.kill(), job.preparation]);
      await job.cleanup?.();
      await job.prepared?.cleanup();
      job.process = undefined;
      job.prepared = undefined;
      job.cleanup = undefined;
      job.settling = false;
      job.timer = setTimeout(() => {
        if (this.installation === job) this.installation = null;
      }, this.deps.retentionMs ?? 60_000);
      job.timer.unref?.();
    } catch {
      // Fail closed: do not allow another root transaction when shutdown was not confirmed.
      job.task.error = "授权进程或临时文件尚未完成清理，暂时无法重新安装";
    }
  }
}
