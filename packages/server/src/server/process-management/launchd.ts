import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { ProcessConfig } from "@getpaseo/protocol/process-management";
import { writeFileAtomic } from "../atomic-file.js";
import { prepareFerry, ferryEnvironment, assertFerryControl } from "./ferry.js";

const exec = promisify(execFile);
const xml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const launchdLabel = (home: string, id: string) =>
  `sh.paseo.service.${createHash("sha256").update(home).digest("hex").slice(0, 16)}.${id}`;
export function workerArguments(home: string, id: string): string[] {
  return import.meta.url.endsWith(".ts")
    ? [
        "--import",
        "tsx",
        fileURLToPath(new URL("./worker-entrypoint.ts", import.meta.url)),
        home,
        id,
      ]
    : [fileURLToPath(new URL("./worker-entrypoint.js", import.meta.url)), home, id];
}
export function workerWorkingDirectory(home: string): string {
  // Dev runs TypeScript via tsx and needs a cwd that resolves tsx; production may run
  // from app.asar, where an asar-internal path is not a valid OS cwd.
  return import.meta.url.endsWith(".ts")
    ? fileURLToPath(new URL("../../..", import.meta.url))
    : home;
}
export function launchdPlist(home: string, config: ProcessConfig & { id: string }): string {
  const args = [process.execPath, ...workerArguments(home, config.id), "--login"];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>${xml(launchdLabel(home, config.id))}</string><key>ProgramArguments</key><array>${args.map((arg) => `<string>${xml(arg)}</string>`).join("")}</array><key>WorkingDirectory</key><string>${xml(workerWorkingDirectory(home))}</string><key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml([dirname(process.execPath), "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"))}</string></dict><key>RunAtLoad</key><true/><key>KeepAlive</key><false/><key>ThrottleInterval</key><integer>10</integer><key>StandardErrorPath</key><string>${xml(join(home, "services", config.id, "worker.stderr.log"))}</string></dict></plist>\n`;
}
export class LaunchdAdapter {
  constructor(private readonly home: string) {}
  path(id: string) {
    return join(homedir(), "Library", "LaunchAgents", `${launchdLabel(this.home, id)}.plist`);
  }
  async configure(config: ProcessConfig & { id: string }) {
    if (config.kind === "ferry") {
      await new NativeFerryLaunchd(this.home).configure(config);
      return;
    }
    if (process.platform !== "darwin") {
      if (config.autoStart) throw new Error("Login autostart is only supported on macOS");
      return;
    }
    if (!config.autoStart) {
      await this.remove(config.id);
      return;
    }
    // Registration takes effect at the next login. Do not bootstrap here: saving must not start it.
    await writeFileAtomic(this.path(config.id), launchdPlist(this.home, config), undefined, 0o600);
    await exec("plutil", ["-lint", this.path(config.id)], { timeout: 5000 });
  }
  async remove(id: string) {
    if (process.platform !== "darwin") return;
    const target = `gui/${process.getuid?.()}/${launchdLabel(this.home, id)}`;
    const loaded = await exec("launchctl", ["print", target], { timeout: 5000 }).then(
      () => true,
      (error) => {
        if (error.code === 113 || error.code === 3) return false;
        if (/Could not find service/.test(error.stderr ?? "")) return false;
        throw error;
      },
    );
    if (loaded) await exec("launchctl", ["bootout", target], { timeout: 10000 });
    await fs.rm(this.path(id), { force: true });
    await new NativeFerryLaunchd(this.home).remove(id);
  }
}

export const nativeFerryLabel = (home: string, id: string) => `${launchdLabel(home, id)}.ferry`;
export function nativeFerryPlist(home: string, config: ProcessConfig & { id: string }): string {
  const env = ferryEnvironment(home, config.id);
  const args = [config.executable!, "__daemon", "--port", String(config.port)];
  return `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>${xml(nativeFerryLabel(home, config.id))}</string><key>ProgramArguments</key><array>${args.map((arg) => `<string>${xml(arg)}</string>`).join("")}</array><key>WorkingDirectory</key><string>${xml(config.cwd)}</string><key>EnvironmentVariables</key><dict><key>HOME</key><string>${xml(env.HOME!)}</string><key>FERRY_HOME</key><string>${xml(env.FERRY_HOME!)}</string><key>PATH</key><string>${xml([dirname(process.execPath), "/usr/local/bin", "/usr/bin", "/bin"].join(":"))}</string></dict><key>RunAtLoad</key><true/><key>KeepAlive</key><false/><key>StandardErrorPath</key><string>${xml(join(home, "services", config.id, "ferry-native.stderr.log"))}</string></dict></plist>`;
}
export class NativeFerryLaunchd {
  constructor(private readonly home: string) {}
  path(id: string) {
    return join(homedir(), "Library", "LaunchAgents", `${nativeFerryLabel(this.home, id)}.plist`);
  }
  private target(id: string) {
    return `gui/${process.getuid?.()}/${nativeFerryLabel(this.home, id)}`;
  }
  private async loaded(id: string) {
    return exec("launchctl", ["print", this.target(id)], { timeout: 5000 }).then(
      () => true,
      (error) => {
        if (
          error.code === 113 ||
          error.code === 3 ||
          /Could not find service/.test(error.stderr ?? "")
        )
          return false;
        throw error;
      },
    );
  }
  async configure(config: ProcessConfig & { id: string }) {
    if (process.platform !== "darwin") {
      if (config.autoStart) throw new Error("Native Ferry login autostart requires macOS");
      return;
    }
    if (config.port === 8790) {
      if (config.autoStart || config.autoRestart)
        throw new Error("Shared Ferry port 8790 is read-only");
      await this.remove(config.id);
      await fs.rm(join(this.home, "services", config.id, "ferry-native.plist"), { force: true });
      return;
    }
    await prepareFerry(this.home, config.id);
    const content = nativeFerryPlist(this.home, config);
    const privatePath = join(this.home, "services", config.id, "ferry-native.plist");
    await writeFileAtomic(privatePath, content, undefined, 0o600);
    await exec("plutil", ["-lint", privatePath], { timeout: 5000 });
    if (config.autoStart) await writeFileAtomic(this.path(config.id), content, undefined, 0o600);
    else await this.remove(config.id);
  }
  async start(config: ProcessConfig & { id: string }) {
    assertFerryControl(config);
    if (await this.loaded(config.id))
      await exec("launchctl", ["kickstart", this.target(config.id)], { timeout: 10000 });
    else
      await exec(
        "launchctl",
        [
          "bootstrap",
          `gui/${process.getuid?.()}`,
          join(this.home, "services", config.id, "ferry-native.plist"),
        ],
        { timeout: 10000 },
      );
  }
  async stop(id: string) {
    if (process.platform === "darwin" && (await this.loaded(id)))
      await exec("launchctl", ["bootout", this.target(id)], { timeout: 10000 });
  }
  async remove(id: string) {
    if (process.platform !== "darwin") return;
    await this.stop(id);
    await fs.rm(this.path(id), { force: true });
  }
}
