import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readPaseoConfig } from "./worktree.js";
import { readPaseoConfigForEdit, statPaseoConfigPath } from "./paseo-config-file.js";

it("treats a file used as a project root as having no config", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "paseo-config-file-root-"));
  try {
    const fileRoot = join(tempDir, "regular-file");
    await writeFile(fileRoot, "not a directory");
    expect(await readPaseoConfigForEdit(fileRoot)).toEqual({
      ok: true,
      config: null,
      revision: null,
    });
    expect(await statPaseoConfigPath(fileRoot)).toBeNull();
    expect(await readPaseoConfig(fileRoot)).toEqual({ ok: true, config: null });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
