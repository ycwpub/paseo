import { execCommand } from "@getpaseo/plugin/server";

interface UsageCommandOptions {
  timeoutMs: number;
  maxBufferBytes: number;
}

interface UsageCommandResult {
  stdout: string;
  stderr: string;
}

export type UsageCommandRunner = (
  file: string,
  args: readonly string[],
  options: UsageCommandOptions,
) => Promise<UsageCommandResult>;

export function runUsageCommand(
  file: string,
  args: readonly string[],
  options: UsageCommandOptions,
) {
  return execCommand(file, [...args], {
    timeout: options.timeoutMs,
    maxBuffer: options.maxBufferBytes,
  });
}

export function usageCommandError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const stderr = "stderr" in error && typeof error.stderr === "string" ? error.stderr.trim() : "";
  const compact = (stderr || error.message)
    .replace(/Bearer\s+[A-Za-z0-9._-]+/giu, "Bearer [REDACTED]")
    .replace(/\b[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu, "[REDACTED_JWT]")
    .replace(/\s+/g, " ")
    .trim();
  return compact.length > 300 ? `${compact.slice(0, 297)}...` : compact;
}
