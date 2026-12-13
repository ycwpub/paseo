import { createHash, type KeyObject } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { ExtensionManifestSchema } from "@getpaseo/protocol/extension-compatibility";
import type {
  ExtensionCompatibilityService,
  ExtensionMarket,
} from "../extension-compatibility/index.js";
import { openBoundFile } from "../extension-compatibility/authority.js";
import type { PersonaAuthority } from "./runtime.js";

type Installed = NonNullable<ReturnType<ExtensionMarket["installed"]>>;
type Grants = Pick<
  Parameters<ExtensionCompatibilityService["start"]>[0],
  "executable" | "args" | "files" | "network"
>;
export interface TrustedExtensionPorts {
  keys: Record<string, KeyObject>;
  fetch?: (url: string) => Promise<Buffer>;
  gitRoots?: string[];
  resolve?: (authority: PersonaAuthority, installed: Installed) => Promise<Grants | null>;
}
const digest = (bytes: Buffer) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
// Reverify retained signed bytes before granting an executable. Market reads alone do not do this.
export async function verifyInstalledExtension(installed: Installed) {
  if (
    (await realpath(installed.path)) !== installed.path ||
    !(await lstat(installed.path)).isDirectory()
  )
    throw new Error("Retained extension directory changed");
  const artifact = await openBoundFile(installed.path, "artifact");
  let bytes: Buffer;
  try {
    bytes = await artifact.readFile();
  } finally {
    await artifact.close();
  }
  if (digest(bytes) !== installed.digest)
    throw new Error("Retained signed artifact digest changed");
  const content = z
    .object({ format: z.literal(1), files: z.record(z.string(), z.string()) })
    .strict()
    .parse(JSON.parse(bytes.toString("utf8")));
  for (const [file, encoded] of Object.entries(content.files)) {
    const bound = await openBoundFile(installed.path, file);
    try {
      if (digest(await bound.readFile()) !== digest(Buffer.from(encoded, "base64")))
        throw new Error("Retained signed file digest changed");
    } finally {
      await bound.close();
    }
  }
  const manifest = ExtensionManifestSchema.parse(JSON.parse(installed.manifest));
  if (manifest.id !== installed.id || manifest.version !== installed.version)
    throw new Error("Retained extension identity changed");
  const entry = manifest.command[1];
  if (
    !entry ||
    path.isAbsolute(entry) ||
    entry.startsWith("-") ||
    entry.split(/[\\/]/).some((part) => part === "..") ||
    !Object.hasOwn(content.files, entry)
  )
    throw new Error("Executable entry is not a retained signed file");
  return manifest;
}
