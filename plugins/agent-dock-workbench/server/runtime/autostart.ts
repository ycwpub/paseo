import { execFile } from "node:child_process";
import { access, mkdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createHash } from "node:crypto";

const execute = promisify(execFile);
const xml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
export function renderLaunchAgent(input: {
  label: string;
  entrypoint: string;
  node: string;
  home: string;
  path: string;
  log: string;
}): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>
<key>Label</key><string>${xml(input.label)}</string>
<key>ProgramArguments</key><array>${[input.node, input.entrypoint, "daemon", "start", "--home", input.home].map((value) => `<string>${xml(value)}</string>`).join("")}</array>
<key>EnvironmentVariables</key><dict><key>PASEO_HOME</key><string>${xml(input.home)}</string><key>PATH</key><string>${xml(input.path)}</string></dict>
<key>RunAtLoad</key><true/><key>ProcessType</key><string>Background</string>
<key>StandardOutPath</key><string>${xml(input.log)}</string><key>StandardErrorPath</key><string>${xml(input.log)}</string>
</dict></plist>\n`;
}

export class Autostart {
  readonly label: string;
  readonly file: string;
  private readonly realHome: string;
  constructor(
    readonly daemonHome: string,
    private readonly options: {
      platform?: NodeJS.Platform;
      realHome?: string;
      launchctl?: (args: string[]) => Promise<void>;
    } = {},
  ) {
    this.realHome = options.realHome ?? homedir();
    this.label = `com.paseo.workbench.${createHash("sha256").update(path.resolve(daemonHome)).digest("hex").slice(0, 12)}`;
    this.file = path.join(this.realHome, "Library/LaunchAgents", `${this.label}.plist`);
  }
  private reason(): string | undefined {
    if ((this.options.platform ?? process.platform) !== "darwin")
      return "目前只支持 macOS 登录启动。";
    const relative = path.relative(this.realHome, path.resolve(this.daemonHome));
    if (
      relative.startsWith(`..${path.sep}`) ||
      relative === ".." ||
      path.isAbsolute(relative) ||
      /(?:^|[\\/])(?:\.dev|agent-dock-sandbox)(?:[\\/]|$)/.test(this.daemonHome)
    )
      return "隔离沙箱不能注册系统登录项。";
  }
  status() {
    const reason = this.reason();
    return {
      supported: !reason,
      enabled: !reason && existsSync(this.file),
      reason,
      plistPath: !reason ? this.file : undefined,
    };
  }
  async set(enabled: boolean, entrypoint?: string): Promise<ReturnType<Autostart["status"]>> {
    const reason = this.reason();
    if (reason) throw new Error(reason);
    const domain = `gui/${process.getuid?.() ?? 0}`;
    const launchctl =
      this.options.launchctl ??
      (async (args: string[]) => {
        await execute("/bin/launchctl", args, { timeout: 15000 });
      });
    if (!enabled) {
      await launchctl(["bootout", `${domain}/${this.label}`]).catch(() => {});
      await rm(this.file, { force: true });
      return this.status();
    }
    if (!entrypoint || !path.isAbsolute(entrypoint))
      throw new Error("提供当前 Paseo CLI 的绝对入口路径。");
    await access(entrypoint);
    await mkdir(path.dirname(this.file), { recursive: true });
    await mkdir(this.daemonHome, { recursive: true });
    await writeFile(
      this.file,
      renderLaunchAgent({
        label: this.label,
        entrypoint,
        node: process.execPath,
        home: this.daemonHome,
        path: process.env.PATH ?? "/usr/bin:/bin",
        log: path.join(this.daemonHome, "autostart.log"),
      }),
      { mode: 0o600 },
    );
    await launchctl(["bootout", `${domain}/${this.label}`]).catch(() => {});
    try {
      await launchctl(["bootstrap", domain, this.file]);
    } catch (error) {
      throw new Error(
        `登录项已保存，下次登录生效；当前加载失败：${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    return this.status();
  }
}
