import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const root = resolve(dirname(require.resolve("zod-aot")), "..");
const { extractRegistry } = await import(
  pathToFileURL(resolve(root, "dist/core/extract/registry.js")).href
);

/** Zod owns refined records so record key/id checks retain their original issue paths. */
export function refineRecords(registry = extractRegistry) {
  const extractRecord = registry.record;
  registry.record = (def, ctx) =>
    def.checks?.length ? ctx.fallback("refine") : extractRecord(def, ctx);
}
