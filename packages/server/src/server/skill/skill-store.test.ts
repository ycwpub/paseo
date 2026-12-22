import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

it("reloads external skills.json edits instead of overwriting them with memory", async () => {
  const paseoHome = await mkdtemp(path.join(os.tmpdir(), "skill-reload-"));
  directories.push(paseoHome);
  const store = new SkillStore({ paseoHome, logger: pino({ level: "silent" }) });
  const skill = await store.create({ name: "first", content: "old content" });
  const filePath = path.join(paseoHome, "skills.json");
  const persisted = JSON.parse(await readFile(filePath, "utf8")) as {
    skills: Array<Record<string, unknown>>;
  };
  persisted.skills[0]!.content = "agent edited content";
  await writeFile(filePath, JSON.stringify(persisted, null, 2));

  const reloaded = await store.reload();
  expect(reloaded.changed).toBe(true);
  expect(reloaded.skills[0]).toMatchObject({ id: skill.id, content: "agent edited content" });
  await store.update({ id: skill.id, name: "renamed" });
  const onDisk = JSON.parse(await readFile(filePath, "utf8")) as {
    skills: Array<Record<string, unknown>>;
  };
  expect(onDisk.skills[0]).toMatchObject({
    name: "renamed",
    content: "agent edited content",
  });
});

it("replaces all skills and notifies listeners", async () => {
  const paseoHome = await mkdtemp(path.join(os.tmpdir(), "skill-replace-all-"));
  directories.push(paseoHome);
  const changes: unknown[] = [];
  const store = new SkillStore({
    paseoHome,
    logger: pino({ level: "silent" }),
    onChanged: (skills) => {
      changes.push(skills);
    },
  });
  const skill = await store.create({ name: "first", content: "first" });
  await store.replaceAll([{ ...skill, content: "replaced" }]);

  expect((await store.list())[0]).toMatchObject({ content: "replaced" });
  expect(changes.at(-1)).toEqual([expect.objectContaining({ content: "replaced" })]);
});
