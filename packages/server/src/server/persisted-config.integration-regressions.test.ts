import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  editPersistedConfig,
  getPersistedConfigValue,
  loadPersistedConfigAsync,
  PersistedConfigSchema,
  readPersistedConfig,
  savePersistedConfigAsync,
} from "./persisted-config.js";

describe("integrated daemon configuration", () => {
  test("async runtime writes and CLI edits preserve feature configuration", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "paseo-config-integration-"));
    try {
      const config = PersistedConfigSchema.parse({
        daemon: {
          tools: { enabled: true, groups: { browser: false } },
          usage: { enabled: true },
          externalProxy: { enabled: false, captureHttpsPaths: true, rules: [] },
          toolAudit: { enabled: true, rules: [] },
          clientAccess: { requireApproval: true },
          instructionTemplates: [{ id: "review", name: "Review", content: "Review changes" }],
          relay: {
            enabled: true,
            requireProtectedSecurity: true,
            endpoints: [{ endpoint: "relay.example:443", useTls: true }],
            local: { enabled: false, listen: "0.0.0.0:6769" },
          },
        },
        agents: {
          resumeOnStartup: true,
          resumePrompt: "Continue",
          providers: {
            aiden: { command: ["aiden"] },
            traecli: { extends: "acp", label: "TRAE CLI", command: ["traecli", "acp", "serve"] },
          },
          metadataGeneration: { providers: [{ provider: "aiden" }], instructions: "Be concise" },
        },
        features: {
          voiceMode: {
            enabled: true,
            tts: { provider: "openai", apiKey: "tts-secret", voice: "Aiden" },
          },
        },
      });
      await savePersistedConfigAsync(home, config);
      expect(await loadPersistedConfigAsync(home)).toEqual(config);
      editPersistedConfig(home, "agents.metadataGeneration.instructions", { value: "Summarize" });
      const edited = readPersistedConfig(home);
      expect(getPersistedConfigValue(edited, "agents.metadataGeneration.instructions")).toBe(
        "Summarize",
      );
      expect(edited.daemon).toEqual(config.daemon);
      expect(edited.agents?.providers).toEqual(config.agents?.providers);
      expect(edited.features).toEqual(config.features);
      expect(JSON.parse(readFileSync(path.join(home, "config.json"), "utf8"))).toEqual(edited);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test.each([
    { plugins: { example: { source: "directory", path: "/tmp/plugin", enabeld: true } } },
    { agents: { skills: { selection: { mode: "all", skils: [] } } } },
    { worktrees: { servicePorts: { range: "4000-4010", typo: true } } },
  ])("rejects unknown fields in shared config shapes: %j", (config) => {
    expect(PersistedConfigSchema.safeParse(config).success).toBe(false);
  });
});
