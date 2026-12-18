import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AGGREGATOR_RUNNER_SOURCE } from "./runner-source.js";

const dir = path.dirname(fileURLToPath(import.meta.url));

describe("embedded runner source", () => {
  it("matches aggregator-runner.mjs (regenerate via scripts/generate-aggregator-runner-source.mjs)", async () => {
    const canonical = await readFile(path.join(dir, "aggregator-runner.mjs"), "utf8");
    expect(AGGREGATOR_RUNNER_SOURCE).toBe(canonical);
  });
});
