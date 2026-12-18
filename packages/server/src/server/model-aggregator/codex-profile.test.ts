import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  rootKeyEquals,
  setRootKey,
  upsertAggregatorProviderToml,
  writeCodexAggregatorConfig,
} from "./codex-profile.js";

const originals: string[] = [];
afterEach(async () => {
  await Promise.all(originals.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempHome() {
  const dir = await mkdtemp(path.join(tmpdir(), "agg-codex-"));
  originals.push(dir);
  return dir;
}

describe("upsertAggregatorProviderToml", () => {
  it("appends a provider block to an empty config", () => {
    const out = upsertAggregatorProviderToml("", "127.0.0.1", 8791);
    expect(out).toContain("[model_providers.aggregator]");
    expect(out).toContain('base_url = "http://127.0.0.1:8791/v1"');
    expect(out).toContain("[model_providers.aggregator.auth]");
  });

  it("replaces an existing aggregator block including its auth subtable", () => {
    const input = [
      'model = "old"',
      "",
      "[model_providers.aggregator]",
      'base_url = "http://127.0.0.1:9999/v1"',
      "",
      "[model_providers.aggregator.auth]",
      'command = "old-cmd"',
      "",
      "[model_providers.ferry]",
      'base_url = "http://127.0.0.1:8790/v1"',
      "",
    ].join("\n");
    const out = upsertAggregatorProviderToml(input, "127.0.0.1", 8791);
    expect(out).toContain('base_url = "http://127.0.0.1:8791/v1"');
    expect(out).not.toContain("9999");
    expect(out).not.toContain("old-cmd");
    // Other providers preserved.
    expect(out).toContain("[model_providers.ferry]");
    expect(out).toContain("8790");
    // model root key preserved.
    expect(out).toContain('model = "old"');
  });

  it("is idempotent across repeated upserts", () => {
    const once = upsertAggregatorProviderToml("foo = 1\n", "127.0.0.1", 8791);
    const twice = upsertAggregatorProviderToml(once, "127.0.0.1", 8791);
    expect(twice.match(/\[model_providers\.aggregator\]/g)).toHaveLength(1);
    expect(twice.match(/\[model_providers\.aggregator\.auth\]/g)).toHaveLength(1);
    expect(twice).toBe(once);
  });
});

describe("setRootKey", () => {
  it("inserts a root key at the top when absent", () => {
    const out = setRootKey("[model_providers.ferry]\nx=1\n", "model_provider", '"aggregator"');
    expect(out.startsWith('model_provider = "aggregator"')).toBe(true);
  });

  it("replaces an existing root key without touching table-scoped keys", () => {
    const input =
      'model_provider = "ferry"\n\n[model_providers.aggregator]\nmodel_provider = "nested"\n';
    const out = setRootKey(input, "model_provider", '"aggregator"');
    expect(rootKeyEquals(out, "model_provider", "aggregator")).toBe(true);
    expect(out).toContain('model_provider = "nested"');
  });
});

describe("writeCodexAggregatorConfig", () => {
  it("writes provider, backup and optional profile into a temp CODEX home", async () => {
    const home = await tempHome();
    await mkdir(path.join(home, ".codex"));
    await writeFile(path.join(home, ".codex", "config.toml"), 'model = "keep-me"\n', "utf8");

    const result = await writeCodexAggregatorConfig({
      userHome: home,
      host: "127.0.0.1",
      port: 8791,
      makeDefault: true,
      writeProfileFile: true,
    });

    expect(result.providerPresent).toBe(true);
    expect(result.isDefault).toBe(true);
    expect(result.profilePresent).toBe(true);
    expect(result.backupPath).toBeTruthy();

    const config = await readFile(path.join(home, ".codex", "config.toml"), "utf8");
    expect(config).toContain('model = "keep-me"');
    expect(config).toContain('model_provider = "aggregator"');
    const profile = await readFile(path.join(home, ".codex", "agg.config.toml"), "utf8");
    expect(profile).toContain('model_provider = "aggregator"');
  });
});
