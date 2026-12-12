import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";

export class KeepAwake {
  private child: ChildProcess | undefined;
  private tail = Promise.resolve();
  get supported() {
    return process.platform === "darwin" && existsSync("/usr/bin/caffeinate");
  }
  get active() {
    return this.child !== undefined && !this.child.killed && this.child.exitCode === null;
  }
  set(enabled: boolean, keepDisplay: boolean): Promise<void> {
    const operation = this.tail.then(async () => {
      if (enabled && !this.supported) throw new Error("当前主机不支持 macOS 防休眠。");
      this.close();
      if (!enabled) return undefined;
      const child = spawn(
        "/usr/bin/caffeinate",
        ["-imsu", ...(keepDisplay ? ["-d"] : []), "-w", String(process.pid)],
        { stdio: "ignore" },
      );
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", reject);
      });
      this.child = child;
      child.once("exit", () => {
        if (this.child === child) this.child = undefined;
      });
      return undefined;
    });
    this.tail = operation.catch(() => {});
    return operation;
  }
  close(): void {
    const child = this.child;
    this.child = undefined;
    if (child && !child.killed) child.kill("SIGTERM");
  }
}
