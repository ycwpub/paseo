import { expect, test, vi } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeAgentClient } from "./agent.js";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import type { ClaudeQueryFactory, ClaudeQueryInput } from "./query.js";

test("R1 first native initialization separates concurrent managed selections and preserves private config", async () => {
  const root = mkdtempSync(join(tmpdir(), "b05-r1-native-"));
  const home = join(root, "home");
  const cwd = join(root, "cwd");
  mkdirSync(cwd);
  const skills = join(home, ".claude/skills");
  mkdirSync(skills, { recursive: true });
  mkdirSync(join(skills, "private"));
  writeFileSync(
    join(skills, "private/SKILL.md"),
    "---\nname: private\ndescription: private\n---\n",
  );
  const settings = join(home, ".claude/settings.json");
  writeFileSync(settings, JSON.stringify({ permissions: { deny: ["Bash(secret)"] } }));
  const auth = join(home, ".claude/.credentials.json");
  writeFileSync(auth, "private-auth-bytes");
  const managed = ["old", "new"].map((name) => {
    const directory = join(root, "skills-materialized", name);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "SKILL.md"), `---\nname: ${name}\ndescription: ${name}\n---\n`);
    symlinkSync(directory, join(skills, name));
    return join(directory, "SKILL.md");
  });
  const launches: ClaudeQueryInput[] = [];
  const queryFactory = vi.fn((input: ClaudeQueryInput) => {
    launches.push(input);
    return { close: vi.fn(), return: vi.fn().mockResolvedValue(undefined) };
  }) as unknown as ClaudeQueryFactory;
  const client = new ClaudeAgentClient({
    logger: createTestLogger(),
    queryFactory,
    resolveBinary: async () => "/fixture/default-claude",
  });
  const sessions = [];
  try {
    for (const disabledSkillPaths of [managed, managed.slice(1), undefined]) {
      const session = await client.createSession(
        { provider: "claude", cwd },
        { env: { HOME: home }, disabledSkillPaths },
      );
      sessions.push(session);
      await (session as unknown as { ensureQuery(): Promise<unknown> }).ensureQuery();
    }
    expect(launches).toHaveLength(3);
    console.log(
      "R1 first initialization options",
      launches.map(({ options }) => ({
        skills: options.skills ?? "OMITTED",
        settingSources: options.settingSources,
        home: options.env?.HOME,
      })),
    );
    expect(launches[0].options.skills).toBeDefined();
    expect(launches[0].options.skills).toContain("private");
    expect(launches[0].options.skills).not.toContain("old");
    expect(launches[0].options.skills).not.toContain("new");
    expect(launches[1].options.skills).toContain("old");
    expect(launches[1].options.skills).toContain("private");
    expect(launches[1].options.skills).not.toContain("new");
    expect(launches[2].options.skills).toBeUndefined();
    for (const { options } of launches) {
      expect(options.settingSources).toEqual(["user", "project", "local"]);
      expect(options.env?.HOME).toBe(home);
      expect(options.allowDangerouslySkipPermissions).toBe(true);
    }
    expect(readFileSync(auth, "utf8")).toBe("private-auth-bytes");
    expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual({
      permissions: { deny: ["Bash(secret)"] },
    });
    for (const name of ["old", "new"]) expect(existsSync(join(skills, name))).toBe(true);
  } finally {
    await Promise.all(sessions.map((session) => session.close()));
    rmSync(root, { recursive: true, force: true });
    expect(existsSync(root)).toBe(false);
  }
});
