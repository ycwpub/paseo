import { cp, mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

interface Manifest {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

// Builtins ship with their declared, already installed dependencies. Runtime needs no network
// or access to repository node_modules; native optional packages retain the build's platform.
export async function stageBuiltinPluginDependencies(
  source: string,
  target: string,
): Promise<void> {
  const manifest = JSON.parse(
    await readFile(path.join(source, "package.json"), "utf8"),
  ) as Manifest;
  const visited = new Map<string, string>();
  async function copy(name: string, resolver: NodeRequire, optional = false): Promise<void> {
    let file: string;
    try {
      file = resolver.resolve(`${name}/package.json`);
    } catch (error) {
      // Package exports may hide package.json or offer import-only entry points.
      // Node's search paths still identify the installed manifest without evaluating it.
      const candidates = resolver.resolve.paths(name) ?? [];
      for (const directory of candidates) {
        const candidate = path.join(directory, name, "package.json");
        const found = await readFile(candidate, "utf8")
          .then(JSON.parse)
          .catch(() => null);
        if (found?.name === name) {
          file = candidate;
          break;
        }
      }
      if (!file!) {
        if (optional) return;
        throw error;
      }
    }
    const dependency = JSON.parse(await readFile(file!, "utf8")) as Manifest;
    const version = dependency.version ?? "";
    const previous = visited.get(name);
    if (previous !== undefined) {
      if (previous !== version) throw new Error(`Builtin dependency version conflict: ${name}`);
      return;
    }
    visited.set(name, version);
    const destination = path.join(target, "node_modules", name);
    await mkdir(path.dirname(destination), { recursive: true });
    await cp(path.dirname(file!), destination, { recursive: true, dereference: true });
    const require = createRequire(file!);
    for (const child of Object.keys(dependency.dependencies ?? {})) await copy(child, require);
    for (const child of Object.keys(dependency.optionalDependencies ?? {}))
      await copy(child, require, true);
  }
  const require = createRequire(path.join(source, "package.json"));
  for (const name of Object.keys(manifest.dependencies ?? {})) await copy(name, require);
}
