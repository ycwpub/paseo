// Kept apart from terminal.ts so the daemon can resolve the shell without loading node-pty.
export function resolveDefaultTerminalShell(
  options: { platform?: NodeJS.Platform; env?: Record<string, string | undefined> } = {},
): string {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;

  if (platform === "win32") {
    return env.ComSpec || env.COMSPEC || "C:\\Windows\\System32\\cmd.exe";
  }

  return env.SHELL || "/bin/sh";
}
