import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ArkConnectionSchema } from "@getpaseo/protocol/ark-models";
import { writeGatewayConfiguration } from "./installer.js";
import { writeGatewayProfile } from "./profile.js";
import { writePrivateFileAtomic } from "../private-files.js";
import { arkGatewayRoutes } from "../ark/ark-model-gateway.js";
vi.mock("../../executable-resolution/executable-resolution.js", () => ({
  findExecutable: async () => "/bin/echo",
}));
let home: string;
let directory: string;
const provider = ArkConnectionSchema.parse({
  id: "ark-independent",
  api_key: "TEST",
  base_url: "https://provider.example/v1",
  endpoint: "model",
  agents: ["claude", "codex"],
  proxy: { mode: "local" },
});
beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "gateway-profile-"));
  directory = path.join(home, "ModelGateways/local");
  await writeGatewayConfiguration(
    directory,
    4600,
    await arkGatewayRoutes(provider, undefined, async () => ({
      status: "found",
      value: "upstream-secret",
    })),
  );
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});
it("writes a standalone CLI launcher with permanent gateway credentials outside Paseo", async () => {
  const file = await writeGatewayProfile(provider, "claude", directory, home, false);
  const launcher = await readFile(file, "utf8");
  expect(launcher).toContain("http://127.0.0.1:4600");
  expect(launcher).toContain("ark-independent/model");
  expect(launcher).not.toMatch(/upstream-secret|Paseo\.app|worker-entrypoint|\.paseo\//);
  const secrets = JSON.parse(await readFile(path.join(directory, "credentials.json"), "utf8"));
  expect(launcher).toContain(secrets.gatewayToken);
});
it("merges Claude default settings while backing up unrelated existing settings", async () => {
  const settings = path.join(home, ".claude/settings.json");
  await writePrivateFileAtomic(
    settings,
    JSON.stringify({ theme: "dark", env: { KEEP: "yes", ANTHROPIC_API_KEY: "old" } }),
  );
  await writeGatewayProfile(provider, "claude", directory, home, true);
  const result = JSON.parse(await readFile(settings, "utf8"));
  expect(result.theme).toBe("dark");
  expect(result.env.KEEP).toBe("yes");
  expect(result.env.ANTHROPIC_API_KEY).toBeUndefined();
  expect(result.env.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:4600");
  const backups = await readdir(path.dirname(settings));
  expect(backups.some((name) => name.startsWith("settings.json.model-gateway-backup-"))).toBe(true);
});
it("refuses to overwrite an invalid Claude settings file", async () => {
  const settings = path.join(home, ".claude/settings.json");
  await writePrivateFileAtomic(settings, "{invalid");
  await expect(writeGatewayProfile(provider, "claude", directory, home, true)).rejects.toThrow();
  expect(await readFile(settings, "utf8")).toBe("{invalid");
});
it("writes distinct launchers for a non-default model using its Agent connection settings", async () => {
  const selected = ArkConnectionSchema.parse({
    ...provider,
    proxy: { mode: "direct" },
    defaultModelId: "first",
    models: {
      first: { endpoint: "first-model", agents: ["codex"] },
      second: {
        endpoint: "second-model",
        agents: ["claude"],
        agentSettings: { claude: { proxy: { mode: "local" } } },
      },
    },
  });
  await writeGatewayConfiguration(
    directory,
    4600,
    await arkGatewayRoutes(selected, undefined, async () => ({
      status: "found",
      value: "upstream-secret",
    })),
  );
  const file = await writeGatewayProfile(selected, "claude", directory, home, false, "second");
  expect(file).toContain("/second/claude/start.command");
  const launcher = await readFile(file, "utf8");
  expect(launcher).toContain("ark-independent/second-model");
  expect(launcher).not.toContain("first-model");
});
