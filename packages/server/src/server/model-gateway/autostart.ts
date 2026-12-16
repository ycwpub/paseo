import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { writePrivateFileAtomic } from "../private-files.js";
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
  async register() {
    if (process.platform === "linux") return this.registerSystemd();
    await mkdir(path.dirname(this.unitFile), { recursive: true, mode: 0o700 });
    const args = [
      await gatewayRuntimePython(this.directory),
      path.join(this.directory, "runner.py"),
    ];
    await writePrivateFileAtomic(
      this.unitFile,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>${xml(this.label)}</string>
<key>ProgramArguments</key><array>${args.map((arg) => "<string>" + xml(arg) + "</string>").join("")}</array>
<key>WorkingDirectory</key><string>${xml(this.directory)}</string>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>10</integer>
<key>StandardOutPath</key><string>${xml(path.join(this.directory, "service.log"))}</string>
<key>StandardErrorPath</key><string>${xml(path.join(this.directory, "service.log"))}</string>
</dict></plist>`,
    );
  }
  private async registerSystemd() {
    await mkdir(path.dirname(this.unitFile), { recursive: true, mode: 0o700 });
    const python = await gatewayRuntimePython(this.directory);
    const runner = path.join(this.directory, "runner.py");
    const log = path.join(this.directory, "service.log");
    await writePrivateFileAtomic(
      this.unitFile,
      `[Unit]\nDescription=LiteLLM model gateway\n\n[Service]\nExecStart=${systemdCommandQuote(python)} ${systemdCommandQuote(runner)}\nWorkingDirectory=${systemdQuote(this.directory)}\nRestart=always\nRestartSec=10\nStandardOutput=append:${log.replaceAll("%", "%%")}\nStandardError=append:${log.replaceAll("%", "%%")}\n\n[Install]\nWantedBy=default.target\n`,
    );
    await exec("systemctl", ["--user", "daemon-reload"]);
    await exec("systemctl", ["--user", "enable", this.label]);
  }
  async start() {
    if (process.platform === "linux") {
      await readFile(this.unitFile);
      // Reload restored units too, so rollback cannot start the replacement interpreter.
      await exec("systemctl", ["--user", "daemon-reload"]);
      await exec("systemctl", ["--user", "start", this.label]);
      return;
    }
    await readFile(this.unitFile);
    if (await this.running()) return;
    try {
      await exec("/bin/launchctl", ["bootstrap", this.domain, this.unitFile]);
    } catch {
      await exec("/bin/launchctl", ["kickstart", "-k", this.domain + "/" + this.label]);
    }
  }
  async stop() {
    if (process.platform === "linux") {
      try {
        await exec("systemctl", ["--user", "stop", this.label]);
      } catch {
        if (await this.running()) throw new Error("无法停止本机模型代理");
      }
      return;
    }
    try {
      await exec("/bin/launchctl", ["bootout", this.domain + "/" + this.label]);
    } catch {
      if (await this.running()) throw new Error("无法停止本机模型代理");
    }
    for (let attempt = 0; attempt < 30; attempt++) {
      const present = await exec("/bin/launchctl", ["print", this.domain + "/" + this.label]).then(
        () => true,
        () => false,
      );
      if (!present) return;
      await sleep(100);
    }
    throw new Error("停止模型代理超时，请检查登录服务状态。");
  }
}
