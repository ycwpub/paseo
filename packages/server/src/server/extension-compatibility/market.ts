import { createHash, randomUUID, verify, type KeyObject } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile, rename, lstat, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { z } from "zod";
import type { DaemonDatabase, SchemaModule, ReadSql, WriteSql } from "../database/index.js";
import {
  ExtensionCatalogSchema,
  ExtensionDigestSchema,
  ExtensionIdSchema,
  type ExtensionManifest,
  type ExtensionSource,
} from "../../../../protocol/src/extension-compatibility.js";
import { publicHttps, resolvePublicHost, validateContributions } from "./authority.js";
import { decodeExtensionArchive } from "./archive.js";
import { PersonaManifestSchema } from "../../../../protocol/src/extension-compatibility.js";

export const ExtensionSchemaModule: SchemaModule = {
  name: "extension_compatibility",
  migrations: [
    {
      up(sql) {
        sql.exec(`
  CREATE TABLE extension_compat_versions (id TEXT NOT NULL, version TEXT NOT NULL, digest TEXT NOT NULL, manifest TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY(id,version));
  CREATE TABLE extension_compat_active (id TEXT PRIMARY KEY, version TEXT NOT NULL, revision INTEGER NOT NULL);
  CREATE TABLE extension_compat_previews (id TEXT PRIMARY KEY, document TEXT NOT NULL, consumed INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE extension_compat_events (sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, event TEXT NOT NULL, at INTEGER NOT NULL);
`);
      },
    },
  ],
};
export function digest(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}
function fingerprint(key: KeyObject) {
  return digest(key.export({ type: "spki", format: "der" }));
}
interface Preview {
  id: string;
  packageId: string;
  manifest: ExtensionManifest;
  source: ExtensionSource;
  keyId: string;
  keyFingerprint: string;
  catalogDigest: string;
  artifactDigest: string;
  path: string;
  dependencies: Record<string, string>;
  previousRevision: number;
  expires: number;
  plan?: { id: string; packages: string[] };
}
interface PreviewInput {
  bytes: Buffer;
  signature: Buffer;
  keyId: string;
  packageId: string;
}
interface Installed {
  id: string;
  version: string;
  digest: string;
  manifest: string;
  path: string;
  revision: number;
}
/** Bounded signed artifact manager; it installs bytes, never executes lifecycle/preparation scripts. */
export class ExtensionMarket {
  private keys: Record<string, KeyObject>;
  private readonly fetchBytes: (url: string) => Promise<Buffer>;
  private readonly now: () => number;
  constructor(
    private readonly options: {
      database: DaemonDatabase;
      root: string;
      keys: Record<string, KeyObject>;
      fetch?: (url: string) => Promise<Buffer>;
      gitRoots?: string[];
      now?: () => number;
    },
  ) {
    this.keys = { ...options.keys };
    this.now = options.now ?? Date.now;
    this.fetchBytes =
      options.fetch ?? ((url) => publicHttps(new URL(url), { maxBytes: 8 * 1024 * 1024 }));
  }
  setKeys(keys: Record<string, KeyObject>): void {
    if (
      Object.keys(keys).length > 32 ||
      Object.values(keys).some((k) => k.asymmetricKeyType !== "ed25519")
    )
      throw new Error("Invalid trust keys");
    this.keys = { ...keys };
  }
  private catalog(input: PreviewInput) {
    const key = this.keys[input.keyId];
    if (
      !key ||
      key.asymmetricKeyType !== "ed25519" ||
      input.bytes.length > 1024 * 1024 ||
      input.signature.length !== 64 ||
      !verify(null, input.bytes, key, input.signature)
    )
      throw new Error("Catalog signature denied");
    const catalog = ExtensionCatalogSchema.parse(JSON.parse(input.bytes.toString("utf8")));
    if (
      new Set(catalog.packages.map((p) => `${p.manifest.id}:${p.manifest.version}`)).size !==
      catalog.packages.length
    )
      throw new Error("Duplicate catalog package");
    return { catalog, key };
  }
  async preview(input: PreviewInput): Promise<Preview> {
    return this.previewInternal(input);
  }
  async previewPlan(input: PreviewInput): Promise<Preview[]> {
    const { catalog } = this.catalog(input);
    const ordered: string[] = [],
      projected: Record<string, ExtensionManifest> = {},
      active = new Set<string>();
    const visit = (id: string, version?: string, depth = 0) => {
      if (depth > 32 || active.has(id)) throw new Error("Dependency cycle/depth");
      if (Object.hasOwn(projected, id)) {
        if (version && projected[id]!.version !== version)
          throw new Error("Dependency version conflict");
        return;
      }
      if (version && this.installed(id)?.version === version) return;
      const candidates = catalog.packages.filter(
        (p) => p.manifest.id === id && (!version || p.manifest.version === version),
      );
      if (candidates.length !== 1) throw new Error("Dependency selection unavailable or ambiguous");
      active.add(id);
      const manifest = candidates[0]!.manifest;
      for (const [dep, wanted] of Object.entries(manifest.dependencies).sort())
        visit(dep, wanted, depth + 1);
      active.delete(id);
      projected[id] = manifest;
      ordered.push(id);
    };
    visit(input.packageId);
    const plan = { id: randomUUID(), packages: ordered };
    const previews: Preview[] = [];
    try {
      for (const packageId of ordered)
        previews.push(await this.previewInternal({ ...input, packageId }, projected, plan));
      return previews;
    } catch (error) {
      this.options.database.write((sql) => {
        for (const p of previews) sql.run("DELETE FROM extension_compat_previews WHERE id=?", p.id);
      });
      for (const p of previews) await rm(p.path, { recursive: true, force: true });
      throw error;
    }
  }
  private async previewInternal(
    input: PreviewInput,
    projected: Record<string, ExtensionManifest> = {},
    plan?: Preview["plan"],
  ): Promise<Preview> {
    const { catalog, key } = this.catalog(input);
    const candidates = catalog.packages.filter((p) => p.manifest.id === input.packageId);
    if (candidates.length !== 1) throw new Error("Package selection must be unambiguous");
    const candidate = candidates[0]!;
    validateContributions(candidate.manifest);
    const dependencies = this.options.database.read((sql) =>
      this.checkDependencies(sql, candidate.manifest, projected),
    );
    const bytes = await this.acquire(candidate.source);
    const root = await this.root();
    const id = randomUUID();
    await this.directory(root, ".previews");
    const stage = path.join(root, ".previews", id);
    await mkdir(stage, { mode: 0o700 });
    await writeFile(path.join(stage, "artifact"), bytes, {
      flag: "wx",
      mode: 0o600,
    });
    const preview: Preview = {
      id,
      packageId: input.packageId,
      manifest: candidate.manifest,
      source: candidate.source,
      keyId: input.keyId,
      keyFingerprint: fingerprint(key),
      catalogDigest: digest(input.bytes),
      artifactDigest: digest(bytes),
      path: stage,
      dependencies,
      previousRevision: this.installed(input.packageId)?.revision ?? 0,
      expires: this.now() + 300000,
      plan,
    };
    this.options.database.write((sql) => {
      if (
        sql.get<{ count: number }>(
          "SELECT count(*) AS count FROM extension_compat_previews WHERE consumed=0",
        )!.count >= 256
      )
        throw new Error("Preview capacity exceeded");
      sql.run(
        "INSERT INTO extension_compat_previews(id,document) VALUES (?,?)",
        id,
        JSON.stringify(preview),
      );
    });
    return structuredClone(preview);
  }
  async commit(id: string): Promise<Installed> {
    return (await this.commitPlan([id]))[0]!;
  }
  async commitPlan(ids: string[]): Promise<Installed[]> {
    if (!ids.length || ids.length > 128 || new Set(ids).size !== ids.length)
      throw new Error("Install plan bounds/identity");
    const snapshots = ids.map((id) =>
      this.options.database.read((sql) =>
        sql.get<{ document: string }>(
          "SELECT document FROM extension_compat_previews WHERE id=?",
          id,
        ),
      ),
    );
    if (snapshots.some((p) => !p)) throw new Error("Unknown preview");
    const previews = snapshots.map((p) => JSON.parse(p!.document) as Preview);
    const packageIds = previews.map((p) => p.packageId).sort();
    if (new Set(packageIds).size !== ids.length) throw new Error("Duplicate plan package");
    for (const p of previews) {
      if (
        p.catalogDigest !== previews[0]!.catalogDigest ||
        p.keyFingerprint !== previews[0]!.keyFingerprint ||
        p.plan?.id !== previews[0]!.plan?.id ||
        (p.plan && JSON.stringify([...p.plan.packages].sort()) !== JSON.stringify(packageIds))
      )
        throw new Error("Dependency plan incomplete or identity changed");
    }
    const projected = Object.fromEntries(previews.map((p) => [p.packageId, p.manifest]));
    const prepared: Array<Awaited<ReturnType<ExtensionMarket["prepareCommit"]>>> = [];
    for (const id of ids) prepared.push(await this.prepareCommit(id));
    this.options.database.write((sql) => {
      for (const p of prepared) this.activate(sql, p, projected);
      for (const p of prepared)
        this.checkDependents(sql, p.preview.packageId, p.preview.manifest.version);
    });
    for (const p of previews) await rm(p.path, { force: true, recursive: true });
    return previews.map((p) => this.installed(p.packageId)!);
  }
  private async prepareCommit(id: string) {
    const stored = this.options.database.read((sql) =>
      sql.get<{ document: string; consumed: number }>(
        "SELECT document,consumed FROM extension_compat_previews WHERE id=?",
        id,
      ),
    );
    if (!stored) throw new Error("Unknown preview");
    const preview = JSON.parse(stored.document) as Preview;
    const key = this.keys[preview.keyId];
    if (!key || fingerprint(key) !== preview.keyFingerprint)
      throw new Error("Preview trust changed");
    if (stored.consumed || preview.expires <= this.now())
      throw new Error("Preview consumed or expired");
    const bytes = await readFile(path.join(preview.path, "artifact"));
    if (
      digest(bytes) !== preview.artifactDigest ||
      digest(await this.acquire(preview.source)) !== preview.artifactDigest
    )
      throw new Error("Preview artifact changed");
    const root = await this.root();
    const destination = path.join(root, preview.packageId, "versions", preview.manifest.version);
    const previous = this.options.database.read((sql) =>
      sql.get<Installed>(
        "SELECT * FROM extension_compat_versions WHERE id=? AND version=?",
        preview.packageId,
        preview.manifest.version,
      ),
    );
    if (previous && previous.digest !== preview.artifactDigest)
      throw new Error("Version identity changed");
    if (previous) await this.verifyRetained(previous);
    const disk = await lstat(destination).catch((error) => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return undefined;
    });
    if (!previous && disk)
      await this.verifyRetained({
        id: preview.packageId,
        version: preview.manifest.version,
        path: destination,
        digest: preview.artifactDigest,
        manifest: JSON.stringify(preview.manifest),
        revision: 0,
      });
    if (!previous && !disk) {
      const prepared = await mkdtemp(path.join(root, ".prepared-"));
      try {
        await this.unpack(bytes, prepared, preview.manifest);
        await writeFile(path.join(prepared, "artifact"), bytes, {
          flag: "wx",
          mode: 0o600,
        });
        await this.directory(root, preview.packageId);
        await this.directory(root, `${preview.packageId}/versions`);
        await rename(prepared, destination);
      } catch (error) {
        await rm(prepared, { recursive: true, force: true });
        throw error;
      }
    }
    return { preview, destination, previous };
  }
  private activate(
    sql: WriteSql,
    prepared: Awaited<ReturnType<ExtensionMarket["prepareCommit"]>>,
    projected: Record<string, ExtensionManifest>,
  ) {
    const { preview, destination, previous } = prepared;
    const active = sql.get<{ revision: number }>(
      "SELECT revision FROM extension_compat_active WHERE id=?",
      preview.packageId,
    );
    const consumed = sql.get<{ consumed: number }>(
      "SELECT consumed FROM extension_compat_previews WHERE id=?",
      preview.id,
    );
    if (consumed?.consumed || (active?.revision ?? 0) !== preview.previousRevision)
      throw new Error("Preview revision changed");
    if (preview.expires <= this.now()) throw new Error("Preview expired during preparation");
    if (
      !this.keys[preview.keyId] ||
      fingerprint(this.keys[preview.keyId]!) !== preview.keyFingerprint
    )
      throw new Error("Preview trust changed");
    const dependencies = this.checkDependencies(sql, preview.manifest, projected);
    if (JSON.stringify(dependencies) !== JSON.stringify(preview.dependencies))
      throw new Error("Preview dependencies changed");
    if (
      !previous &&
      sql.get<{ count: number }>(
        "SELECT count(*) AS count FROM extension_compat_versions WHERE id=?",
        preview.packageId,
      )!.count >= 32
    )
      throw new Error("Retained version limit");
    sql.run(
      "INSERT OR IGNORE INTO extension_compat_versions(id,version,digest,manifest,path) VALUES (?,?,?,?,?)",
      preview.packageId,
      preview.manifest.version,
      preview.artifactDigest,
      JSON.stringify(preview.manifest),
      destination,
    );
    sql.run(
      "INSERT INTO extension_compat_active(id,version,revision) VALUES (?,?,1) ON CONFLICT(id) DO UPDATE SET version=excluded.version,revision=revision+1",
      preview.packageId,
      preview.manifest.version,
    );
    sql.run("UPDATE extension_compat_previews SET consumed=1 WHERE id=?", preview.id);
    sql.run(
      "INSERT INTO extension_compat_events(id,event,at) VALUES (?,?,?)",
      preview.packageId,
      "install",
      this.now(),
    );
    sql.run(
      "DELETE FROM extension_compat_events WHERE sequence NOT IN (SELECT sequence FROM extension_compat_events ORDER BY sequence DESC LIMIT 1000)",
    );
  }
  async rollback(id: string, version: string): Promise<void> {
    const retained = this.options.database.read((sql) =>
      sql.get<Installed>(
        "SELECT * FROM extension_compat_versions WHERE id=? AND version=?",
        id,
        version,
      ),
    );
    const active = this.installed(id);
    if (!retained || !active) throw new Error("Rollback version not retained/active");
    await this.verifyRetained(retained);
    this.options.database.write((sql) => {
      if (
        sql.get<{ revision: number }>("SELECT revision FROM extension_compat_active WHERE id=?", id)
          ?.revision !== active.revision
      )
        throw new Error("Rollback revision changed");
      this.checkDependencies(sql, JSON.parse(retained.manifest) as ExtensionManifest);
      this.checkDependents(sql, id, version);
      if (
        !sql.run(
          "UPDATE extension_compat_active SET version=?,revision=revision+1 WHERE id=?",
          version,
          id,
        ).changes
      )
        throw new Error("Package not active");
      sql.run(
        "INSERT INTO extension_compat_events(id,event,at) VALUES (?,?,?)",
        id,
        "rollback",
        this.now(),
      );
      sql.run(
        "DELETE FROM extension_compat_events WHERE sequence NOT IN (SELECT sequence FROM extension_compat_events ORDER BY sequence DESC LIMIT 1000)",
      );
    });
  }
  installed(id: string): Installed | undefined {
    return this.options.database.read((sql) =>
      sql.get<Installed>(
        "SELECT v.*,a.revision FROM extension_compat_active a JOIN extension_compat_versions v ON v.id=a.id AND v.version=a.version WHERE a.id=?",
        id,
      ),
    );
  }
  /** Enumerates every currently active package for the market browsing UI. */
  listInstalled(): Installed[] {
    return this.options.database.read((sql) =>
      sql.all<Installed>(
        "SELECT v.*,a.revision FROM extension_compat_active a JOIN extension_compat_versions v ON v.id=a.id AND v.version=a.version ORDER BY a.id LIMIT 256",
      ),
    );
  }
  /** Retained rollback versions for one package, newest path-independent record set. */
  retainedVersions(id: string): Array<{
    id: string;
    version: string;
    digest: string;
    manifest: string;
    path: string;
  }> {
    ExtensionIdSchema.parse(id);
    return this.options.database.read((sql) =>
      sql.all<{
        id: string;
        version: string;
        digest: string;
        manifest: string;
        path: string;
      }>(
        "SELECT id,version,digest,manifest,path FROM extension_compat_versions WHERE id=? ORDER BY version LIMIT 32",
        id,
      ),
    );
  }
  /** One-shot installed + retained enumeration; parent RPC decides how much to expose. */
  listCatalog(): {
    installed: Installed[];
    retained: Record<
      string,
      Array<{
        id: string;
        version: string;
        digest: string;
        manifest: string;
        path: string;
      }>
    >;
  } {
    const installed = this.listInstalled();
    const retained: Record<
      string,
      Array<{
        id: string;
        version: string;
        digest: string;
        manifest: string;
        path: string;
      }>
    > = {};
    for (const item of installed) retained[item.id] = this.retainedVersions(item.id);
    return { installed, retained };
  }
  private checkDependents(sql: ReadSql, id: string, version: string): void {
    for (const row of sql.all<{ manifest: string }>(
      "SELECT v.manifest FROM extension_compat_active a JOIN extension_compat_versions v ON v.id=a.id AND v.version=a.version WHERE a.id<>? LIMIT 1025",
      id,
    )) {
      const manifest = JSON.parse(row.manifest) as ExtensionManifest;
      if (manifest.dependencies[id] && manifest.dependencies[id] !== version)
        throw new Error("Dependent requires another version");
    }
  }
  private checkDependencies(
    sql: ReadSql,
    manifest: ExtensionManifest,
    projected: Record<string, ExtensionManifest> = {},
  ): Record<string, string> {
    const found: Record<string, string> = {};
    let visited = 0;
    const visit = (current: ExtensionManifest, seen: Set<string>, depth: number) => {
      if (depth > 32) throw new Error("Dependency depth exceeded");
      for (const [id, version] of Object.entries(current.dependencies).sort()) {
        if (++visited > 1024) throw new Error("Dependency graph exceeds bounds");
        if (seen.has(id)) throw new Error("Dependency cycle");
        const planned = Object.hasOwn(projected, id) ? projected[id] : undefined;
        const row = planned
          ? { version: planned.version, manifest: JSON.stringify(planned) }
          : sql.get<{ version: string; manifest: string }>(
              "SELECT v.version,v.manifest FROM extension_compat_active a JOIN extension_compat_versions v ON v.id=a.id AND v.version=a.version WHERE a.id=?",
              id,
            );
        if (!row || row.version !== version)
          throw new Error(`Dependency version unavailable: ${id}@${version}`);
        if (Object.hasOwn(found, id)) continue;
        found[id] = row.version;
        visit(JSON.parse(row.manifest) as ExtensionManifest, new Set([...seen, id]), depth + 1);
      }
    };
    visit(manifest, new Set([manifest.id]), 0);
    return found;
  }
  private async root(): Promise<string> {
    await mkdir(this.options.root, { recursive: true, mode: 0o700 });
    if ((await lstat(this.options.root)).isSymbolicLink())
      throw new Error("Package root cannot be a symlink");
    return realpath(this.options.root);
  }
  private async directory(root: string, relative: string): Promise<void> {
    const target = path.join(root, relative);
    await mkdir(target, { mode: 0o700 }).catch((error) => {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    });
    if (!(await lstat(target)).isDirectory() || (await realpath(target)) !== target)
      throw new Error("Package directory escape denied");
  }
  private async verifyRetained(retained: Installed): Promise<void> {
    const root = await this.root();
    if (
      retained.path !== path.join(root, retained.id, "versions", retained.version) ||
      (await realpath(retained.path)) !== retained.path
    )
      throw new Error("Retained package escape denied");
    const artifactPath = path.join(retained.path, "artifact");
    if (
      (await realpath(artifactPath)) !== artifactPath ||
      !(await lstat(artifactPath)).isFile() ||
      (await lstat(artifactPath)).nlink !== 1
    )
      throw new Error("Retained artifact escape denied");
    const artifact = await readFile(artifactPath);
    if (artifact.length > 8 * 1024 * 1024 || digest(artifact) !== retained.digest)
      throw new Error("Retained artifact digest changed");
    const files = await decodeExtensionArchive(artifact);
    this.validateOriginal(files, JSON.parse(retained.manifest) as ExtensionManifest);
    for (const [file, content] of files) {
      const target = path.join(retained.path, file);
      if (
        !target.startsWith(`${retained.path}${path.sep}`) ||
        (await realpath(target)) !== target ||
        !(await lstat(target)).isFile() ||
        (await lstat(target)).nlink !== 1
      )
        throw new Error("Retained file escape denied");
      const bytes = await readFile(target);
      if (
        digest(bytes) !== digest(content.bytes) ||
        ((await lstat(target)).mode & 0o111) !== (content.mode & 0o111)
      )
        throw new Error("Retained file digest changed");
    }
  }
  private validateOriginal(
    files: Awaited<ReturnType<typeof decodeExtensionArchive>>,
    expected: ExtensionManifest,
  ) {
    const source = files.get("persona-extension.json") ?? files.get("persona-plugin.json");
    if (!source) return;
    if (source.bytes.length > 256 * 1024) throw new Error("Persona manifest exceeds bounds");
    const manifest = PersonaManifestSchema.parse(JSON.parse(source.bytes.toString("utf8")));
    if (manifest.id !== expected.id || manifest.version !== expected.version)
      throw new Error("Persona package identity changed");
  }
  private async unpack(
    bytes: Buffer,
    destination: string,
    manifest: ExtensionManifest,
  ): Promise<void> {
    const content = await decodeExtensionArchive(bytes);
    this.validateOriginal(content, manifest);
    for (const [file, decoded] of content) {
      const target = path.join(destination, file);
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, decoded.bytes, { flag: "wx", mode: decoded.mode });
    }
  }
  private async acquire(source: ExtensionSource): Promise<Buffer> {
    let bytes: Buffer;
    if (source.kind === "https") {
      const url = new URL(source.url);
      if (url.protocol !== "https:" || url.username || url.password)
        throw new Error("Source must be credential-free HTTPS");
      bytes = await this.fetchBytes(url.href);
    } else if (source.kind === "git") {
      if (
        source.file.split(/[\\/]/).some((v) => !v || v === "." || v === "..") ||
        path.isAbsolute(source.file)
      )
        throw new Error("Git artifact path denied");
      let origin = source.url;
      if (!origin.startsWith("https://")) {
        const local = await realpath(origin);
        const roots = await Promise.all((this.options.gitRoots ?? []).map((p) => realpath(p)));
        if (!roots.some((r) => local === r || local.startsWith(`${r}${path.sep}`)))
          throw new Error("Git origin denied");
        origin = local;
      } else {
        const url = new URL(origin);
        if (url.username || url.password) throw new Error("Git credentials denied");
      }
      const temporary = await mkdtemp(path.join(tmpdir(), "paseo-git-artifact-"));
      try {
        await git(["init", "--bare", temporary]);
        const pins: string[] = [];
        if (origin.startsWith("https://")) {
          const url = new URL(origin);
          const addresses = await resolvePublicHost(url.hostname);
          pins.push(
            "-c",
            `http.curloptResolve=${url.hostname}:${url.port || "443"}:${addresses[0]!.address}`,
          );
        }
        await git([
          "-C",
          temporary,
          ...pins,
          "-c",
          "http.followRedirects=false",
          "-c",
          "core.hooksPath=/dev/null",
          "fetch",
          "--no-tags",
          "--depth=1",
          "--",
          origin,
          source.commit,
        ]);
        if (
          (await git(["-C", temporary, "rev-parse", "FETCH_HEAD"])).toString("utf8").trim() !==
          source.commit
        )
          throw new Error("Git commit changed");
        bytes = await git(["-C", temporary, "show", `${source.commit}:${source.file}`]);
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    } else return this.acquireOci(source);
    if (bytes.length > 8 * 1024 * 1024 || digest(bytes) !== source.digest)
      throw new Error("Artifact digest mismatch");
    return bytes;
  }
  private async acquireOci(source: Extract<ExtensionSource, { kind: "oci" }>): Promise<Buffer> {
    const registry = new URL(source.registry);
    if (
      registry.protocol !== "https:" ||
      registry.origin !== source.registry ||
      registry.username ||
      registry.password ||
      source.repository.split("/").some((p) => !p || p === "." || p === "..")
    )
      throw new Error("OCI origin denied");
    const manifestBytes = await this.fetchBytes(
      `${registry.origin}/v2/${source.repository}/manifests/${source.digest}`,
    );
    if (digest(manifestBytes) !== source.digest) throw new Error("OCI manifest digest mismatch");
    const manifest = z
      .object({
        schemaVersion: z.literal(2),
        layers: z
          .array(
            z
              .object({
                digest: ExtensionDigestSchema,
                size: z
                  .number()
                  .int()
                  .min(1)
                  .max(8 * 1024 * 1024),
              })
              .passthrough(),
          )
          .length(1),
      })
      .passthrough()
      .parse(JSON.parse(manifestBytes.toString("utf8")));
    const layer = manifest.layers[0]!;
    const bytes = await this.fetchBytes(
      `${registry.origin}/v2/${source.repository}/blobs/${layer.digest}`,
    );
    if (digest(bytes) !== layer.digest || bytes.length !== layer.size)
      throw new Error("OCI layer digest mismatch");
    return bytes;
  }
}
function git(args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/git", args, {
      env: {
        PATH: "/usr/bin:/bin",
        HOME: "/nonexistent",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_TERMINAL_PROMPT: "0",
        GIT_ALLOW_PROTOCOL: "https:file",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => child.kill("SIGKILL"), 30000);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 8 * 1024 * 1024) child.kill("SIGKILL");
      else chunks.push(chunk);
    });
    child.stderr.resume();
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (code === 0 && size <= 8 * 1024 * 1024) resolve(Buffer.concat(chunks));
      else reject(new Error("Git acquisition failed"));
    });
  });
}
