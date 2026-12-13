import {
  PersonaManifestSchema,
  assertBoundedJson,
  type PersonaManifestToolCheck,
  type PersonaManifestManifest,
  type PersonaManifestToolNPM,
  type PersonaManifestToolSpec,
} from "../../../../protocol/src/extension-compatibility.js";
import {
  importPersonaManifest,
  satisfiesPersonaVersion,
  type ImportedPersonaManifest,
} from "./persona.js";

export type PersonaToolPlan = {
  packageId: string;
  name: string;
  version: string;
  requires: string[];
  check?: PersonaManifestToolCheck;
  executeScripts: false;
  installDependencies: false;
} & (
  | { kind: "archive"; url: string; mirrors: string[]; digest: string; path?: string }
  | { kind: "npm"; url: string; integrity: string; bin: string }
);
export interface PersonaInstallationPlan {
  packages: ImportedPersonaManifest[];
  tools: PersonaToolPlan[];
  pinned: Record<string, string>;
  phases: readonly string[];
}
function https(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.hash)
    throw new Error("Tool requires credential-free HTTPS");
  return url.href;
}
function relative(value: string) {
  if (
    value.length > 256 ||
    /[\\:]/.test(value) ||
    /\p{Cc}/u.test(value) ||
    value.split("/").some((p) => !p || p === "." || p === "..")
  )
    throw new Error("Tool path denied");
  return value;
}
function npmSource(npm: PersonaManifestToolNPM, name: string) {
  if (
    !/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(npm.package) ||
    !/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$/.test(npm.version)
  )
    throw new Error("Npm identity must be exact");
  const match = /^(sha256|sha384|sha512)-([A-Za-z0-9+/]+={0,2})$/.exec(npm.integrity);
  const bytes = match ? Buffer.from(match[2]!, "base64") : undefined;
  if (
    !match ||
    bytes?.toString("base64") !== match[2] ||
    bytes.length !== ({ sha256: 32, sha384: 48, sha512: 64 } as Record<string, number>)[match[1]!]
  )
    throw new Error("Npm integrity denied");
  const registry = https(npm.registry ?? "https://registry.npmjs.org").replace(/\/$/, "");
  if (new URL(registry).search) throw new Error("Npm registry query denied");
  if (npm.bin) relative(npm.bin);
  return {
    kind: "npm" as const,
    url: `${registry}/${npm.package}/-/${npm.package.split("/").at(-1)}-${npm.version}.tgz`,
    integrity: npm.integrity,
    bin: npm.bin ?? name,
  };
}
function toolPlan(
  tool: PersonaManifestToolSpec,
  packageId: string,
  platform: string,
): PersonaToolPlan {
  const common = {
    packageId,
    name: tool.name,
    version: tool.version,
    requires: tool.requires ?? [],
    check: tool.check,
    executeScripts: false as const,
    installDependencies: false as const,
  };
  if (Boolean(tool.archive) === Boolean(tool.npm))
    throw new Error("Tool must have exactly one source");
  if (!tool.archive) return { ...common, ...npmSource(tool.npm!, tool.name) };
  const archive = tool.archive[platform];
  if (!archive) throw new Error("Tool platform unavailable");
  return {
    ...common,
    kind: "archive",
    url: https(archive.url),
    mirrors: (archive.mirrors ?? []).map(https),
    digest: `sha256:${archive.sha256}`,
    path: archive.path ? relative(archive.path) : undefined,
  };
}
function tools(manifest: PersonaManifestManifest, platform: string): PersonaToolPlan[] {
  const all = manifest.tools ?? [],
    ordered: PersonaToolPlan[] = [],
    seen = new Set<string>(),
    active = new Set<string>();
  if (new Set(all.map((t) => t.name)).size !== all.length) throw new Error("Duplicate tool name");
  const visit = (name: string) => {
    if (active.has(name)) throw new Error("Tool dependency cycle");
    if (seen.has(name)) return;
    const tool = all.find((t) => t.name === name);
    if (!tool) throw new Error("Tool dependency missing");
    active.add(name);
    for (const dep of tool.requires ?? []) visit(dep);
    ordered.push(toolPlan(tool, manifest.id, platform));
    active.delete(name);
    seen.add(name);
  };
  for (const tool of all) visit(tool.name);
  return ordered;
}
/** Planning only: parents must bind this result to signed catalog bytes/revisions before any acquisition. */
export function planPersonaInstallation(
  id: string,
  catalog: unknown[],
  platform: string,
  installed: Record<string, string>,
): PersonaInstallationPlan {
  assertBoundedJson(catalog, 1024 * 1024);
  if (catalog.length > 128) throw new Error("Catalog bounds");
  const candidates = catalog.map((c) => PersonaManifestSchema.parse(c)),
    pinned: Record<string, string> = { ...installed },
    packages: ImportedPersonaManifest[] = [],
    active = new Set<string>(),
    done = new Set<string>();
  const visit = (key: string, range = "", depth = 0) => {
    if (depth > 32 || active.has(key)) throw new Error("Persona dependency cycle/depth");
    if (done.has(key)) {
      if (!satisfiesPersonaVersion(pinned[key]!, range))
        throw new Error("Dependency range conflict");
      return;
    }
    if (key !== id && Object.hasOwn(pinned, key) && satisfiesPersonaVersion(pinned[key]!, range))
      return;
    const choices = candidates.filter(
      (m) => m.id === key && satisfiesPersonaVersion(m.version, range),
    );
    if (choices.length !== 1)
      throw new Error(`Dependency selection unavailable or ambiguous: ${key}`);
    const source = choices[0]!;
    active.add(key);
    const names = new Set<string>();
    for (const dep of source.depends ?? []) {
      if (names.has(dep.id)) throw new Error("Duplicate dependency");
      names.add(dep.id);
      visit(dep.id, dep.version, depth + 1);
    }
    pinned[key] = source.version;
    packages.push(importPersonaManifest(source, platform, pinned));
    active.delete(key);
    done.add(key);
  };
  visit(id);
  return {
    packages,
    tools: packages.flatMap((p) => tools(p.original, platform)),
    pinned,
    phases: ["verify", "unpack", "tools", "commit", "prepare", "initialize", "dispose"],
  };
}
