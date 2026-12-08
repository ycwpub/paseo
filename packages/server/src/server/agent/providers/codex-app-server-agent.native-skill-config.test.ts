import { expect, test } from "vitest";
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
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CodexAppServerAgentClient } from "./codex-app-server-agent.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";

test.each([
  { fallback: false, scenario: "document" },
  ...[
    "document",
    "directory",
    "symlink",
    "name",
    "session-enable",
    "session-disable",
    "duplicate",
    "project",
    "invalid",
    "read-error",
  ].map((scenario) => ({ fallback: true, scenario })),
])(
  "R3 native config $scenario fallback=$fallback",
  async ({ fallback, scenario }) => {
    const root = mkdtempSync(join(tmpdir(), "b05-r3-config-"));
    const home = join(root, "home");
    const actual = join(root, "actual-codex");
    const misleading = join(root, "inactive-codex");
    const cwd = join(root, "cwd");
    for (const dir of [home, actual, misleading, cwd]) mkdirSync(dir);
    for (const name of ["private-disabled", "private-enabled"]) {
      mkdirSync(join(actual, "skills", name), { recursive: true });
      writeFileSync(
        join(actual, "skills", name, "SKILL.md"),
        `---\nname: ${name}\ndescription: ${name}\n---\n`,
      );
    }
    mkdirSync(join(home, ".agents/skills"), { recursive: true });
    symlinkSync(join(actual, "skills/private-disabled"), join(home, ".agents/skills/alias"));
    const configBytes = `[[skills.config]]\npath = '${join(actual, "skills/private-disabled/SKILL.md")}'\nenabled = false\n`;
    writeFileSync(join(actual, "config.toml"), configBytes);
    writeFileSync(join(actual, "auth.json"), "private-auth");
    writeFileSync(
      join(actual, "resolved-config.json"),
      JSON.stringify({
        skills: {
          config: [
            { path: join(actual, "skills/private-disabled/SKILL.md"), enabled: false },
            { path: join(actual, "skills/private-enabled/SKILL.md"), enabled: true },
          ],
        },
      }),
    );
    const disabledDoc = join(actual, "skills/private-disabled/SKILL.md");
    const rulesByScenario: Record<string, unknown[]> = {
      directory: [{ path: dirname(disabledDoc), enabled: false }],
      symlink: [{ path: join(home, ".agents/skills/alias/SKILL.md"), enabled: false }],
      name: [{ name: " private-disabled ", enabled: false }],
      duplicate: [
        { path: disabledDoc, enabled: false },
        { name: "private-disabled", enabled: true },
        { path: disabledDoc, enabled: false },
      ],
      invalid: [{ path: disabledDoc, enabled: "wrong" }],
    };
    const userRules = rulesByScenario[scenario] ?? [
      { path: disabledDoc, enabled: scenario === "session-disable" },
    ];
    const sessionRules: Record<string, unknown[]> = {
      "session-enable": [{ name: "private-disabled", enabled: true }],
      "session-disable": [{ name: "private-disabled", enabled: false }],
    };
    const userLayer = {
      name: { type: "user", file: join(actual, "config.toml"), profile: "fixture-profile" },
      config: { skills: { config: userRules } },
      disabledReason: null,
    };
    const layers = [
      {
        name: { type: "sessionFlags" },
        config: { skills: { config: sessionRules[scenario] ?? [] } },
        disabledReason: null,
      },
      ...(scenario === "project"
        ? [
            {
              name: { type: "project", dotCodexFolder: cwd },
              config: { skills: { config: [{ name: "private-enabled", enabled: false }] } },
              disabledReason: null,
            },
          ]
        : []),
      userLayer,
    ];
    writeFileSync(join(actual, "config-layers.json"), JSON.stringify(layers));
    const transcript = join(root, "transcript.jsonl");
    const client = new CodexAppServerAgentClient(createTestLogger(), {
      command: {
        mode: "replace",
        argv: [
          process.execPath,
          join(
            dirname(fileURLToPath(import.meta.url)),
            "codex/test-utils/native-skill-config-app-server.cjs",
          ),
        ],
      },
      env: {
        HOME: home,
        CODEX_HOME: misleading,
        R3_ACTUAL_HOME: actual,
        R3_TRANSCRIPT: transcript,
        R3_FALLBACK: fallback ? "1" : "0",
        R3_CONFIG_ERROR: scenario === "read-error" ? "1" : "0",
      },
    });
    Object.assign(client, {
      goalsEnabledPromise: Promise.resolve(false),
      autoReviewEnabledPromise: Promise.resolve(false),
    });
    const session = await client.createSession({ provider: "codex", cwd, model: "fixture" });
    try {
      await session.getRuntimeInfo!();
      if (scenario === "invalid" || scenario === "read-error") {
        await expect(session.listCommands!()).rejects.toThrow(/config/i);
      } else {
        const commands = await session.listCommands!();
        expect(
          commands.filter((entry) => entry.kind === "skill").map((entry) => entry.name),
        ).toEqual(
          scenario === "directory" || scenario === "session-enable"
            ? ["private-disabled", "private-enabled"]
            : ["private-enabled"],
        );
      }
      expect(readFileSync(join(actual, "config.toml"), "utf8")).toBe(configBytes);
      expect(readFileSync(join(actual, "auth.json"), "utf8")).toBe("private-auth");
      expect(session.describePersistence()?.metadata?.codexHome).toBe(actual);
    } finally {
      await session.close();
      const events = readFileSync(transcript, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      rmSync(root, { recursive: true, force: true });
      expect(existsSync(root)).toBe(false);
      for (const event of events.filter((entry) => entry.type === "spawn")) {
        expect(() => process.kill(event.pid, 0)).toThrow(
          expect.objectContaining({ code: "ESRCH" }),
        );
        console.log("R3 fixture strict ESRCH", event.pid);
      }
      if (fallback && scenario !== "read-error") {
        expect(
          events.some(
            (entry) =>
              entry.message?.method === "config/read" &&
              entry.message.params.includeLayers === true,
          ),
        ).toBe(true);
      }
    }
  },
  15_000,
);
