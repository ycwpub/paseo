import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

  test("imports provider skills and MCP servers while skipping Paseo-managed skill symlinks", () => {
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

    const result = importProviderResourcesOnStartup({
      paseoHome,
      mcpStore,
      skillStore,
      logger,
      homeDir,
      codexHome,
    });

    expect(result.skillsImported).toBe(3);
    expect(result.mcpServersImported).toBe(3);
    expect(
      skillStore
        .list()
        .map((skill) => skill.name)
        .sort(),
    ).toEqual(["alpha", "bravo", "charlie"]);
    for (const skill of skillStore.list()) {
      expect(skill.source).toBe("builtin");
      expect(skill.enabled).toBe(true);
      expect(skill.tags).toContain("imported");
      expect(skill.path).toMatch(/SKILL\.md$/u);
    }

    const serversByName = new Map(mcpStore.list().map((server) => [server.name, server]));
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
    for (const server of mcpStore.list()) {
      expect(server.enabled).toBe(true);
      expect(JSON.parse(server.originalJson).__paseoImported).toBe(true);
    }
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
  ])("respects source enabled state on first $format import", ({ configPath, content }) => {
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
    const result = importProviderResourcesOnStartup({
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
      Object.fromEntries(persistedStore.list().map((server) => [server.name, server.enabled])),
    ).toEqual({ disabled: false, enabled: true, default: true });
    const config = withSharedMcpServers({ provider: "codex", cwd: homeDir }, persistedStore.list());
    expect(Object.keys(config.mcpServers ?? {}).sort()).toEqual(["default", "enabled"]);
  });

  test.each([true, false])(
    "preserves a manual enabled=%s choice when imported metadata changes",
    (enabled) => {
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
      importProviderResourcesOnStartup(options);
      const server = mcpStore.list()[0]!;
      expect(server.enabled).toBe(!enabled);
      mcpStore.update({ id: server.id, enabled });

      writeFileSync(sourcePath, sourceConfig.replace("old-server", "new-server"), "utf8");
      const reloadedStore = new McpStore({ paseoHome, logger });
      importProviderResources({ ...options, mcpStore: reloadedStore });

      const persistedServers = new McpStore({ paseoHome, logger }).list();
      expect(persistedServers).toHaveLength(1);
      expect(persistedServers[0]).toMatchObject({
        id: server.id,
        enabled,
        transport: { type: "stdio", command: "new-server" },
      });
    },
  );

  test("preserves disabled imported resources on later startup imports", () => {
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
    importProviderResourcesOnStartup({
      paseoHome,
      mcpStore,
      skillStore,
      logger,
      homeDir,
      codexHome,
    });

    const skill = skillStore.list()[0]!;
    const server = mcpStore.list()[0]!;
    skillStore.update({ id: skill.id, enabled: false });
    mcpStore.update({ id: server.id, enabled: false });

    importProviderResourcesOnStartup({
      paseoHome,
      mcpStore,
      skillStore,
      logger,
      homeDir,
      codexHome,
    });

    expect(skillStore.list()).toHaveLength(1);
    expect(skillStore.list()[0]?.enabled).toBe(false);
    expect(mcpStore.list()).toHaveLength(1);
    expect(mcpStore.list()[0]?.enabled).toBe(false);
  });

  test("discovers resources added after startup without rewriting unchanged entries", () => {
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
    importProviderResources({
      paseoHome,
      mcpStore,
      skillStore,
      logger,
      homeDir,
      codexHome,
    });

    const alphaUpdatedAt = skillStore.list()[0]!.updatedAt;
    const nodeUpdatedAt = mcpStore.list()[0]!.updatedAt;

    writeSkill(path.join(homeDir, ".trae-cn", "skills", "bravo"), "bravo", "Bravo skill");
    mkdirSync(path.join(homeDir, ".trae-cn"), { recursive: true });
    writeFileSync(
      path.join(homeDir, ".trae-cn", "traecli.yaml"),
      ["mcpServers:", "  search:", "    command: search-server"].join("\n"),
      "utf8",
    );

    importProviderResources({
      paseoHome,
      mcpStore,
      skillStore,
      logger,
      homeDir,
      codexHome,
    });

    expect(
      skillStore
        .list()
        .map((skill) => skill.name)
        .sort(),
    ).toEqual(["alpha", "bravo"]);
    expect(
      mcpStore
        .list()
        .map((server) => server.name)
        .sort(),
    ).toEqual(["node_repl", "search"]);
    expect(skillStore.list().find((skill) => skill.name === "alpha")?.updatedAt).toBe(
      alphaUpdatedAt,
    );
    expect(mcpStore.list().find((server) => server.name === "node_repl")?.updatedAt).toBe(
      nodeUpdatedAt,
    );
  });
});
