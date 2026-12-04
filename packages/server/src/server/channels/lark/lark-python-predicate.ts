import { spawnSync } from "node:child_process";

const DEFAULT_PYTHON_PATH = process.platform === "win32" ? "python" : "python3";
const DEFAULT_TIMEOUT_MS = 2_000;

export interface LarkPythonPredicateOptions {
  pythonPath?: string;
  timeoutMs?: number;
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
 * Runs a user-provided Python predicate synchronously. The script receives the
 * target string via stdin (JSON) in the `value` variable and must assign a
 * boolean to `result`. Any error, timeout, or non-boolean result is treated as
 * a non-match so a broken rule never blocks message processing.
 */
export function evaluateLarkPythonPredicate(
  script: string,
  input: string,
  options: LarkPythonPredicateOptions = {},
): boolean {
  const pythonPath = options.pythonPath ?? DEFAULT_PYTHON_PATH;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let result: ReturnType<typeof spawnSync>;
  try {
    result = spawnSync(pythonPath, ["-c", buildPredicateScript(script)], {
      input: JSON.stringify(input),
      timeout: timeoutMs,
      encoding: "utf8",
      windowsHide: true,
      maxBuffer: 64 * 1024,
    });
  } catch {
    return false;
  }
  if (result.error || result.status !== 0) {
    return false;
  }
  return String(result.stdout ?? "").trim() === "true";
}
