import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, expect, it } from "vitest";
import { SkillStore } from "./skill-store.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

it("awaits persisted skills and serializes concurrent mutations across restart", async () => {
  const paseoHome = await mkdtemp(path.join(os.tmpdir(), "skill-async-"));
  directories.push(paseoHome);
  const store = new SkillStore({ paseoHome, logger: pino({ level: "silent" }) });
  const first = store.create({ name: "first", content: "first content" });
  expect(first).toBeInstanceOf(Promise);
  await Promise.all([first, store.create({ name: "second", content: "second content" })]);
  const restored = new SkillStore({ paseoHome, logger: pino({ level: "silent" }) });
  expect((await restored.list()).map((skill) => skill.name)).toEqual(["first", "second"]);
  const [skill] = await restored.list();
  await Promise.all([
    restored.update({ id: skill!.id, name: "renamed" }),
    restored.update({ id: skill!.id, content: "new content" }),
  ]);
  expect(
    await new SkillStore({ paseoHome, logger: pino({ level: "silent" }) }).get(skill!.id),
  ).toMatchObject({ name: "renamed", content: "new content" });
});
