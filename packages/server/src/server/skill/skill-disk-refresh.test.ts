import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { Skill } from "@getpaseo/protocol/messages";
import { reconcileSkillFilesFromDisk } from "./skill-disk-refresh.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function makeHome(): string {
  const directory = mkdtempSync(path.join(tmpdir(), "skill-disk-refresh-"));
  tempDirs.push(directory);
  return directory;
}

function makeSkill(overrides: Partial<Skill> = {}): Skill {
  const timestamp = 1000;
  return {
    id: "skill-review",
    name: "review",
    description: "Old description",
    source: "user",
    enabled: true,
    content: "---\nname: review\ndescription: Old description\n---\nOld body.",
    tags: [],
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  };
}

function writeMaterializedSkill(input: {
  paseoHome: string;
  dirName: string;
  content: string;
  mtime: Date;
}): void {
  const directory = path.join(input.paseoHome, "skills", input.dirName);
  mkdirSync(directory, { recursive: true });
  const filePath = path.join(directory, "SKILL.md");
  writeFileSync(filePath, input.content);
  utimesSync(filePath, input.mtime, input.mtime);
}

describe("reconcileSkillFilesFromDisk", () => {
  test("imports newer materialized skill files into memory", async () => {
    const paseoHome = makeHome();
    writeMaterializedSkill({
      paseoHome,
      dirName: "review",
      mtime: new Date(2000),
      content:
        '---\nname: "review"\ndescription: "Agent edited description"\n---\n\nAgent edited body.\n',
    });

    const result = await reconcileSkillFilesFromDisk({
      paseoHome,
      skills: [makeSkill()],
      storeMtimeMs: 1000,
      now: () => 5000,
    });

    expect(result.updatedSkillIds).toEqual(["skill-review"]);
    expect(result.skills[0]).toMatchObject({
      name: "review",
      description: "Agent edited description",
      updatedAt: 5000,
    });
    expect(result.skills[0]!.content).toContain("Agent edited body.");
  });

  test("keeps store content when skills.json is newer than the materialized file", async () => {
    const paseoHome = makeHome();
    writeMaterializedSkill({
      paseoHome,
      dirName: "review",
      mtime: new Date(500),
      content: "---\nname: review\n---\nStale file body.",
    });

    const result = await reconcileSkillFilesFromDisk({
      paseoHome,
      skills: [makeSkill()],
      storeMtimeMs: 1000,
      now: () => 5000,
    });

    expect(result.updatedSkillIds).toEqual([]);
    expect(result.skills[0]).toEqual(makeSkill());
  });

  test("ignores identical content and plugin-owned skills", async () => {
    const paseoHome = makeHome();
    writeMaterializedSkill({
      paseoHome,
      dirName: "review",
      mtime: new Date(2000),
      content: '---\nname: "review"\ndescription: "Old description"\n---\n\nOld body.\n',
    });
    const pluginSkill = makeSkill({
      id: "skill-plugin",
      name: "plugin-skill",
      pluginId: "plugin-a",
      pluginName: "Plugin A",
    });
    writeMaterializedSkill({
      paseoHome,
      dirName: "plugin-skill",
      mtime: new Date(2000),
      content: "---\nname: plugin-skill\n---\nPlugin edit.",
    });

    const result = await reconcileSkillFilesFromDisk({
      paseoHome,
      skills: [makeSkill(), pluginSkill],
      storeMtimeMs: 1000,
      now: () => 5000,
    });

    expect(result.updatedSkillIds).toEqual([]);
    expect(result.skills[1]).toEqual(pluginSkill);
  });

  test("adopts a renamed frontmatter name unless it collides with another skill", async () => {
    const paseoHome = makeHome();
    writeMaterializedSkill({
      paseoHome,
      dirName: "review",
      mtime: new Date(2000),
      content: "---\nname: review-v2\ndescription: Renamed\n---\nRenamed body.",
    });

    const renamed = await reconcileSkillFilesFromDisk({
      paseoHome,
      skills: [makeSkill()],
      storeMtimeMs: 1000,
      now: () => 5000,
    });
    expect(renamed.skills[0]!.name).toBe("review-v2");
    expect(renamed.updatedSkillIds).toEqual(["skill-review"]);

    const collision = await reconcileSkillFilesFromDisk({
      paseoHome,
      skills: [makeSkill(), makeSkill({ id: "skill-other", name: "review-v2" })],
      storeMtimeMs: 1000,
      now: () => 5000,
    });
    expect(collision.updatedSkillIds).toEqual([]);
  });
});
