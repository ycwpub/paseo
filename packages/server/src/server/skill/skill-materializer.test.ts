import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import type { Skill } from "@getpaseo/protocol/messages";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { SkillMaterializer } from "./skill-materializer.js";

function makeSkill(overrides: Partial<Skill> = {}): Skill {
  const timestamp = Date.now();
  return {
    id: "skill-review",
    name: "review",
    description: "Review code changes",
    source: "user",
    enabled: true,
    content: "---\nname: old-name\ndescription: old desc\n---\nOriginal body.",
    tags: [],
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  };
}

function realLinkTarget(linkPath: string): string {
  return path.resolve(path.dirname(linkPath), readlinkSync(linkPath));
}

describe("SkillMaterializer", () => {
  test("materializes into Paseo's skill root and links shared agent dirs without duplicating Codex", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "paseo-skill-materializer-"));
    const paseoHome = path.join(root, "paseo-home");
    const homeDir = path.join(root, "home");
    const codexHome = path.join(root, "codex-home");
    const materializer = new SkillMaterializer({
      paseoHome,
      homeDir,
      codexHome,
      logger: createTestLogger(),
    });

    await materializer.sync([makeSkill()]);

    const sourceSkillPath = path.join(paseoHome, "skills", "review", "SKILL.md");
    expect(readFileSync(sourceSkillPath, "utf8")).toContain('name: "review"');
    expect(readFileSync(sourceSkillPath, "utf8")).toContain('description: "Review code changes"');
    expect(readFileSync(sourceSkillPath, "utf8")).toContain("Original body.");

    for (const targetDir of [
      path.join(homeDir, ".agents", "skills"),
      path.join(homeDir, ".claude", "skills"),
      path.join(homeDir, ".trae", "skills"),
      path.join(homeDir, ".trae-cn", "skills"),
    ]) {
      const linkPath = path.join(targetDir, "review");
      expect(lstatSync(linkPath).isSymbolicLink()).toBe(true);
      expect(realLinkTarget(linkPath)).toBe(path.dirname(sourceSkillPath));
    }
    expect(existsSync(path.join(codexHome, "skills", "review"))).toBe(false);
  });

  test("keeps native provider roots available before an agent starts", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "paseo-skill-materializer-empty-"));
    const homeDir = path.join(root, "home");
    const codexHome = path.join(root, "codex-home");
    const materializer = new SkillMaterializer({
      paseoHome: path.join(root, "paseo-home"),
      homeDir,
      codexHome,
      logger: createTestLogger(),
    });

    await materializer.sync([], { ensureNativeDirs: true });

    expect(existsSync(path.join(homeDir, ".agents", "skills"))).toBe(true);
    expect(existsSync(path.join(codexHome, "skills"))).toBe(true);
    expect(existsSync(path.join(homeDir, ".claude", "skills"))).toBe(true);
    expect(existsSync(path.join(homeDir, ".trae", "skills"))).toBe(true);
    expect(existsSync(path.join(homeDir, ".trae-cn", "skills"))).toBe(true);
  });

  test("removes stale Paseo-managed symlinks but never clobbers native entries", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "paseo-skill-materializer-cleanup-"));
    const paseoHome = path.join(root, "paseo-home");
    const homeDir = path.join(root, "home");
    const codexHome = path.join(root, "codex-home");
    const materializer = new SkillMaterializer({
      paseoHome,
      homeDir,
      codexHome,
      logger: createTestLogger(),
    });

    await materializer.sync([makeSkill()]);
    const targetDir = path.join(homeDir, ".agents", "skills");
    const userEntry = path.join(targetDir, "review-user-owned");
    mkdirSync(userEntry, { recursive: true });
    writeFileSync(path.join(userEntry, "SKILL.md"), "user-owned");

    await materializer.sync([makeSkill({ enabled: false })]);

    expect(existsSync(path.join(targetDir, "review"))).toBe(false);
    expect(existsSync(userEntry)).toBe(true);
    expect(existsSync(path.join(paseoHome, "skills", "review", "SKILL.md"))).toBe(true);
  });

  test("skips shared .agents link when Codex has a native copy with the same name", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "paseo-skill-materializer-codex-native-"));
    const paseoHome = path.join(root, "paseo-home");
    const homeDir = path.join(root, "home");
    const codexHome = path.join(root, "codex-home");
    const nativeCodexSkill = path.join(codexHome, "skills", "review");
    mkdirSync(nativeCodexSkill, { recursive: true });
    writeFileSync(path.join(nativeCodexSkill, "SKILL.md"), "native codex skill");
    const materializer = new SkillMaterializer({
      paseoHome,
      homeDir,
      codexHome,
      logger: createTestLogger(),
    });

    await materializer.sync([makeSkill()]);

    expect(existsSync(path.join(homeDir, ".agents", "skills", "review"))).toBe(false);
    expect(existsSync(path.join(homeDir, ".claude", "skills", "review"))).toBe(true);
    expect(existsSync(path.join(homeDir, ".trae", "skills", "review"))).toBe(true);
    expect(existsSync(path.join(codexHome, "skills", "review"))).toBe(true);
  });

  test("cleans legacy materialized links and root when sync is enabled or disabled", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "paseo-skill-materializer-legacy-"));
    const paseoHome = path.join(root, "paseo-home");
    const homeDir = path.join(root, "home");
    const codexHome = path.join(root, "codex-home");
    const legacyDir = path.join(paseoHome, "skills-materialized", "review-skill-review");
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(path.join(legacyDir, "SKILL.md"), "legacy");
    for (const targetDir of [
      path.join(homeDir, ".agents", "skills"),
      path.join(codexHome, "skills"),
    ]) {
      mkdirSync(targetDir, { recursive: true });
      symlinkSync(legacyDir, path.join(targetDir, "review"), "dir");
    }
    let syncToAgents = false;
    const materializer = new SkillMaterializer({
      paseoHome,
      homeDir,
      codexHome,
      syncToAgents: () => syncToAgents,
      logger: createTestLogger(),
    });

    await materializer.sync([makeSkill()]);

    expect(existsSync(path.join(paseoHome, "skills-materialized"))).toBe(false);
    expect(existsSync(path.join(homeDir, ".agents", "skills", "review"))).toBe(false);
    expect(existsSync(path.join(codexHome, "skills", "review"))).toBe(false);
    expect(existsSync(path.join(paseoHome, "skills", "review", "SKILL.md"))).toBe(true);

    syncToAgents = true;
    await materializer.sync([makeSkill()]);
    expect(existsSync(path.join(homeDir, ".agents", "skills", "review"))).toBe(true);
  });

  test("does not publish to agent dirs when syncToAgents is disabled", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "paseo-skill-materializer-disabled-sync-"));
    const paseoHome = path.join(root, "paseo-home");
    const homeDir = path.join(root, "home");
    const codexHome = path.join(root, "codex-home");
    const materializer = new SkillMaterializer({
      paseoHome,
      homeDir,
      codexHome,
      syncToAgents: false,
      logger: createTestLogger(),
    });

    await materializer.sync([makeSkill()]);

    expect(existsSync(path.join(paseoHome, "skills", "review", "SKILL.md"))).toBe(true);
    expect(existsSync(path.join(homeDir, ".agents", "skills", "review"))).toBe(false);
    expect(existsSync(path.join(homeDir, ".claude", "skills", "review"))).toBe(false);
  });

  test("resolves disabled skill paths to the provider-visible location", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "paseo-skill-materializer-disabled-paths-"));
    const paseoHome = path.join(root, "paseo-home");
    const homeDir = path.join(root, "home");
    const codexHome = path.join(root, "codex-home");
    const materializer = new SkillMaterializer({
      paseoHome,
      homeDir,
      codexHome,
      logger: createTestLogger(),
    });
    const skills = [makeSkill(), makeSkill({ id: "skill-test", name: "test" })];

    await materializer.sync(skills);

    const codexPaths = await materializer.disabledSkillPaths(skills, ["skill-test"], "codex");
    expect(codexPaths).toEqual([path.join(homeDir, ".agents", "skills", "review", "SKILL.md")]);
    const claudePaths = await materializer.disabledSkillPaths(skills, ["skill-test"], "claude");
    expect(claudePaths).toEqual([path.join(homeDir, ".claude", "skills", "review", "SKILL.md")]);
  });
});
