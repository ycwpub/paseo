import { execFile, spawn } from "node:child_process";
import { mkdtemp, open, rm, writeFile, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface DoubaoProcessOptions {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  input?: string;
  signal?: AbortSignal;
  timeoutMs: number;
  maxOutputBytes?: number;
  onLine?: (line: string) => void;
}

export interface DoubaoProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

export class DoubaoProcessOwnershipError extends Error {
  constructor() {
    super("Doubao invocation process group did not exit after cancellation");
  }
}

async function groupIsAlive(pid: number): Promise<boolean> {
  // macOS can report EPERM for a group containing only orphaned zombies.
  // Inspect runnable members rather than mistaking kill(0) for process liveness.
  const { stdout } = await execFileAsync("ps", ["-axo", "pid=,pgid=,stat="], {
    timeout: 1000,
    maxBuffer: 4 * 1024 * 1024,
  }).catch(() => {
    throw new DoubaoProcessOwnershipError();
  });
  return stdout.split("\n").some((line) => {
    const [, group, state] = line.trim().split(/\s+/);
    return Number(group) === pid && !!state && !state.startsWith("Z");
  });
}

async function cleanupGroup(pid: number): Promise<void> {
  if (!(await groupIsAlive(pid))) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    if (await groupIsAlive(pid)) throw new DoubaoProcessOwnershipError();
    return;
  }
  const deadline = Date.now() + 2000;
  while (await groupIsAlive(pid)) {
    if (Date.now() >= deadline) throw new DoubaoProcessOwnershipError();
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  }
}

/** Owns only this CLI invocation, never the shared Doubao service. */
export async function runDoubaoProcess(
  options: DoubaoProcessOptions,
): Promise<DoubaoProcessResult> {
  if (process.platform === "win32") {
    throw new Error("Doubao provider currently requires a POSIX daemon host");
  }
  options.signal?.throwIfAborted();
  // On POSIX Node's "pipe" stdin is a socket pair; Doubao accepts only terminal/FIFO/file.
  const inputRoot = await mkdtemp(join(tmpdir(), "paseo-doubao-input-"));
  let inputFile: FileHandle | undefined;
  try {
    const inputPath = join(inputRoot, "prompt");
    await writeFile(inputPath, options.input ?? "", { mode: 0o600 });
    inputFile = await open(inputPath, "r");
    options.signal?.throwIfAborted();
    return await runWithInputFile(options, inputFile.fd);
  } finally {
    await inputFile?.close();
    await rm(inputRoot, { recursive: true, force: true });
  }
}

function runWithInputFile(
  options: DoubaoProcessOptions,
  inputFd: number,
): Promise<DoubaoProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: options.env,
      stdio: [inputFd, "pipe", "pipe"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    // The numeric stdin descriptor selects Node's generic overload, but both outputs are pipes.
    const stdoutStream = child.stdout!;
    const stderrStream = child.stderr!;
    stdoutStream.setEncoding("utf8");
    stderrStream.setEncoding("utf8");
    let stdout = "";
    let pending = "";
    let stderr = "";
    let outputBytes = 0;
    let failure: Error | null = null;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const limit = options.maxOutputBytes ?? 16 * 1024 * 1024;

    function kill(signal: NodeJS.Signals): void {
      if (!child.pid) return;
      try {
        if (process.platform !== "win32") process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
          failure ??= error instanceof Error ? error : new Error(String(error));
        }
      }
    }
    function fail(error: Error): void {
      if (failure) return;
      failure = error;
      kill("SIGTERM");
      killTimer = setTimeout(() => kill("SIGKILL"), 1000);
    }
    function deliverLines(final = false): void {
      let newline = pending.indexOf("\n");
      while (newline !== -1) {
        const line = pending.slice(0, newline).replace(/\r$/, "");
        pending = pending.slice(newline + 1);
        if (line.trim()) options.onLine?.(line);
        newline = pending.indexOf("\n");
      }
      if (final && pending.trim()) {
        options.onLine?.(pending);
        pending = "";
      }
    }
    const abort = () => fail(new Error("Doubao operation aborted"));
    const timer = setTimeout(
      () => fail(new Error(`Doubao operation timed out after ${options.timeoutMs}ms`)),
      options.timeoutMs,
    );
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    child.on("error", (error) => {
      failure ??= error;
    });
    stdoutStream.on("data", (text: string) => {
      if (failure) return;
      outputBytes += Buffer.byteLength(text);
      if (outputBytes > limit) {
        fail(new Error("Doubao stdout exceeded output limit"));
        return;
      }
      if (!options.onLine) stdout += text;
      else {
        pending += text;
        try {
          deliverLines();
        } catch (error) {
          fail(error instanceof Error ? error : new Error(String(error)));
        }
      }
    });
    stderrStream.on("data", (text: string) => {
      stderr = (stderr + text).slice(-32768);
    });
    child.once("close", (exitCode) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      options.signal?.removeEventListener("abort", abort);
      if (!failure && options.onLine) {
        try {
          deliverLines(true);
        } catch (error) {
          failure = error instanceof Error ? error : new Error(String(error));
        }
      }
      const finish = async () => {
        if (child.pid && process.platform !== "win32") {
          // Also reclaim background children after normal/nonzero CLI exits.
          // Doubao's shared service owns a separate group and is never targeted.
          await cleanupGroup(child.pid);
        }
        if (failure) throw failure;
        return { stdout, stderr, exitCode };
      };
      void finish().then(resolve, reject);
    });
  });
}
