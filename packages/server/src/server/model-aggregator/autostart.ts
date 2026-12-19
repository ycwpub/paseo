import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { writePrivateFileAtomic } from "../private-files.js";
import { aggregatorLabel, aggregatorServiceUnitFile } from "./paths.js";

const exec = promisify(execFile);

const xmlEscape = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const systemdQuote = (value: string) =>
  '"' + value.replaceAll("%", "%%").replaceAll("\\", "\\\\").replaceAll('"', '\\"') + '"';

export interface UnitRenderOptions {
  nodePath: string;
  runnerPath: string;
  runtimePath: string;
  outLog: string;
  errLog: string;
  label: string;
  /** Extra environment variables resolved at install time (for target auth envKey). */
  environment?: Record<string, string>;
}

function envEntries(environment?: Record<string, string>): Array<[string, string]> {
  return Object.entries(environment ?? {})
    .filter(([key, value]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && value.trim().length > 0)
    .sort(([a], [b]) => a.localeCompare(b));
}

export function renderLaunchAgent(options: UnitRenderOptions): string {
  const args = [options.nodePath, options.runnerPath];
  const extraEnv = envEntries(options.environment)
    .map(([key, value]) => `<key>${xmlEscape(key)}</key><string>${xmlEscape(value)}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${xmlEscape(options.label)}</string>
<key>ProgramArguments</key><array>${args
    .map((arg) => `<string>${xmlEscape(arg)}</string>`)
    .join("")}</array>
<key>EnvironmentVariables</key><dict><key>AGGREGATOR_RUNTIME</key><string>${xmlEscape(
    options.runtimePath,
  )}</string>${extraEnv ? `\n${extraEnv}` : ""}</dict>
<key>WorkingDirectory</key><string>${xmlEscape(path.dirname(options.runnerPath))}</string>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>5</integer>
<key>StandardOutPath</key><string>${xmlEscape(options.outLog)}</string>
<key>StandardErrorPath</key><string>${xmlEscape(options.errLog)}</string>
</dict></plist>
`;
}

export function renderSystemdUnit(options: UnitRenderOptions): string {
  const command = `${systemdQuote(options.nodePath)} ${systemdQuote(options.runnerPath)}`;
  const extraEnv = envEntries(options.environment)
    .map(([key, value]) => `\nEnvironment=${systemdQuote(`${key}=${value}`)}`)
    .join("");
  return `[Unit]
Description=Paseo transparent model aggregator
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=${command}
WorkingDirectory=${options.runnerPath.replaceAll("%", "%%").replace(/\/[^/]*$/, "")}
Environment=AGGREGATOR_RUNTIME=${options.runtimePath}${extraEnv}
Restart=always
RestartSec=3
StandardOutput=append:${options.outLog}
StandardError=append:${options.errLog}

[Install]
WantedBy=default.target
`;
}

export class AggregatorAutostart {
  readonly label: string;
  readonly unitFile: string;

  constructor(
    readonly userHome: string,
    label: string = aggregatorLabel(),
  ) {
    this.label = label;
    this.unitFile = aggregatorServiceUnitFile(userHome, label);
  }

  private get domain(): string {
    return `gui/${process.getuid?.() ?? 0}`;
  }

  render(options: Omit<UnitRenderOptions, "label">): string {
    return process.platform === "linux"
      ? renderSystemdUnit({ ...options, label: this.label })
      : renderLaunchAgent({ ...options, label: this.label });
  }

  async writeUnit(options: Omit<UnitRenderOptions, "label">): Promise<void> {
    await mkdir(path.dirname(this.unitFile), { recursive: true, mode: 0o700 });
    await writePrivateFileAtomic(this.unitFile, this.render(options));
  }

  async isRunning(): Promise<boolean> {
    if (process.platform === "linux") {
      try {
        const result = await exec("systemctl", ["--user", "is-active", this.label]);
        return result.stdout.trim() === "active";
      } catch {
        return false;
      }
    }
    try {
      const result = await exec("/bin/launchctl", ["print", `${this.domain}/${this.label}`]);
      return /state = running/.test(result.stdout);
    } catch {
      return false;
    }
  }

  async isEnabled(): Promise<boolean> {
    if (process.platform === "linux") {
      try {
        const result = await exec("systemctl", ["--user", "is-enabled", this.label]);
        return /enabled/.test(result.stdout.trim());
      } catch {
        return false;
      }
    }
    // On macOS a loaded agent is effectively enabled.
    try {
      await exec("/bin/launchctl", ["print", `${this.domain}/${this.label}`]);
      return true;
    } catch {
      return false;
    }
  }

  async lingerEnabled(): Promise<boolean | undefined> {
    if (process.platform !== "linux") return undefined;
    try {
      const user = process.env.USER ?? process.env.LOGNAME;
      const result = await exec("loginctl", ["show-user", user ?? "", "-p", "Linger", "--value"]);
      return result.stdout.trim() === "yes";
    } catch {
      return undefined;
    }
  }

  async register(): Promise<void> {
    if (process.platform === "linux") {
      await this.systemctl(["daemon-reload"], "重新加载 systemd 用户服务失败");
      await this.systemctl(["enable", this.label], "启用聚合代理登录自启失败");
    }
    // macOS plist is loaded by start(); writing it is enough for registration.
  }

  async start(): Promise<void> {
    if (process.platform === "linux") {
      await this.systemctl(["daemon-reload"], "重新加载 systemd 用户服务失败");
      await this.systemctl(["start", this.label], "聚合代理启动失败，请查看日志");
      return;
    }
    try {
      await exec("/bin/launchctl", ["bootstrap", this.domain, this.unitFile], { timeout: 30_000 });
    } catch {
      try {
        await exec("/bin/launchctl", ["kickstart", "-k", `${this.domain}/${this.label}`], {
          timeout: 30_000,
        });
      } catch (error) {
        throw new Error(`聚合代理启动失败：${(error as Error).message}`, { cause: error });
      }
    }
  }

  async stop(): Promise<void> {
    if (process.platform === "linux") {
      try {
        await exec("systemctl", ["--user", "stop", this.label]);
      } catch {
        /* already stopped */
      }
      return;
    }
    try {
      await exec("/bin/launchctl", ["bootout", `${this.domain}/${this.label}`]);
    } catch {
      /* not loaded */
    }
    for (let i = 0; i < 30; i++) {
      const present = await exec("/bin/launchctl", ["print", `${this.domain}/${this.label}`]).then(
        () => true,
        () => false,
      );
      if (!present) return;
      await sleep(100);
    }
  }

  async disableAndRemove(): Promise<void> {
    await this.stop();
    if (process.platform === "linux") {
      try {
        await this.systemctl(["disable", this.label], "禁用聚合代理自启失败");
      } catch {
        /* ignore */
      }
    }
    const { rm } = await import("node:fs/promises");
    await rm(this.unitFile, { force: true });
  }

  private async systemctl(args: string[], message: string): Promise<void> {
    try {
      await exec("systemctl", ["--user", ...args], { timeout: 30_000, maxBuffer: 1024 * 1024 });
    } catch (error) {
      const detail =
        (error as { stderr?: string; message?: string }).stderr || (error as Error).message;
      throw new Error(`${message}：${String(detail).trim()}`, { cause: error });
    }
  }
}
