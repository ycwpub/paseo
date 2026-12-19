#!/usr/bin/env node
/**
 * Embeds the standalone model coordination runtime into a TypeScript string.
 *
 * Usage: node scripts/generate-model-coordination-runner-source.mjs
 */
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const runnerPath = path.join(here, "..", "src", "server", "model-coordination", "runner.mjs");
const outPath = path.join(here, "..", "src", "server", "model-coordination", "runner-source.ts");

const source = await readFile(runnerPath, "utf8");
const output =
  "/**\n" +
  " * AUTO-GENERATED from runner.mjs. Do not edit by hand.\n" +
  " * Regenerate: node scripts/generate-model-coordination-runner-source.mjs\n" +
  " */\n" +
  "export const MODEL_COORDINATOR_RUNNER_SOURCE: string = " +
  JSON.stringify(source) +
  ";\n";

await writeFile(outPath, output, "utf8");
console.log(`wrote ${path.relative(process.cwd(), outPath)} (${output.length} bytes)`);
