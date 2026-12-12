import { execCommand as exec } from "@getpaseo/plugin/server";
import { createHash } from "node:crypto";
import {
  access,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { z } from "zod";
import type {
  ProviderInstallation,
  ProviderInstallationContext,
  ProviderUpdateContext,
} from "@getpaseo/plugin/server/provider";

const limit = 64 * 1024 * 1024;
const releaseSchema = z.object({
  version: z
    .string()
    .max(128)
    .regex(/^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/),
  assets: z.record(z.string(), z.string().url()),
  sha256: z.record(z.string(), z.string().regex(/^[a-fA-F0-9]{64}$/)),
});
export interface ManagedOptions {
  home?: string;
  platform?: string;
  arch?: string;
  manifestUrl?: string;
}

export function createManagedHerdr(options: ManagedOptions = {}) {
  const home = options.home ?? homedir();
  const path = join(home, ".paseo", "plugins", "herdr-provider", "bin", "herdr");
  let active = false;
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const target = `${platform === "darwin" ? "macos" : platform}-${arch === "arm64" ? "aarch64" : "x86_64"}`;
  const manifestUrl = options.manifestUrl ?? "https://herdr.dev/latest.json";
  async function resolveBinary(context: ProviderInstallationContext): Promise<string | undefined> {
    const command = context.launch?.command;
    const env = context.launch?.env ?? process.env;
    if (command && command !== "herdr") {
      const expanded = command.startsWith("~/") ? join(home, command.slice(2)) : command;
      const explicit = expanded.includes("/")
        ? [expanded]
        : (env.PATH ?? "")
            .split(":")
            .filter(Boolean)
            .map((part) => join(part, expanded));
      for (const candidate of explicit) if (await executable(candidate)) return candidate;
      return undefined;
    }
    const candidates = [
      ...(env.PATH ?? "")
        .split(":")
        .filter(Boolean)
        .map((part) => join(part, "herdr")),
      "/opt/homebrew/bin/herdr",
      "/usr/local/bin/herdr",
      join(home, ".local/bin/herdr"),
      join(home, ".cargo/bin/herdr"),
      join(home, ".agentdock/bin/herdr"),
      path,
    ];
    for (const candidate of candidates) if (await executable(candidate)) return candidate;
    return undefined;
  }
  async function release(signal: AbortSignal) {
    signal.throwIfAborted();
    if (
      !["darwin", "linux"].includes(platform) ||
      !["arm64", "x64"].includes(arch) ||
      process.env.TERMUX_VERSION
    )
      throw new Error("Managed Herdr installation is unsupported on this platform");
    const payload = releaseSchema.parse(
      JSON.parse((await download(manifestUrl, signal, 1024 * 1024)).toString("utf8")),
    );
    const url = payload.assets[target];
    const checksum = payload.sha256[target];
    if (!url || !checksum) throw new Error(`Manifest has no checksummed Herdr asset for ${target}`);
    return { version: payload.version.replace(/^v/, ""), url, checksum };
  }
  async function run(
    operation: "install" | "update" | "repair",
    context: ProviderInstallationContext & { report?: ProviderUpdateContext["report"] },
  ) {
    context.signal.throwIfAborted();
    if (active) throw new Error("Managed Herdr operation already in progress");
    active = true;
    let stage: string | undefined;
    try {
      if (operation === "update") {
        if (
          context.launch?.command &&
          context.launch.command !== "herdr" &&
          resolve(context.launch.command) !== path
        )
          throw new Error("Only the plugin-managed Herdr binary can be updated");
        const existing = await resolveBinary(context);
        if (existing && resolve(existing) !== path)
          throw new Error(
            "Only the plugin-managed Herdr binary can be updated; update external installations manually",
          );
      }
      if (operation === "install" && (await executable(path)))
        throw new Error("Managed Herdr already exists; explicitly choose update or repair");
      await managedDirectory(home);
      const selected = await release(context.signal);
      context.report?.({
        type: "message",
        text: `Downloading Herdr ${selected.version} for ${target}`,
      });
      const bytes = await download(selected.url, context.signal, limit);
      if (createHash("sha256").update(bytes).digest("hex") !== selected.checksum.toLowerCase())
        throw new Error("Herdr SHA-256 checksum mismatch");
      stage = await mkdtemp(join(dirname(path), ".stage-"));
      const asset = join(stage, "asset");
      await writeFile(asset, bytes, { mode: 0o600 });
      const binary = await unpack(asset, selected.url, bytes, context.signal);
      const staged = join(stage, "herdr");
      await writeFile(staged, binary, { mode: 0o755 });
      await chmod(staged, 0o755);
      const version = await checkVersion(staged, context);
      if (version !== selected.version)
        throw new Error(
          `Herdr self-check version mismatch: expected ${selected.version}, got ${version}`,
        );
      context.signal.throwIfAborted();
      await managedDirectory(home);
      context.signal.throwIfAborted();
      await rename(staged, path);
      return {
        status: "succeeded" as const,
        message: `Herdr ${version} ${operation} completed at ${path}. Existing engines are not restarted.`,
      };
    } finally {
      try {
        if (stage) await rm(stage, { recursive: true, force: true });
      } finally {
        active = false;
      }
    }
  }
  const installation: ProviderInstallation = {
    installUrl: "https://herdr.dev",
    updateUrl: "https://herdr.dev",
    async inspect(context) {
      context.signal.throwIfAborted();
      const binary = await resolveBinary(context);
      if (!binary) return { status: "not_installed" };
      try {
        return { status: "installed", version: await checkVersion(binary, context) };
      } catch {
        context.signal.throwIfAborted();
        return { status: "installed" };
      }
    },
    async checkForUpdates(context) {
      const latest = await release(context.signal);
      if (!context.installedVersion)
        return {
          status: "unknown",
          message: "Version is unreadable; explicitly repair the managed installation",
        };
      const order = compareVersion(latest.version, context.installedVersion);
      if (order === undefined) return { status: "unknown" };
      return order > 0
        ? { status: "available", versions: [latest.version] }
        : { status: "current" };
    },
    update: (context) => run("update", context),
  };
  return { path, installation, run, resolveBinary };
}

async function executable(path: string) {
  try {
    await access(path, constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}
async function managedDirectory(home: string) {
  let current = home;
  for (const part of [".paseo", "plugins", "herdr-provider", "bin"]) {
    current = join(current, part);
    await mkdir(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    const info = await lstat(current);
    if (info.isSymbolicLink() || !info.isDirectory())
      throw new Error("Managed Herdr directory must not be a symlink or non-directory");
  }
}
function compareVersion(left: string, right: string): number | undefined {
  const parse = (value: string) =>
    /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value);
  const a = parse(left),
    b = parse(right);
  if (!a || !b) return undefined;
  for (let i = 1; i <= 3; i++)
    if (Number(a[i]) !== Number(b[i])) return Number(a[i]) > Number(b[i]) ? 1 : -1;
  if (a[4] === b[4]) return 0;
  if (!a[4] || !b[4]) return a[4] ? -1 : 1;
  return comparePrerelease(a[4].split("."), b[4].split("."));
}
function comparePrerelease(ap: string[], bp: string[]): number {
  for (let i = 0; i < Math.max(ap.length, bp.length); i++) {
    const av = ap[i],
      bv = bp[i];
    if (av === bv) continue;
    if (av === undefined || bv === undefined) return av === undefined ? -1 : 1;
    const an = /^\d+$/.test(av),
      bn = /^\d+$/.test(bv);
    if (an && bn) return BigInt(av) > BigInt(bv) ? 1 : -1;
    if (an !== bn) return an ? -1 : 1;
    return av > bv ? 1 : -1;
  }
  return 0;
}
async function checkVersion(path: string, context: ProviderInstallationContext): Promise<string> {
  for (const flag of ["--version", "-V"]) {
    try {
      const result = await exec(path, [flag], {
        timeout: 5000,
        maxBuffer: 65536,
        signal: context.signal,
        env: context.launch?.env,
      });
      const version =
        /\b(?:herdr\s+)?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)/i.exec(
          result.stdout.trim(),
        )?.[1];
      if (version) return version;
    } catch {
      context.signal.throwIfAborted();
    }
  }
  throw new Error("Herdr binary failed self-check (--version/-V)");
}
async function download(value: string, signal: AbortSignal, max: number): Promise<Buffer> {
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1"))
  )
    throw new Error("Herdr download requires HTTPS");
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
  });
  if (!response.ok || !response.body) throw new Error(`Herdr download failed (${response.status})`);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > max) throw new Error("Herdr download exceeds size limit");
      chunks.push(Buffer.from(chunk.value));
    }
    return Buffer.concat(chunks);
  } finally {
    await reader.cancel();
  }
}
async function unpack(
  asset: string,
  url: string,
  bytes: Buffer,
  signal: AbortSignal,
): Promise<Buffer> {
  const filename = new URL(url).pathname;
  const zip = filename.endsWith(".zip");
  if (!zip && !/\.(tar\.gz|tgz)$/.test(filename)) return bytes;
  const listing = await exec(zip ? "unzip" : "tar", zip ? ["-Z1", asset] : ["-tzf", asset], {
    signal,
    timeout: 10000,
    maxBuffer: 1024 * 1024,
  });
  const entries = listing.stdout.split("\n").filter((name) => basename(name) === "herdr");
  if (
    entries.length !== 1 ||
    entries[0]!.startsWith("/") ||
    entries[0]!.split("/").includes("..") ||
    [...entries[0]!].some((char) => char.charCodeAt(0) < 32 || "*?[\\".includes(char))
  )
    throw new Error("Herdr archive must contain exactly one safe herdr entry");
  // Read one entry to stdout; never extract archive paths onto the filesystem.
  const result = await exec(
    zip ? "unzip" : "tar",
    zip ? ["-p", asset, entries[0]!] : ["-xOzf", asset, entries[0]!],
    { signal, timeout: 10000, maxBuffer: limit, encoding: "base64" },
  );
  if (!result.stdout.length) throw new Error("Herdr archive contains an empty binary");
  return Buffer.from(result.stdout, "base64");
}
