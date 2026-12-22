import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";
import { McpStore } from "./mcp/mcp-store.js";
import { refreshSharedResourcesFromDisk } from "./shared-resource-refresh.js";
import { SkillMaterializer } from "./skill/skill-materializer.js";
import { SkillStore } from "./skill/skill-store.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("refreshSharedResourcesFromDisk", () => {
  test("imports agent edits from disk before later syncs can overwrite them", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "shared-resource-refresh-"));
    tempDirs.push(root);
    const paseoHome = path.join(root, "paseo-home");
    const homeDir = path.join(root, "home");
    const codexHome = path.join(root, "codex-home");
    const logger = pino({ level: "silent" });
    const materializer = new SkillMaterializer({ paseoHome, homeDir, codexHome, logger });
    const skillStore = new SkillStore({
      paseoHome,
      logger,
      onChanged: (skills) => materializer.sync(skills),
    });
    const mcpStore = new McpStore({ paseoHome, logger });

    const review = await skillStore.create({
      name: "review",
      description: "Initial description",
      content: "Initial body.",
    });
    await mcpStore.create({
      name: "first",
      description: "Initial MCP description",
      transport: { type: "stdio", command: "first" },
    });

    const skillPath = path.join(paseoHome, "skills", "review", "SKILL.md");
    await writeFile(
      skillPath,
      '---\nname: "review"\ndescription: "Agent edited description"\n---\n\nAgent edited body.\n',
    );
    await utimes(skillPath, new Date(2000), new Date(2000));
    const skillsJsonPath = path.join(paseoHome, "skills.json");
    await utimes(skillsJsonPath, new Date(1000), new Date(1000));

    const mcpJsonPath = path.join(paseoHome, "mcp.json");
    const persistedMcp = JSON.parse(await readFile(mcpJsonPath, "utf8")) as {
      servers: Array<Record<string, unknown>>;
    };
    persistedMcp.servers[0]!.description = "Agent edited MCP description";
    await writeFile(mcpJsonPath, JSON.stringify(persistedMcp, null, 2));

    const nativeSkillDir = path.join(homeDir, ".claude", "skills", "native");
    await mkdir(nativeSkillDir, { recursive: true });
    await writeFile(
      path.join(nativeSkillDir, "SKILL.md"),
      "---\nname: native\ndescription: Native skill\n---\nNative body.",
    );

    const result = await refreshSharedResourcesFromDisk({
      paseoHome,
      mcpStore,
      skillStore,
      logger,
      homeDir,
      codexHome,
      now: () => 5000,
    });

    expect(result.updatedSkills).toBe(1);
    expect(result.skills.find((skill) => skill.id === review.id)).toMatchObject({
      description: "Agent edited description",
      updatedAt: 5000,
    });
    expect(result.skills.find((skill) => skill.id === review.id)?.content).toContain(
      "Agent edited body.",
    );
    expect(result.skills.some((skill) => skill.name === "native")).toBe(true);
    expect(result.mcpServers[0]).toMatchObject({ description: "Agent edited MCP description" });

    const persistedSkills = JSON.parse(await readFile(skillsJsonPath, "utf8")) as {
      skills: Array<{ id: string; content?: string }>;
    };
    expect(persistedSkills.skills.find((skill) => skill.id === review.id)?.content).toContain(
      "Agent edited body.",
    );

    await skillStore.update({ id: review.id, tags: ["touched"] });
    expect(await readFile(skillPath, "utf8")).toContain("Agent edited body.");
  });
});
