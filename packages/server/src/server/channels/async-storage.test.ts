import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, test } from "vitest";
import { writePrivateBinaryAtomic } from "./async-storage.js";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "paseo-binary-atomic-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

test("preserves arbitrary bytes, private modes and atomic symlink targets", async () => {
  const directory = path.join(home, "attachments");
  const target = path.join(directory, "original.bin");
  const bytes = Buffer.from([0, 255, 128, 192, 0, 13, 10, 254]);
  await writePrivateBinaryAtomic(target, bytes);
  expect(await readFile(target)).toEqual(bytes);
  if (process.platform !== "win32") {
    expect((await stat(target)).mode & 0o777).toBe(0o600);
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
    const link = path.join(directory, "linked.bin");
    await symlink(target, link);
    const replacement = Buffer.from([255, 0, 254, 128]);
    await writePrivateBinaryAtomic(link, replacement);
    expect(await readFile(target)).toEqual(replacement);
    expect(await readFile(link)).toEqual(replacement);
  }
  expect((await readdir(directory)).filter((name) => name.startsWith("."))).toEqual([]);
});

test("propagates publish failure and cleans temporary bytes", async () => {
  const target = path.join(home, "existing-directory");
  await mkdir(target);
  await expect(writePrivateBinaryAtomic(target, Buffer.from([255, 0]))).rejects.toThrow();
  expect(await readdir(home)).toEqual(["existing-directory"]);
  expect((await stat(target)).isDirectory()).toBe(true);
});
