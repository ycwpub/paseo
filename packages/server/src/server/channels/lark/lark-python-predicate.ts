import { execFile } from "node:child_process";

const DEFAULT_PYTHON_PATH = process.platform === "win32" ? "python" : "python3";
const DEFAULT_TIMEOUT_MS = 5_000;

export interface LarkPythonPredicateOptions {
  pythonPath?: string;
  timeoutMs?: number;
  /** Tree rules reject execution failures; legacy callers retain non-match behavior. */
  throwOnError?: boolean;
}

function buildPredicateScript(script: string): string {
  // The user-provided snippet runs at the top level of this wrapper. It reads
  // the target string from `value` and must assign a boolean to `result`.
  return [
    "import json, sys",
    "value = json.load(sys.stdin)",
    "result = None",
    script,
    "if not isinstance(result, bool):",
    "    raise TypeError('python rule must assign a bool to result')",
    "print('true' if result else 'false')",
  ].join("\n");
}

/**
 * Runs a user-provided Python predicate asynchronously. The script receives the
 * target string via stdin (JSON) in the `value` variable and must assign a
 * boolean to `result`. Any error, timeout, or non-boolean result is treated as
 * a non-match so a broken rule never blocks message processing.
 */
export async function evaluateLarkPythonPredicate(
  script: string,
  input: string,
  options: LarkPythonPredicateOptions = {},
): Promise<boolean> {
  const pythonPath = options.pythonPath ?? DEFAULT_PYTHON_PATH;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const settle = (error: Error | null, match: boolean) => {
      if (error && options.throwOnError) reject(error);
      else resolve(match);
    };
    const child = execFile(
      pythonPath,
      ["-c", buildPredicateScript(script)],
      { timeout: timeoutMs, encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 },
      (error, stdout, stderr) => {
        if (options.throwOnError && (error || !["true", "false"].includes(stdout.trim()))) {
          const lastErrorLine = stderr.trim().split(/\r?\n/u).at(-1)?.slice(0, 240);
          const reason = error?.killed
            ? `timed out or terminated (${error.signal ?? "unknown signal"})`
            : lastErrorLine ||
              (error
                ? `exit ${String(error.code ?? error.signal ?? "failed")}`
                : "invalid boolean output");
          settle(new Error(`Python rule failed: ${reason}`), false);
        } else settle(null, !error && stdout.trim() === "true");
      },
    );
    child.stdin?.on("error", (error) => settle(error, false));
    child.stdin?.end(JSON.stringify(input));
  });
}
