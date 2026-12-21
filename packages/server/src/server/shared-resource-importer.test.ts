import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createTestLogger } from "../test-utils/test-logger.js";
import { withSharedMcpServers } from "./agent/shared-agent-resources.js";
import { McpStore } from "./mcp/mcp-store.js";
import { SkillStore } from "./skill/skill-store.js";
import {
  importProviderResources,
  importProviderResourcesOnStartup,
} from "./shared-resource-importer.js";

function writeSkill(dir: string, name: string, description: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, "SKILL.md"),
    ["---", `name: ${name}`, `description: ${description}`, "---", "", `# ${name}`, ""].join("\n"),
    "utf8",
  );
}

describe("importProviderResourcesOnStartup", () => {
  let tempRoot: string | null = null;

  afterEach(() => {
    if (tempRoot && existsSync(tempRoot)) {
      rmSync(tempRoot, { recursive: true, force: true });
    }
    tempRoot = null;
  });

  test("imports provider skills and MCP servers while skipping Paseo-managed skill symlinks", async () => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "paseo-resource-importer-"));
    const homeDir = path.join(tempRoot, "home");
    const codexHome = path.join(homeDir, ".codex");
    const paseoHome = path.join(tempRoot, "paseo-home");
    const logger = createTestLogger();
    mkdirSync(homeDir, { recursive: true });

    writeSkill(path.join(homeDir, ".agents", "skills", "alpha"), "alpha", "Alpha skill");
    writeSkill(path.join(homeDir, ".claude", "skills", "bravo"), "bravo", "Bravo skill");
    writeSkill(path.join(homeDir, ".trae", "skills", "charlie"), "charlie", "Charlie skill");

    const materializedSkillDir = path.join(paseoHome, "skills-materialized", "skip-skill-1");
    writeSkill(materializedSkillDir, "skip", "Paseo materialized skill");
    const codexSkillLink = path.join(codexHome, "skills", "skip");
    mkdirSync(path.dirname(codexSkillLink), { recursive: true });
    symlinkSync(materializedSkillDir, codexSkillLink, "dir");

    writeFileSync(
      path.join(codexHome, "config.toml"),
      [
        "[mcp_servers.node_repl]",
        'command = "node"',
        'args = ["server.js"]',
        "[mcp_servers.node_repl.env]",
        'FOO = "bar"',
      ].join("\n"),
      "utf8",
    );
    const claudeConfigDir = path.join(homeDir, "Library", "Application Support", "Claude");
    mkdirSync(claudeConfigDir, { recursive: true });
    writeFileSync(
      path.join(claudeConfigDir, "claude_desktop_config.json"),
      JSON.stringify({ mcpServers: { cloud: { type: "http", url: "https://example.test/mcp" } } }),
      "utf8",
    );
    mkdirSync(path.join(homeDir, ".trae"), { recursive: true });
    writeFileSync(
      path.join(homeDir, ".trae", "traecli.yaml"),
      [
        "mcpServers:",
        "  trae-tool:",
        "    command: uv",
        "    args:",
        "      - run",
        "      - tool.py",
      ].join("\n"),
      "utf8",
    );

    const mcpStore = new McpStore({ paseoHome, logger });
    const skillStore = new SkillStore({ paseoHome, logger });

    const result = await importProviderResourcesOnStartup({
      paseoHome,
      mcpStore,
      skillStore,
      logger,
      homeDir,
      codexHome,
    });

    expect(result.skillsImported).toBe(3);
    expect(result.mcpServersImported).toBe(3);
    expect((await skillStore.list()).map((skill) => skill.name).sort()).toEqual([
      "alpha",
      "bravo",
      "charlie",
    ]);
    for (const skill of await skillStore.list()) {
      expect(skill.source).toBe("builtin");
      expect(skill.enabled).toBe(true);
      expect(skill.tags).toContain("imported");
      expect(skill.path).toMatch(/SKILL\.md$/u);
    }

    const serversByName = new Map((await mcpStore.list()).map((server) => [server.name, server]));
    expect(serversByName.get("node_repl")?.transport).toEqual({
      type: "stdio",
      command: "node",
      args: ["server.js"],
      env: { FOO: "bar" },
    });
    expect(serversByName.get("cloud")?.transport).toEqual({
      type: "http",
      url: "https://example.test/mcp",
    });
    expect(serversByName.get("trae-tool")?.transport).toEqual({
      type: "stdio",
      command: "uv",
      args: ["run", "tool.py"],
    });
    for (const server of await mcpStore.list()) {
      expect(server.enabled).toBe(true);
      expect(JSON.parse(server.originalJson).__paseoImported).toBe(true);
    }
  });

  test("copies full skill directories, deduplicates provider copies, and skips Paseo root links", async () => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "paseo-resource-importer-dedupe-"));
    const homeDir = path.join(tempRoot, "home");
    const codexHome = path.join(homeDir, ".codex");
    const paseoHome = path.join(tempRoot, "paseo-home");
    const logger = createTestLogger();

    const agentsAlpha = path.join(homeDir, ".agents", "skills", "alpha");
    writeSkill(agentsAlpha, "alpha", "Alpha skill");
    mkdirSync(path.join(agentsAlpha, "references"), { recursive: true });
    writeFileSync(path.join(agentsAlpha, "references", "guide.md"), "guide content", "utf8");
    writeSkill(path.join(homeDir, ".claude", "skills", "alpha"), "alpha", "Alpha duplicate");

    const paseoAlpha = path.join(paseoHome, "skills", "alpha");
    writeSkill(paseoAlpha, "alpha", "Paseo copy");
    mkdirSync(path.join(codexHome, "skills"), { recursive: true });
    symlinkSync(paseoAlpha, path.join(codexHome, "skills", "alpha"), "dir");

    const mcpStore = new McpStore({ paseoHome, logger });
    const skillStore = new SkillStore({ paseoHome, logger });
    const result = await importProviderResources({
      paseoHome,
      mcpStore,
      skillStore,
      logger,
      homeDir,
      codexHome,
    });

    expect(result.skillsImported).toBe(1);
    const skills = await skillStore.list();
    expect(skills).toHaveLength(1);
    expect(skills[0]).toMatchObject({
      name: "alpha",
      path: path.join(paseoAlpha, "SKILL.md"),
      tags: ["imported", "agents", "claude"],
    });
    expect(readFileSync(path.join(paseoAlpha, "references", "guide.md"), "utf8")).toBe(
      "guide content",
    );
  });

  test.each([
    {
      format: "TOML",
      configPath: ".codex/config.toml",
      content: [
        "[mcp_servers.disabled]",
        'command = "disabled-server"',
        "enabled = false # Keep disabled on import",
        "[mcp_servers.enabled]",
        'command = "enabled-server"',
        "enabled = true",
        "[mcp_servers.default]",
        'command = "default-server"',
      ].join("\n"),
    },
    {
      format: "JSON",
      configPath: ".claude/settings.json",
      content: JSON.stringify({
        mcpServers: {
          disabled: { url: "https://example.test/disabled", enabled: false },
          enabled: { url: "https://example.test/enabled", enabled: true },
          default: { url: "https://example.test/default" },
        },
      }),
    },
    {
      format: "YAML",
      configPath: ".trae-cn/traecli.yaml",
      content: [
        "mcpServers:",
        "  disabled:",
        "    command: disabled-server",
        "    enabled: false",
        "  enabled:",
        "    command: enabled-server",
        "    enabled: true",
        "  default:",
        "    command: default-server",
      ].join("\n"),
    },
  ])("respects source enabled state on first $format import", async ({ configPath, content }) => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "paseo-resource-importer-enabled-"));
    const homeDir = path.join(tempRoot, "home");
    const codexHome = path.join(homeDir, ".codex");
    const paseoHome = path.join(tempRoot, "paseo-home");
    const logger = createTestLogger();
    const sourcePath = path.join(homeDir, configPath);
    mkdirSync(path.dirname(sourcePath), { recursive: true });
    writeFileSync(sourcePath, content, "utf8");

    const mcpStore = new McpStore({ paseoHome, logger });
    const skillStore = new SkillStore({ paseoHome, logger });
    const result = await importProviderResourcesOnStartup({
      paseoHome,
      mcpStore,
      skillStore,
      logger,
      homeDir,
      codexHome,
    });

    expect(result.mcpServersImported).toBe(3);
    const persistedStore = new McpStore({ paseoHome, logger });
    expect(
      Object.fromEntries(
        (await persistedStore.list()).map((server) => [server.name, server.enabled]),
      ),
    ).toEqual({ disabled: false, enabled: true, default: true });
    const config = withSharedMcpServers(
      { provider: "codex", cwd: homeDir },
      await persistedStore.list(),
    );
    expect(Object.keys(config.mcpServers ?? {}).sort()).toEqual(["default", "enabled"]);
  });

  test.each([true, false])(
    "preserves a manual enabled=%s choice when imported metadata changes",
    async (enabled) => {
      tempRoot = mkdtempSync(path.join(os.tmpdir(), "paseo-resource-importer-choice-"));
      const homeDir = path.join(tempRoot, "home");
      const codexHome = path.join(homeDir, ".codex");
      const paseoHome = path.join(tempRoot, "paseo-home");
      const logger = createTestLogger();
      const sourcePath = path.join(codexHome, "config.toml");
      mkdirSync(codexHome, { recursive: true });
      const sourceConfig = [
        "[mcp_servers.tool]",
        'command = "old-server"',
        `enabled = ${!enabled}`,
      ].join("\n");
      writeFileSync(sourcePath, sourceConfig, "utf8");
      const mcpStore = new McpStore({ paseoHome, logger });
      const options = {
        paseoHome,
        mcpStore,
        skillStore: new SkillStore({ paseoHome, logger }),
        logger,
        homeDir,
        codexHome,
      };
      await importProviderResourcesOnStartup(options);
      const server = (await mcpStore.list())[0]!;
      expect(server.enabled).toBe(!enabled);
      await mcpStore.update({ id: server.id, enabled });

      writeFileSync(sourcePath, sourceConfig.replace("old-server", "new-server"), "utf8");
      const reloadedStore = new McpStore({ paseoHome, logger });
      await importProviderResources({ ...options, mcpStore: reloadedStore });

      const persistedServers = await new McpStore({ paseoHome, logger }).list();
      expect(persistedServers).toHaveLength(1);
      expect(persistedServers[0]).toMatchObject({
        id: server.id,
        enabled,
        transport: { type: "stdio", command: "new-server" },
      });
    },
  );

  test("preserves disabled imported resources on later startup imports", async () => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "paseo-resource-importer-preserve-"));
    const homeDir = path.join(tempRoot, "home");
    const codexHome = path.join(homeDir, ".codex");
    const paseoHome = path.join(tempRoot, "paseo-home");
    const logger = createTestLogger();

    writeSkill(path.join(homeDir, ".agents", "skills", "alpha"), "alpha", "Alpha skill");
    mkdirSync(codexHome, { recursive: true });
    writeFileSync(
      path.join(codexHome, "config.toml"),
      ["[mcp_servers.node_repl]", 'command = "node"'].join("\n"),
      "utf8",
    );

    const mcpStore = new McpStore({ paseoHome, logger });
    const skillStore = new SkillStore({ paseoHome, logger });
    await importProviderResourcesOnStartup({
      paseoHome,
      mcpStore,
      skillStore,
      logger,
      homeDir,
      codexHome,
    });

    const skill = (await skillStore.list())[0]!;
    const server = (await mcpStore.list())[0]!;
    await skillStore.update({ id: skill.id, enabled: false });
    await mcpStore.update({ id: server.id, enabled: false });

    await importProviderResourcesOnStartup({
      paseoHome,
      mcpStore,
      skillStore,
      logger,
      homeDir,
      codexHome,
    });

    expect(await skillStore.list()).toHaveLength(1);
    expect((await skillStore.list())[0]?.enabled).toBe(false);
    expect(await mcpStore.list()).toHaveLength(1);
    expect((await mcpStore.list())[0]?.enabled).toBe(false);
  });

  test("discovers resources added after startup without rewriting unchanged entries", async () => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "paseo-resource-importer-refresh-"));
    const homeDir = path.join(tempRoot, "home");
    const codexHome = path.join(homeDir, ".codex");
    const paseoHome = path.join(tempRoot, "paseo-home");
    const logger = createTestLogger();

    writeSkill(path.join(homeDir, ".agents", "skills", "alpha"), "alpha", "Alpha skill");
    mkdirSync(codexHome, { recursive: true });
    writeFileSync(
      path.join(codexHome, "config.toml"),
      ["[mcp_servers.node_repl]", 'command = "node"'].join("\n"),
      "utf8",
    );

    const mcpStore = new McpStore({ paseoHome, logger });
    const skillStore = new SkillStore({ paseoHome, logger });
    await importProviderResources({
      paseoHome,
      mcpStore,
      skillStore,
      logger,
      homeDir,
      codexHome,
    });

    const alphaUpdatedAt = (await skillStore.list())[0]!.updatedAt;
    const nodeUpdatedAt = (await mcpStore.list())[0]!.updatedAt;

    writeSkill(path.join(homeDir, ".trae-cn", "skills", "bravo"), "bravo", "Bravo skill");
    mkdirSync(path.join(homeDir, ".trae-cn"), { recursive: true });
    writeFileSync(
      path.join(homeDir, ".trae-cn", "traecli.yaml"),
      ["mcpServers:", "  search:", "    command: search-server"].join("\n"),
      "utf8",
    );

    await importProviderResources({
      paseoHome,
      mcpStore,
      skillStore,
      logger,
      homeDir,
      codexHome,
    });

    expect((await skillStore.list()).map((skill) => skill.name).sort()).toEqual(["alpha", "bravo"]);
    expect((await mcpStore.list()).map((server) => server.name).sort()).toEqual([
      "node_repl",
      "search",
    ]);
    expect((await skillStore.list()).find((skill) => skill.name === "alpha")?.updatedAt).toBe(
      alphaUpdatedAt,
    );
    expect((await mcpStore.list()).find((server) => server.name === "node_repl")?.updatedAt).toBe(
      nodeUpdatedAt,
    );
  });
});
