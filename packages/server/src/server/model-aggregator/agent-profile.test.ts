import { mkdtemp, readFile, rm, stat, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeAgentProfile, fetchAggregatorModelCatalog } from "./agent-profile.js";
import type { AggregatorModelEntry } from "@getpaseo/protocol/model-aggregator";

const tempDirs: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const models: AggregatorModelEntry[] = [
  { id: "team/main", display_name: "Team Main", context_window: 128000 },
  { id: "team/mini", display_name: "Team Mini" },
];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("writeAgentProfile", () => {
  it("replaces Codex config with a backup, catalog and default provider", async () => {
    const userHome = await tempDir("agg-agent-codex-");
    await mkdir(path.join(userHome, ".codex"), { recursive: true });
    const configFile = path.join(userHome, ".codex", "config.toml");
    await writeFile(
      configFile,
      'model_provider = "old"\nmodel_catalog_json = "/old/models.json"\n[model_providers.old]\nbase_url = "https://old"\n',
    );
    const directory = await tempDir("agg-agent-dir-");

    const result = await writeAgentProfile({
      userHome,
      directory,
      host: "127.0.0.1",
      port: 8791,
      agent: "codex",
      mode: "replace",
      model: "team/main",
      makeDefault: true,
      fetchModels: async () => models,
    });

    expect(result.backupPath).toBeTruthy();
    expect(await readFile(result.backupPath!, "utf8")).toContain('model_provider = "old"');
    const updated = await readFile(configFile, "utf8");
    expect(updated).toContain('model_provider = "aggregator"');
    expect(updated).toContain('model = "team/main"');
    expect(updated).toContain("[model_providers.aggregator]");
    expect(updated).toContain('base_url = "http://127.0.0.1:8791/v1"');
    expect(updated).toContain(result.catalogPath!);
    const catalog = JSON.parse(await readFile(result.catalogPath!, "utf8"));
    expect(catalog.models.map((m: { slug: string }) => m.slug)).toEqual(["team/main", "team/mini"]);
    expect(catalog.models[0]).toMatchObject({
      display_name: "Team Main",
      context_window: 128000,
    });
  });

  it("generates an independent Codex profile and executable start script", async () => {
    const userHome = await tempDir("agg-agent-codex-profile-");
    const directory = await tempDir("agg-agent-dir-");

    const result = await writeAgentProfile({
      userHome,
      directory,
      host: "127.0.0.1",
      port: 8791,
      agent: "codex",
      mode: "profile",
      configPath: "~/custom-codex/config.toml",
      fetchModels: async () => models,
    });

    expect(result.configPath).toBe(path.join(userHome, "custom-codex", "config.toml"));
    const config = await readFile(result.configPath, "utf8");
    expect(config).toContain('model_provider = "aggregator"');
    expect(config).toContain('model = "team/main"');
    const start = await readFile(result.startCommandPath!, "utf8");
    expect(start).toContain(`CODEX_HOME='${path.dirname(result.configPath)}'`);
    expect(start).toContain("exec 'codex'");
    expect((await stat(result.startCommandPath!)).mode & 0o111).toBeGreaterThan(0);
  });

  it("merges Claude settings env with backup and clears stale credentials", async () => {
    const userHome = await tempDir("agg-agent-claude-");
    await mkdir(path.join(userHome, ".claude"), { recursive: true });
    const configFile = path.join(userHome, ".claude", "settings.json");
    await writeFile(
      configFile,
      JSON.stringify({ env: { ANTHROPIC_API_KEY: "old", KEEP_ME: "yes" }, theme: "dark" }),
    );
    const directory = await tempDir("agg-agent-dir-");

    const result = await writeAgentProfile({
      userHome,
      directory,
      host: "127.0.0.1",
      port: 8791,
      agent: "claude",
      mode: "replace",
      model: "team/main",
      fetchModels: async () => models,
    });

    expect(result.backupPath).toBeTruthy();
    const updated = JSON.parse(await readFile(configFile, "utf8"));
    expect(updated.theme).toBe("dark");
    expect(updated.env.KEEP_ME).toBe("yes");
    expect(updated.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(updated.env.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:8791");
    expect(updated.env.ANTHROPIC_MODEL).toBe("team/main");
    expect(updated.env.ANTHROPIC_AUTH_TOKEN).toBe("aggregator");
  });

  it("writes remote aggregator protocol and key into generated Claude profiles", async () => {
    const userHome = await tempDir("agg-agent-claude-remote-");
    const directory = await tempDir("agg-agent-dir-");

    const result = await writeAgentProfile({
      userHome,
      directory,
      host: "10.0.0.2",
      port: 8443,
      protocol: "https",
      apiKey: "remote-key-123",
      agent: "claude",
      mode: "profile",
      model: "team/main",
      fetchModels: async () => models,
    });

    const updated = JSON.parse(await readFile(result.configPath, "utf8"));
    expect(updated.env.ANTHROPIC_BASE_URL).toBe("https://10.0.0.2:8443");
    expect(updated.env.ANTHROPIC_AUTH_TOKEN).toBe("remote-key-123");
    const start = await readFile(result.startCommandPath!, "utf8");
    expect(start).toContain("ANTHROPIC_AUTH_TOKEN='remote-key-123'");
  });

  it("merges OpenCode provider config without dropping other providers", async () => {
    const userHome = await tempDir("agg-agent-opencode-");
    await mkdir(path.join(userHome, ".config", "opencode"), { recursive: true });
    const configFile = path.join(userHome, ".config", "opencode", "opencode.json");
    await writeFile(
      configFile,
      JSON.stringify({ provider: { other: { options: { baseURL: "https://other" } } } }),
    );
    const directory = await tempDir("agg-agent-dir-");

    const result = await writeAgentProfile({
      userHome,
      directory,
      host: "127.0.0.1",
      port: 8791,
      agent: "opencode",
      mode: "replace",
      fetchModels: async () => models,
    });

    const updated = JSON.parse(await readFile(result.configPath, "utf8"));
    expect(updated.provider.other).toBeTruthy();
    expect(updated.provider.aggregator.options.baseURL).toBe("http://127.0.0.1:8791/v1");
    expect(Object.keys(updated.provider.aggregator.models)).toEqual(["team/main", "team/mini"]);
    expect(updated.model).toBe("aggregator/team/main");
  });
});

describe("fetchAggregatorModelCatalog", () => {
  it("keeps model entries and parses model conflicts", async () => {
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          object: "list",
          data: [{ id: "a/shared", target_id: "a" }],
          conflicts: [{ model: "a/shared", targetIds: ["a", "b"] }, { model: "broken" }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as typeof fetch;
    const catalog = await fetchAggregatorModelCatalog({ host: "127.0.0.1", port: 8791 }, fetchImpl);
    expect(catalog.models).toEqual([{ id: "a/shared", target_id: "a" }]);
    expect(catalog.conflicts).toEqual([{ model: "a/shared", targetIds: ["a", "b"] }]);
  });

  it("passes wire API and agent query params when provided", async () => {
    let requested = "";
    const fetchImpl = (async (input: RequestInfo | URL) => {
      requested = String(input);
      return new Response(JSON.stringify({ object: "list", data: [{ id: "m1" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    const catalog = await fetchAggregatorModelCatalog(
      { host: "127.0.0.1", port: 8791 },
      fetchImpl,
      { wireApi: "messages", agent: "claude" },
    );
    expect(requested).toBe("http://127.0.0.1:8791/v1/models?wire_api=messages&agent=claude");
    expect(catalog.models).toEqual([{ id: "m1" }]);
  });

  it("sends bearer auth over https when fetching a remote model catalog", async () => {
    let requested = "";
    let headers: Record<string, string> = {};
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requested = String(input);
      headers = (init?.headers ?? {}) as Record<string, string>;
      return new Response(JSON.stringify({ object: "list", data: [{ id: "m1" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    const catalog = await fetchAggregatorModelCatalog(
      { host: "10.0.0.2", port: 8443, protocol: "https", apiKey: "remote-key-123" },
      fetchImpl,
    );
    expect(requested).toBe("https://10.0.0.2:8443/v1/models");
    expect(headers.authorization).toBe("Bearer remote-key-123");
    expect(catalog.models).toEqual([{ id: "m1" }]);
  });
});
