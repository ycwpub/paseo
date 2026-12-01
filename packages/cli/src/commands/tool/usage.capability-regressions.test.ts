import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const cli = fileURLToPath(new URL("../../index.ts", import.meta.url));
describe("usage CLI", () => {
  it("persists limits across processes and removes them through the same entry point", () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-usage-cli-"));
    const run = (...args: string[]) =>
      spawnSync(
        process.execPath,
        ["--import", "tsx", cli, "tool", "--home", home, "usage", ...args],
        {
          encoding: "utf8",
          timeout: 20000,
          env: { ...process.env, PASEO_HOME: home },
        },
      );
    try {
      const set = run(
        "limit",
        "--scope",
        "bot",
        "--subject",
        "bot-a",
        "--max-calls",
        "2",
        "--window-seconds",
        "60",
      );
      expect(set.status, set.stderr).toBe(0);
      expect(JSON.parse(set.stdout)).toMatchObject({ ok: true, limit: { maxCalls: 2 } });
      const view = run("ls");
      expect(view.status, view.stderr).toBe(0);
      expect(JSON.parse(view.stdout).limits).toEqual([
        { scope: "bot", subject: "bot-a", maxCalls: 2, windowMs: 60000 },
      ]);
      const unset = run("unlimit", "--scope", "bot", "--subject", "bot-a");
      expect(unset.status, unset.stderr).toBe(0);
      expect(JSON.parse(run("ls").stdout).limits).toEqual([]);
      const invalid = run("limit", "--scope", "bot", "--subject", "bot-a", "--max-calls", "bad");
      expect(invalid.status).toBe(1);
      expect(JSON.parse(invalid.stderr).error).toEqual(expect.any(String));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 30000);
});
