import { expect, test } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CodexAppServerAgentClient } from "./codex-app-server-agent.js";
import { AgentManager } from "../agent-manager.js";
import { AgentStorage } from "../agent-storage.js";
import { SkillMaterializer } from "../../skill/skill-materializer.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import type { Skill } from "@getpaseo/protocol/messages";

test("S1 F1 empty/selected/default sessions isolate native Skill rules with shared HOME and cwd", async () => {
  const root = mkdtempSync(join(tmpdir(), "b05-s1-native-selection-"));
  const home = join(root, "home");
  const cwd = join(root, "workspace");
  const codexHome = join(home, ".codex");
  mkdirSync(cwd);
  mkdirSync(join(home, ".agents/skills/private"), { recursive: true });
  writeFileSync(
    join(home, ".agents/skills/private/SKILL.md"),
    "---\nname: private\ndescription: private\n---\nprivate nonce\n",
  );
  mkdirSync(codexHome);
  writeFileSync(join(codexHome, "auth.json"), "fixture auth");
  writeFileSync(join(codexHome, "config.toml"), "fixture user config");
  const previous = { HOME: process.env.HOME, CODEX_HOME: process.env.CODEX_HOME };
  process.env.HOME = home;
  process.env.CODEX_HOME = codexHome;
  const logger = createTestLogger();
  const transcript = join(root, "transcript.jsonl");
  const client = new CodexAppServerAgentClient(logger, {
    command: {
      mode: "replace",
      argv: [
        process.execPath,
        join(
          dirname(fileURLToPath(import.meta.url)),
          "codex/test-utils/skill-selection-app-server.cjs",
        ),
      ],
    },
    env: { HOME: home, CODEX_HOME: codexHome, S1_TRANSCRIPT: transcript },
  });
  // Avoid unrelated capability probes; no real Codex process or provider is used.
  Object.assign(client, {
    goalsEnabledPromise: Promise.resolve(false),
    autoReviewEnabledPromise: Promise.resolve(false),
  });
  const storage = new AgentStorage(join(root, "storage"), logger);
  const materializer = new SkillMaterializer({ paseoHome: root, homeDir: home, logger });
  const skills = ["old", "new"].map(
    (id) =>
      ({
        id,
        name: id,
        enabled: true,
        content: `${id} nonce`,
        description: id,
        source: "user",
        tags: [],
        createdAt: 1,
        updatedAt: 1,
      }) satisfies Skill,
  );
  const manager = new AgentManager({
    clients: { codex: client },
    registry: storage,
    logger,
    skillStore: { list: () => skills },
    skillMaterializer: materializer,
  });
  const create = (selectedSkillIds?: string[]) =>
    manager.createAgent({ provider: "codex", cwd, model: "fixture-model" }, undefined, {
      workspaceId: "fixture",
      selectedSkillIds,
    });
  const commands = async (id: string) =>
    (await manager.listCommandsForAgent(id))
      .filter((command) => command.kind === "skill")
      .map((command) => command.name)
      .sort();
  try {
    const empty = await create([]);
    expect(await commands(empty.id)).toEqual(["private"]);
    const selected = await create(["old"]);
    const defaults = await create();
    expect(await commands(selected.id)).toEqual(["old", "private"]);
    expect(await commands(defaults.id)).toEqual(["new", "old", "private"]);
    expect(await commands(empty.id)).toEqual(["private"]);
    expect(readdirSync(join(home, ".agents/skills")).sort()).toEqual(["new", "old", "private"]);
    expect(readdirSync(join(codexHome, "skills"))).toEqual([]);
    const events = readFileSync(transcript, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const spawns = events.filter((event) => event.type === "spawn");
    const starts = events.filter((event) => event.message?.method === "thread/start");
    expect(spawns).toHaveLength(3);
    expect(starts).toHaveLength(3);
    const disabledPaths = skills.map((skill) =>
      join(home, ".agents", "skills", skill.name, "SKILL.md"),
    );
    expect(starts[0].message.params.config.skills.config).toEqual(
      disabledPaths.map((path) => ({ path, enabled: false })),
    );
    expect(starts[1].message.params.config.skills.config).toEqual([
      { path: disabledPaths[1], enabled: false },
    ]);
    expect(starts[2].message.params.config?.skills).toBeUndefined();
    expect(spawns[0].argv).toContain(
      `skills.config=[${disabledPaths.map((path) => `{path=${JSON.stringify(path)},enabled=false}`).join(",")}]`,
    );
    expect(spawns[1].argv).toContain(
      `skills.config=[{path=${JSON.stringify(disabledPaths[1])},enabled=false}]`,
    );
    expect(spawns[2].argv).not.toContain("-c");
    expect(events.some((event) => event.message?.method === "skills/config/write")).toBe(false);
    expect(readFileSync(join(codexHome, "auth.json"), "utf8")).toBe("fixture auth");
    expect(readFileSync(join(codexHome, "config.toml"), "utf8")).toBe("fixture user config");
    expect(manager.listAgents().map((agent) => agent.cwd)).toEqual([cwd, cwd, cwd]);
  } finally {
    manager.prepareForShutdown();
    await Promise.all(manager.listAgents().map((agent) => manager.closeAgent(agent.id)));
    await manager.flushForShutdown();
    await storage.flush();
    const events = existsSync(transcript)
      ? readFileSync(transcript, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
      : [];
    for (const event of events.filter((entry) => entry.type === "spawn")) {
      expect(() => process.kill(event.pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    }
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
    expect(existsSync(root)).toBe(false);
  }
}, 20_000);
