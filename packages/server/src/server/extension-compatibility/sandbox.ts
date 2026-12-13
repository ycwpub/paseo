import { access, realpath } from "node:fs/promises";
import path from "node:path";

export interface SandboxCommand {
  executable: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
}
export async function restrictedCommand(
  executable: string,
  args: string[],
  readPaths: string[],
): Promise<SandboxCommand> {
  if (!path.isAbsolute(executable) || args.length > 64 || readPaths.length > 64)
    throw new Error("Sandbox requires bounded absolute paths");
  const binary = await realpath(executable);
  const reads = await Promise.all(readPaths.map((p) => realpath(p)));
  const env = {
    PATH: "/usr/bin:/bin",
    HOME: "/nonexistent",
    LANG: "en_US.UTF-8",
    NODE_ENV: "production",
  };
  if (process.platform === "darwin") {
    await access("/usr/bin/sandbox-exec");
    const quote = (p: string) => JSON.stringify(p);
    const paths = [
      ...new Set([
        "/System",
        "/usr/lib",
        "/usr/share",
        "/dev",
        "/private/var/db/dyld",
        path.dirname(binary),
        ...reads,
      ]),
    ];
    // macOS 26 dyld ignition reads the root directory itself, not arbitrary descendants.
    const profile = `(version 1) (deny default) (allow process-exec process-fork) (allow signal (target self)) (allow sysctl-read) (allow file-read-metadata) (allow file-read* (literal "/") ${paths
      .map((p) => `(subpath ${quote(p)})`)
      .join(" ")}) (allow file-write* (literal "/dev/null"))`;
    return {
      executable: "/usr/bin/sandbox-exec",
      args: ["-p", profile, binary, ...args],
      env,
      cwd: "/",
    };
  }
  if (process.platform === "linux") {
    // bwrap must be installed with usable user namespaces; failure is never downgraded to an unrestricted spawn.
    await access("/usr/bin/bwrap");
    const roots = [...new Set(["/usr", "/lib", "/lib64", path.dirname(binary), ...reads])];
    const bindings: string[] = [];
    for (const root of roots) {
      try {
        await access(root);
        bindings.push("--ro-bind", root, root);
      } catch {
        if (reads.includes(root)) throw new Error("Sandbox read path unavailable");
      }
    }
    return {
      executable: "/usr/bin/bwrap",
      args: [
        "--unshare-all",
        "--die-with-parent",
        "--new-session",
        "--clearenv",
        "--proc",
        "/proc",
        "--dev",
        "/dev",
        "--tmpfs",
        "/tmp",
        ...bindings,
        "--setenv",
        "PATH",
        env.PATH,
        "--setenv",
        "HOME",
        env.HOME,
        "--",
        binary,
        ...args,
      ],
      env,
      cwd: "/",
    };
  }
  throw new Error(`Restricted extension sandbox unavailable on ${process.platform}`);
}
