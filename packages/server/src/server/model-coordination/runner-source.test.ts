import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MODEL_COORDINATOR_RUNNER_SOURCE } from "./runner-source.js";

const dir = path.dirname(fileURLToPath(import.meta.url));

describe("embedded model coordinator runner source", () => {
  it("matches runner.mjs (regenerate via scripts/generate-model-coordination-runner-source.mjs)", async () => {
    const canonical = await readFile(path.join(dir, "runner.mjs"), "utf8");
    expect(MODEL_COORDINATOR_RUNNER_SOURCE).toBe(canonical);
  });
});
