import { expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireLock } from "./lock.js";
import { identity } from "./system.js";

it("serializes contenders reclaiming a dead lock without deleting its replacement", async () => {
  const home = await mkdtemp(join(tmpdir(), "paseo-lock-"));
  const directory = join(home, "lock");
  await mkdir(directory);
  await writeFile(
    join(directory, "owner.json"),
    JSON.stringify({ pid: 99999999, startedAt: "missing", commandLine: "missing" }),
  );
  let active = 0;
  await writeFile(`${directory}.reclaim`, "orphaned gate from a dead owner");
  let maximum = 0;
  try {
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        const release = await acquireLock(directory);
        active++;
        maximum = Math.max(maximum, active);
        await new Promise((resolve) => setTimeout(resolve, 20));
        active--;
        await release();
      }),
    );
    expect(maximum).toBe(1);
    const release = await acquireLock(directory);
    await writeFile(
      join(directory, "owner.json"),
      JSON.stringify({ ...(await identity(process.pid)), token: "replacement" }),
    );
    await release();
    await expect(acquireLock(directory, 10)).rejects.toThrow("Another");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
