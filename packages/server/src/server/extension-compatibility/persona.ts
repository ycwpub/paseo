import {
  assertBoundedJson,
  ExtensionManifestSchema,
  PersonaManifestSchema,
  PersonaViewSchema,
  type ExtensionManifest,
  type ExtensionPoint,
  type PersonaManifestManifest,
  type PersonaViewComponent,
} from "../../../../protocol/src/extension-compatibility.js";
import { contributionNamespaces, contributionVersions } from "./authority.js";

export interface ImportedPersonaManifest {
  original: PersonaManifestManifest;
  manifest: ExtensionManifest;
  warnings: string[];
}
export function comparePersonaVersions(a: string, b: string): number {
  const parse = (s: string) => {
    const m = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z.-]+))?$/.exec(s);
    if (!m || s.length > 128) throw new Error("Persona version denied");
    return m;
  };
  const left = parse(a),
    right = parse(b);
  for (let i = 1; i <= 3; i++) {
    const l = BigInt(left[i]!),
      r = BigInt(right[i]!);
    if (l !== r) return l < r ? -1 : 1;
  }
  if (left[4] === right[4]) return 0;
  if (!left[4]) return 1;
  if (!right[4]) return -1;
  const l = left[4].split("."),
    r = right[4].split(".");
  for (let i = 0; i < Math.min(l.length, r.length); i++) {
    const x = l[i]!,
      y = r[i]!;
    if (x === y) continue;
    const xn = /^\d+$/.test(x),
      yn = /^\d+$/.test(y);
    if (xn && yn) {
      if (BigInt(x) !== BigInt(y)) return BigInt(x) < BigInt(y) ? -1 : 1;
    } else if (xn !== yn) return xn ? -1 : 1;
    else return x < y ? -1 : 1;
  }
  return Math.sign(l.length - r.length);
}
export function satisfiesPersonaVersion(version: string, range = ""): boolean {
  comparePersonaVersions(version, version);
  if (!range.trim()) return true;
  const parts = range.trim().split(/\s+/);
  return parts.every((part) => {
    const m = /^(>=|<)(.+)$/.exec(part);
    if (!m) throw new Error("Dependency range denied");
    const comparison = comparePersonaVersions(version, m[2]!);
    return m[1] === ">=" ? comparison >= 0 : comparison < 0;
  });
}
const methods: Partial<Record<ExtensionPoint, string[]>> = {
  ui: ["ui.render", "ui.action", "ui.image", "ui.badge"],
  shortcuts: ["shortcut.run"],
  secret_providers: ["secrets.describe", "secrets.resolve"],
  cloud_hosts: ["cloud.instances", "cloud.instance", "cloud.action", "cloud.snapshots"],
  disk_offload: ["offload.inventory", "offload.run", "offload.job"],
  code_intelligence: [
    "code_intel.status",
    "code_intel.definition",
    "code_intel.implementation",
    "code_intel.references",
    "code_intel.hover",
    "code_intel.symbols",
  ],
};
function validatePersonaEngines(original: PersonaManifestManifest): void {
  const engine = original.engines;
  if (
    engine?.extension_protocol &&
    engine.plugin_protocol &&
    engine.extension_protocol !== engine.plugin_protocol
  )
    throw new Error("Conflicting Persona protocol engines");
  if ((engine?.extension_protocol ?? engine?.plugin_protocol ?? 1) !== 1)
    throw new Error("Persona protocol unsupported");
}
function personaCommand(original: PersonaManifestManifest, platform: string): string[] {
  validatePersonaEngines(original);
  if (
    !original.runtime ||
    original.runtime.mode === "deno" ||
    original.runtime.source ||
    original.runtime.http ||
    original.runtime.rpc === "none"
  )
    throw new Error("Only Persona process stdio runtime is supported");
  const executable =
    typeof original.runtime.command === "string"
      ? original.runtime.command
      : original.runtime.command?.[platform];
  if (!executable) throw new Error("Persona platform unavailable");
  if (
    executable.split(/[\\/]/).some((v) => !v || v === "." || v === "..") ||
    executable.startsWith("/")
  )
    throw new Error("Persona executable path denied");
  return [executable, ...(original.runtime.args ?? [])];
}
function personaDependencies(
  original: PersonaManifestManifest,
  resolved: Record<string, string>,
): Record<string, string> {
  const dependencies: Record<string, string> = {};
  for (const d of original.depends ?? []) {
    if (
      Object.hasOwn(dependencies, d.id) ||
      d.id === original.id ||
      !Object.hasOwn(resolved, d.id) ||
      !satisfiesPersonaVersion(resolved[d.id]!, d.version)
    )
      throw new Error(`Dependency unavailable: ${d.id}`);
    dependencies[d.id] = resolved[d.id]!;
  }
  return dependencies;
}
function personaContributions(original: PersonaManifestManifest) {
  const contributes: ExtensionManifest["contributes"] = [];
  const warnings: string[] = [];
  for (const [name, items] of Object.entries(original.contributes ?? {})) {
    const point = name === "channel" ? "channels" : name;
    if (!Object.hasOwn(contributionNamespaces, point)) {
      warnings.push(`Unsupported contribution: ${name}`);
      continue;
    }
    if (!Array.isArray(items)) throw new Error("Persona contribution must be an array");
    const p = point as ExtensionPoint;
    for (const raw of items) {
      const item = raw as { id: string };
      contributes.push({
        point: p,
        id: item.id,
        version: p === "ui" ? 15 : contributionVersions[p],
        methods: methods[p] ?? [`${contributionNamespaces[p]}.status`],
      });
    }
  }
  return { contributes, warnings };
}
/** Preserves source metadata; permissions are NEVER converted into authority grants. */
export function importPersonaManifest(
  input: unknown,
  platform: string,
  resolved: Record<string, string>,
): ImportedPersonaManifest {
  assertBoundedJson(input, 256 * 1024);
  const original = PersonaManifestSchema.parse(input);
  const command = personaCommand(original, platform),
    dependencies = personaDependencies(original, resolved);
  const { contributes, warnings } = personaContributions(original);
  return {
    original,
    warnings,
    manifest: ExtensionManifestSchema.parse({
      protocol: 1,
      id: original.id,
      version: original.version,
      command,
      contributes,
      dependencies,
    }),
  };
}
function validateTable(item: Extract<PersonaViewComponent, { type: "table" }>) {
  const cells = new Set<string>();
  for (const cell of item.cell_styles ?? []) {
    const key = `${cell.row}:${cell.col}`;
    if (
      cell.row >= item.rows.length ||
      cell.col >= item.columns.length ||
      cells.has(key) ||
      (!cell.tone && !cell.badge)
    )
      throw new Error("Persona table cell style invalid");
    if (
      cell.badge &&
      (!cell.badge.text ||
        (typeof cell.badge.text === "string" && !cell.badge.text.trim()) ||
        (cell.badge.tone && cell.badge.color))
    )
      throw new Error("Persona table badge invalid");
    cells.add(key);
  }
}
function validateGraph(item: Extract<PersonaViewComponent, { type: "graph" }>) {
  const nodes = new Set(item.nodes.map((n) => n.id)),
    edges = new Set((item.edges ?? []).map((e) => JSON.stringify([e.from, e.to])));
  if (nodes.size !== item.nodes.length) throw new Error("Persona graph duplicate node");
  for (const edge of item.edges ?? [])
    if (!nodes.has(edge.from) || !nodes.has(edge.to)) throw new Error("Persona graph unknown node");
  for (const step of item.steps ?? []) {
    const stepEdges = (step.edges ?? []).map((e) => JSON.stringify([e.from, e.to]));
    if (
      !step.title.trim() ||
      (step.nodes ?? []).some((n) => !nodes.has(n)) ||
      new Set(step.nodes).size !== (step.nodes ?? []).length ||
      stepEdges.some((e) => !edges.has(e)) ||
      new Set(stepEdges).size !== stepEdges.length
    )
      throw new Error("Persona graph step invalid");
  }
}
/** Semantic/bounded validation is outside the pure wire schema and before recursive rendering. */
export function validatePersonaView(input: unknown) {
  assertBoundedJson(input, 128 * 1024);
  const view = PersonaViewSchema.parse(input);
  if (view.sections.length > 64 || Object.keys(view.pages ?? {}).length > 8)
    throw new Error("Persona view bounds");
  const pages = [view, ...Object.values(view.pages ?? {})];
  if (pages.slice(1).some((v) => v.pages)) throw new Error("Nested Persona pages denied");
  let count = 0;
  for (const item of pages.flatMap((page) => page.sections.flatMap((section) => section.items))) {
    if (++count > 256) throw new Error("Persona component bounds");
    if (item.type === "html") throw new Error("Persona executable HTML is not supported");
    if (item.type === "table") validateTable(item);
    if (item.type === "graph") validateGraph(item);
  }
  return view;
}
