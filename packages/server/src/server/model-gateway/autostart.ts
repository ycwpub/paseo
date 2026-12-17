import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { writePrivateFileAtomic } from "../private-files.js";
import {
  GatewayInstallError,
  gatewayCommandError,
  sanitizeDiagnostic,
  type GatewayFailureStage,
} from "./errors.js";
import { gatewayLabel } from "./paths.js";
import { gatewayRuntimePython } from "./installer.js";

const exec = promisify(execFile);
const xml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const systemdQuote = (value: string) =>
  '"' + value.replaceAll("%", "%%").replaceAll("\\", "\\\\").replaceAll('"', '\\"') + '"';
const systemdCommandQuote = (value: string) => systemdQuote(value).replaceAll("$", () => "$$");
// WorkingDirectory is parsed as a path, not a shell-like quoted string. Quoting it
// makes systemd reject the unit with "path is not absolute".
const systemdPath = (value: string) => value.replaceAll("%", "%%");

export class GatewayAutostart {
  constructor(
    readonly directory: string,
    readonly userHome: string,
    readonly label = gatewayLabel(),
  ) {}
  get unitFile() {
    return process.platform === "linux"
      ? path.join(this.userHome, ".config", "systemd", "user", this.label + ".service")
      : path.join(this.userHome, "Library", "LaunchAgents", this.label + ".plist");
  }
  private get domain() {
    return `gui/${process.getuid!()}`;
  }
  async running() {
    if (process.platform === "linux") {
      try {
        const result = await exec("systemctl", ["--user", "is-active", this.label]);
        return result.stdout.trim() === "active";
      } catch {
        return false;
      }
    }
    try {
      const result = await exec("/bin/launchctl", ["print", this.domain + "/" + this.label]);
      return /state = running/.test(result.stdout);
    } catch {
      return false;
    }
  }
  async previewUnit() {
    const python = await gatewayRuntimePython(this.directory);
    const runner = path.join(this.directory, "runner.py");
    if (process.platform === "linux") {
      const log = path.join(this.directory, "service.log");
      return `[Unit]\nDescription=LiteLLM model gateway\n\n[Service]\nExecStart=${systemdCommandQuote(python)} ${systemdCommandQuote(runner)}\nWorkingDirectory=${systemdPath(this.directory)}\nRestart=always\nRestartSec=10\nStandardOutput=append:${systemdPath(log)}\nStandardError=append:${systemdPath(log)}\n\n[Install]\nWantedBy=default.target\n`;
    }
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>${xml(this.label)}</string>
<key>ProgramArguments</key><array>${[python, runner]
      .map((arg) => "<string>" + xml(arg) + "</string>")
      .join("")}</array>
<key>WorkingDirectory</key><string>${xml(this.directory)}</string>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>10</integer>
<key>StandardOutPath</key><string>${xml(path.join(this.directory, "service.log"))}</string>
<key>StandardErrorPath</key><string>${xml(path.join(this.directory, "service.log"))}</string>
</dict></plist>`;
  }
  async register() {
    await mkdir(path.dirname(this.unitFile), { recursive: true, mode: 0o700 });
    await writePrivateFileAtomic(this.unitFile, await this.previewUnit());
    if (process.platform !== "linux") return;
    await this.verifySystemdUnit(this.unitFile);
    await this.systemctl(["daemon-reload"], "unit", "重新加载 systemd 用户服务失败");
    await this.systemctl(["enable", this.label], "unit", "启用登录自启服务失败");
  }
  private async systemctl(args: string[], stage: GatewayFailureStage, failureMessage: string) {
    try {
      return await exec("systemctl", ["--user", ...args], {
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
      });
    } catch (error) {
      throw gatewayCommandError("systemctl", ["--user", ...args], error, {
        stage,
        message: failureMessage,
      });
    }
  }
  private async verifySystemdUnit(file: string) {
    try {
      await exec("systemd-analyze", ["--user", "verify", file], {
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
      });
    } catch (error) {
      throw gatewayCommandError("systemd-analyze", ["--user", "verify", file], error, {
        stage: "unit",
        message: "生成的 systemd unit 校验失败，请检查自启路径配置",
      });
    }
  }
  async verifyPreviewUnit(): Promise<{ ok: boolean; message: string }> {
    if (process.platform !== "linux") {
      return { ok: true, message: "macOS 使用 LaunchAgent，无需 systemd 校验" };
    }
    const unit = await this.previewUnit();
    const workingDirectory = /^WorkingDirectory=(.*)$/m.exec(unit)?.[1] ?? "";
    if (!workingDirectory.startsWith("/") || workingDirectory.startsWith('"')) {
      return { ok: false, message: "WorkingDirectory 必须是无外层引号的绝对路径" };
    }
    let temp: string | undefined;
    try {
      temp = await mkdtemp(path.join(tmpdir(), "paseo-gateway-unit-"));
      const file = path.join(temp, `${this.label}.service`);
      await writeFile(file, unit, { mode: 0o600 });
      await exec("systemd-analyze", ["--user", "verify", file], {
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
      });
      return { ok: true, message: "systemd unit 校验通过" };
    } catch (error) {
      const file = temp ? path.join(temp, `${this.label}.service`) : this.label;
      const failure = gatewayCommandError("systemd-analyze", ["--user", "verify", file], error, {
        stage: "unit",
        message: "systemd unit 校验失败",
      });
      return {
        ok: false,
        message: sanitizeDiagnostic(
          [failure.message, failure.detail].filter(Boolean).join("："),
          [],
          2_000,
        ),
      };
    } finally {
      if (temp) await rm(temp, { recursive: true, force: true });
    }
  }
  async diagnostics(): Promise<string> {
    const read = async (command: string, args: string[]) => {
      try {
        const result = await exec(command, args, { timeout: 10_000, maxBuffer: 512 * 1024 });
        return sanitizeDiagnostic(
          [result.stdout, result.stderr].filter(Boolean).join("\n"),
          [],
          4_000,
        );
      } catch (error) {
        const info =
          error && typeof error === "object"
            ? (error as { stderr?: unknown; stdout?: unknown; message?: unknown })
            : {};
        return sanitizeDiagnostic(
          [info.stderr, info.stdout, info.message]
            .filter((value): value is string => typeof value === "string" && value.length > 0)
            .join("\n"),
          [],
          4_000,
        );
      }
    };
    if (process.platform === "linux") {
      const [status, journal] = await Promise.all([
        read("systemctl", ["--user", "status", this.label, "--no-pager"]),
        read("journalctl", ["--user", "-u", this.label, "-n", "80", "--no-pager"]),
      ]);
      return [status && `systemctl status:\n${status}`, journal && `journalctl:\n${journal}`]
        .filter(Boolean)
        .join("\n\n");
    }
    const status = await read("/bin/launchctl", ["print", this.domain + "/" + this.label]);
    return status ? `launchctl print:\n${status}` : "";
  }
  async start() {
    if (process.platform === "linux") {
      await readFile(this.unitFile);
      // Reload restored units too, so rollback cannot start the replacement interpreter.
      await this.systemctl(["daemon-reload"], "unit", "重新加载 systemd 用户服务失败");
      await this.systemctl(
        ["start", this.label],
        "start",
        "模型代理服务启动失败，请查看日志和诊断信息",
      );
      return;
    }
    await readFile(this.unitFile);
    if (await this.running()) return;
    try {
      await exec("/bin/launchctl", ["bootstrap", this.domain, this.unitFile], {
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
      });
    } catch {
      try {
        await exec("/bin/launchctl", ["kickstart", "-k", this.domain + "/" + this.label], {
          timeout: 30_000,
          maxBuffer: 1024 * 1024,
        });
      } catch (error) {
        throw gatewayCommandError(
          "/bin/launchctl",
          ["kickstart", "-k", this.domain + "/" + this.label],
          error,
          { stage: "start", message: "模型代理服务启动失败，请查看日志和诊断信息" },
        );
      }
    }
  }
  async stop() {
    if (process.platform === "linux") {
      try {
        await exec("systemctl", ["--user", "stop", this.label]);
      } catch {
        if (await this.running()) {
          throw new GatewayInstallError("无法停止本机模型代理", { stage: "start" });
        }
      }
      return;
    }
    try {
      await exec("/bin/launchctl", ["bootout", this.domain + "/" + this.label]);
    } catch {
      if (await this.running()) {
        throw new GatewayInstallError("无法停止本机模型代理", { stage: "start" });
      }
    }
    for (let attempt = 0; attempt < 30; attempt++) {
      const present = await exec("/bin/launchctl", ["print", this.domain + "/" + this.label]).then(
        () => true,
        () => false,
      );
      if (!present) return;
      await sleep(100);
    }
    throw new GatewayInstallError("停止模型代理超时，请检查登录服务状态。", { stage: "start" });
  }
}
