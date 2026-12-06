import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const cli = fileURLToPath(new URL("../../../dist/index.js", import.meta.url));

test("both restart entry points reject a stopped home without launching or creating a daemon", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo stopped restart "));
  const home = path.join(root, "daemon");
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("PASEO_"))),
    HOME: root,
    USERPROFILE: root,
  };
  try {
    for (const command of [["restart"], ["daemon", "restart"]]) {
      const result = spawnSync(process.execPath, [cli, "--json", ...command, "--home", home], {
        cwd: root,
        env,
        encoding: "utf8",
        timeout: 10_000,
      });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("DAEMON_NOT_RUNNING");
      expect(result.stdout).toBe("");
      expect(existsSync(home)).toBe(false);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
