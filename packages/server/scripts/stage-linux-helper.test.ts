import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { stageLinuxHelperResources } from "./stage-linux-helper.mjs";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("stageLinuxHelperResources", () => {
  it("copies the single desktop C source and trusted transaction without building or installing", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "paseo-stage-helper-test-"));
    directories.push(directory);
    await stageLinuxHelperResources(directory);
    expect((await readdir(directory)).sort()).toEqual([
      "install-helper.py",
      "paseo-network-helper.c",
    ]);
    expect(await readFile(path.join(directory, "paseo-network-helper.c"), "utf8")).toBe(
      await readFile(
        new URL(
          "../../desktop/native/network-helper/linux/paseo-network-helper.c",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    expect(await readFile(path.join(directory, "install-helper.py"), "utf8")).toBe(
      await readFile(
        new URL(
          "../src/server/project-call-permissions/helper-install/resources/install-helper.py",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    expect((await stat(path.join(directory, "paseo-network-helper.c"))).mode & 0o4000).toBe(0);
    await stageLinuxHelperResources(directory);
    expect(await readdir(directory)).toHaveLength(2);
  });
});
