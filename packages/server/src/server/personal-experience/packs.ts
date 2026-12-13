import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { join, posix } from "node:path";
import {
  AvatarPackManifestSchema,
  type AvatarPackManifest,
  type AvatarPackInfo,
  type AvatarPackApi,
} from "../../../../protocol/src/personal-experience.js";

const maxFile = 4 * 1024 * 1024;
const maxTotal = 16 * 1024 * 1024;
const reservedIds = new Set([
  "persona",
  "persona-visor",
  "persona-circuit",
  "persona-pixel",
  "persona-facet",
  "persona-blob",
]);
function plain(name: string) {
  if (
    !name ||
    name.includes("\\") ||
    name.includes("\0") ||
    posix.isAbsolute(name) ||
    posix.normalize(name) !== name ||
    name.split("/").some((part) => !part || part.startsWith("."))
  )
    throw new Error("INVALID_PATH");
}
function filesOf(manifest: AvatarPackManifest) {
  return [
    ...new Set([
      ...Object.values(manifest.avatar.sizes),
      ...Object.values(manifest.dot.states).map((state) => state.file),
    ]),
  ].sort();
}
export interface AvatarTierPerson {
  level: number | null;
  newbie?: { status: string };
}
export function selectAvatarTier(
  tiers: NonNullable<AvatarPackManifest["tiers"]>,
  person: AvatarTierPerson | null | undefined,
): string {
  if (!person) return tiers.default;
  let best = tiers.default;
  let bestLevel = -1;
  for (const tier of tiers.levels) {
    if (
      person.level !== null &&
      Number.isInteger(person.level) &&
      tier.when.level !== undefined &&
      tier.when.level <= person.level &&
      tier.when.level > bestLevel
    ) {
      best = tier.key;
      bestLevel = tier.when.level;
    } else if (
      person.level === null &&
      tier.when.newbie &&
      tier.when.newbie === person.newbie?.status
    )
      return tier.key;
  }
  return best;
}
export interface AvatarPackOptions {
  // First valid package wins; pass owner-local roots before builtins/extensions.
  roots: readonly string[];
  tierSource?: (
    id: string,
    source: NonNullable<AvatarPackManifest["tiers"]>["source"],
  ) => Promise<string | AvatarTierPerson | null | undefined>;
}
export class AvatarPackService {
  constructor(private readonly options: AvatarPackOptions) {}
  private async load(root: string, id: string) {
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id) || reservedIds.has(id)) throw new Error("NOT_FOUND");
    const base = join(await realpath(root), id);
    if (!(await lstat(base)).isDirectory() || (await realpath(base)) !== base)
      throw new Error("NOT_FOUND");
    const files = new Map<string, Buffer>();
    let total = 0;
    const walk = async (dir: string) => {
      for (const item of await readdir(join(base, dir), { withFileTypes: true })) {
        if (item.name.startsWith(".") || item.isSymbolicLink()) continue;
        const name = dir ? `${dir}/${item.name}` : item.name;
        plain(name);
        if (item.isDirectory()) {
          await walk(name);
          continue;
        }
        if (!item.isFile()) continue;
        const path = join(base, name);
        if ((await realpath(path)) !== path) throw new Error("INVALID_PATH");
        const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
          const stat = await handle.stat();
          if (!stat.isFile() || stat.size > maxFile || stat.size + total > maxTotal)
            throw new Error("PACK_TOO_LARGE");
          const bytes = Buffer.alloc(stat.size + 1);
          const read = await handle.read(bytes, 0, bytes.length, 0);
          const current = await lstat(path);
          if (
            read.bytesRead !== stat.size ||
            current.ino !== stat.ino ||
            current.dev !== stat.dev ||
            (await realpath(path)) !== path
          )
            throw new Error("SOURCE_CHANGED");
          total += stat.size;
          files.set(name, bytes.subarray(0, stat.size));
        } finally {
          await handle.close();
        }
      }
    };
    await walk("");
    const manifestAt = (name: string) => {
      plain(name);
      const bytes = files.get(name);
      if (!bytes) throw new Error("NOT_FOUND");
      const parsed: unknown = JSON.parse(bytes.toString("utf8"));
      AvatarPackManifestSchema.parse(parsed);
      const manifest = parsed as AvatarPackManifest;
      if (manifest.id !== id) throw new Error("INVALID_MANIFEST");
      for (const file of filesOf(manifest)) {
        plain(file);
        if (!files.has(file)) throw new Error("NOT_FOUND");
      }
      return { manifest, bytes };
    };
    let { manifest, bytes: raw } = manifestAt("persona.json");
    let names = [...files.keys()].sort();
    let salt = "";
    let bytes = total;
    if (manifest.tiers) {
      const tiers = manifest.tiers;
      if (new Set(tiers.levels.map((tier) => tier.key)).size !== tiers.levels.length)
        throw new Error("INVALID_MANIFEST");
      const tierAt = (key: string | undefined) => {
        const tier = tiers.levels.find((value) => value.key === key);
        if (!tier) throw new Error("NOT_FOUND");
        const result = manifestAt(tier.manifest);
        if (result.manifest.tiers) throw new Error("INVALID_MANIFEST");
        return { ...result, key: tier.key };
      };
      let selected = tierAt(tiers.default);
      try {
        const source = await this.options.tierSource?.(id, tiers.source);
        selected = tierAt(typeof source === "string" ? source : selectAvatarTier(tiers, source));
      } catch {
        /* Keep the validated default when the source or selected tier fails. */
      }
      manifest = selected.manifest;
      raw = selected.bytes;
      names = filesOf(manifest);
      salt = `tier:${selected.key}\0${raw.toString("utf8")}`;
      bytes = raw.length + names.reduce((size, name) => size + files.get(name)!.length, 0);
    }
    const hash = createHash("sha256").update(salt);
    for (const name of names) {
      const data = files.get(name)!;
      hash.update(`${name}\0${data.length}\0`).update(data);
    }
    return { info: { id, rev: hash.digest("hex").slice(0, 16), bytes, manifest }, files, raw };
  }
  private async pack(id: string) {
    for (const root of this.options.roots) {
      try {
        return await this.load(root, id);
      } catch {
        /* Invalid overrides leave the next source available. */
      }
    }
    throw new Error("NOT_FOUND");
  }
  async list(): Promise<AvatarPackInfo[]> {
    const result = new Map<string, AvatarPackInfo>();
    for (const root of this.options.roots) {
      let entries;
      try {
        entries = await readdir(root, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!entry.isDirectory() || result.has(entry.name)) continue;
        try {
          result.set(entry.name, (await this.load(root, entry.name)).info);
        } catch {
          /* Omit broken packs instead of exposing half a look. */
        }
      }
    }
    return [...result.values()];
  }
  async file(id: string, name: string, revision?: string) {
    plain(name);
    const pack = await this.pack(id);
    if (revision && revision !== pack.info.rev) throw new Error("REVISION_CONFLICT");
    const bytes = name === "persona.json" ? pack.raw : pack.files.get(name);
    if (!bytes) throw new Error("NOT_FOUND");
    return { bytes, rev: pack.info.rev };
  }
  stateFile(pack: AvatarPackInfo, state: keyof AvatarPackManifest["dot"]["states"]) {
    return (pack.manifest.dot.states[state] ?? pack.manifest.dot.states.idle!).file;
  }
}
export function bindAvatarPackApi(service: AvatarPackService): AvatarPackApi {
  return { list: () => service.list() };
}
export function createAvatarPackHandler(service: AvatarPackService) {
  return async (request: Request): Promise<Response | undefined> => {
    const url = new URL(request.url);
    const prefix = "/persona-packs";
    if (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) return undefined;
    const headers = {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    };
    if (request.method !== "GET") return new Response(null, { status: 405, headers });
    try {
      if (url.pathname === prefix)
        return Response.json({ personas: await service.list() }, { headers });
      const [id, ...parts] = url.pathname
        .slice(prefix.length + 1)
        .split("/")
        .map(decodeURIComponent);
      const name = parts.join("/");
      const file = await service.file(id, name, url.searchParams.get("rev") ?? undefined);
      let type = "application/octet-stream";
      if (name.endsWith(".png")) type = "image/png";
      else if (name.endsWith(".json")) type = "application/json";
      return new Response(new Uint8Array(file.bytes), {
        headers: { ...headers, "content-type": type, etag: `"${file.rev}"` },
      });
    } catch (error) {
      const code = error instanceof Error ? error.message : "INVALID_PATH";
      let status = 404;
      if (code === "REVISION_CONFLICT") status = 409;
      else if (code === "INVALID_PATH" || error instanceof URIError) status = 400;
      return Response.json(
        { error: code === "REVISION_CONFLICT" ? code : "NOT_FOUND" },
        { status, headers },
      );
    }
  };
}
