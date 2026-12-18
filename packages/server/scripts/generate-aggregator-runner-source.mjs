#!/usr/bin/env node
/**
 * Embeds the standalone aggregator runtime (aggregator-runner.mjs) into a
 * TypeScript string constant so the installer can write it into the private
 * independent directory regardless of how the server is built or bundled.
 *
 * Usage: node scripts/generate-aggregator-runner-source.mjs
 */
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const runnerPath = path.join(
  here,
  "..",
  "src",
  "server",
  "model-aggregator",
  "aggregator-runner.mjs",
);
const outPath = path.join(here, "..", "src", "server", "model-aggregator", "runner-source.ts");

const source = await readFile(runnerPath, "utf8");
const output =
  "/**\n" +
  " * AUTO-GENERATED from aggregator-runner.mjs. Do not edit by hand.\n" +
  " * Regenerate: node scripts/generate-aggregator-runner-source.mjs\n" +
  " */\n" +
  "export const AGGREGATOR_RUNNER_SOURCE: string = " +
  JSON.stringify(source) +
  ";\n";

await writeFile(outPath, output, "utf8");
console.log(`wrote ${path.relative(process.cwd(), outPath)} (${output.length} bytes)`);
