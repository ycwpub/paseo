import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { writePrivateFileAtomic } from "../private-files.js";
import { gatewayLabel } from "./paths.js";

const exec = promisify(execFile);
const xml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
export class GatewayAutostart {
  constructor(
    readonly directory: string,
    readonly userHome: string,
    readonly label = gatewayLabel(),
  ) {}
  get plist() {
    return path.join(this.userHome, "Library/LaunchAgents", this.label + ".plist");
  }
  private get domain() {
    return `gui/${process.getuid!()}`;
  }
  async running() {
    try {
      const result = await exec("/bin/launchctl", ["print", this.domain + "/" + this.label]);
      return /state = running/.test(result.stdout);
    } catch {
      return false;
    }
  }
  async register() {
    await mkdir(path.dirname(this.plist), { recursive: true, mode: 0o700 });
    const args = [
      path.join(this.directory, "venv/bin/python"),
      path.join(this.directory, "runner.py"),
    ];
    await writePrivateFileAtomic(
      this.plist,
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
  async start() {
    await readFile(this.plist);
    if (await this.running()) return;
    try {
      await exec("/bin/launchctl", ["bootstrap", this.domain, this.plist]);
    } catch {
      await exec("/bin/launchctl", ["kickstart", "-k", this.domain + "/" + this.label]);
    }
  }
  async stop() {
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
