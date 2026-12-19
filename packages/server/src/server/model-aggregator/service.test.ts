import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ModelAggregatorService } from "./service.js";
import type { AggregatorConfig } from "@getpaseo/protocol/model-aggregator";

const SECRET = "sk-test-secret-1234567890";

function makeConfig(overrides: Partial<AggregatorConfig> = {}): AggregatorConfig {
  return {
    version: 1,
    name: "test-agg",
    host: "127.0.0.1",
    port: 39173,
    autostart: false,
    defaultTargetId: "t1",
    maxBodyBytes: 1024 * 1024,
    targets: [
      {
        id: "t1",
        name: "Primary",
        baseUrl: "http://127.0.0.1:39174/v1",
        auth: { type: "bearer", secretRef: "t1-key" },
      },
    ],
    routes: [
      {
        id: "r1",
        name: "alias",
        enabled: true,
        match: "prefix",
        pattern: "demo-",
        priority: 10,
        targetId: "t1",
      },
    ],
    ...overrides,
  };
}

describe("ModelAggregatorService (isolated home)", () => {
  let root: string;
  let home: string;
  let dir: string;
  let service: ModelAggregatorService;
  let previousLegacyEnv: string | undefined;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "agg-service-"));
    home = path.join(root, "home");
    dir = path.join(root, "aggregator");
    await mkdir(home, { recursive: true });
    await mkdir(dir, { recursive: true });
    previousLegacyEnv = process.env.AGGREGATOR_LEGACY_DIR;
    delete process.env.AGGREGATOR_LEGACY_DIR;
    service = new ModelAggregatorService(home, dir);
  });

  afterEach(async () => {
    if (previousLegacyEnv === undefined) delete process.env.AGGREGATOR_LEGACY_DIR;
    else process.env.AGGREGATOR_LEGACY_DIR = previousLegacyEnv;
    await rm(root, { recursive: true, force: true });
  });

  it("saves config + secrets, reports only secretConfigured, and writes a private runtime snapshot", async () => {
    const status = await service.manage({
      type: "save",
      config: makeConfig(),
      secrets: { "t1-key": SECRET },
    });

    expect(status.config?.targets).toHaveLength(1);
    expect(status.targets?.[0]?.secretConfigured).toBe(true);
    const serialized = JSON.stringify(status);
    expect(serialized).not.toContain(SECRET);

    const runtime = JSON.parse(await readFile(path.join(dir, "runtime.json"), "utf8"));
    expect(JSON.stringify(runtime)).toContain(SECRET);
    const secretsOnDisk = JSON.parse(await readFile(path.join(dir, "secrets.json"), "utf8"));
    expect(secretsOnDisk["t1-key"]).toBe(SECRET);
  });

  it("keeps an existing secret when a later save omits it", async () => {
    await service.manage({
      type: "save",
      config: makeConfig(),
      secrets: { "t1-key": SECRET },
    });
    await service.manage({ type: "save", config: makeConfig() });
    const secretsOnDisk = JSON.parse(await readFile(path.join(dir, "secrets.json"), "utf8"));
    expect(secretsOnDisk["t1-key"]).toBe(SECRET);
  });

  it("rejects non-loopback hosts and bad references without persisting", async () => {
    await expect(
      service.manage({ type: "save", config: makeConfig({ host: "0.0.0.0" }) }),
    ).rejects.toThrow(/回环|loopback/i);
    await expect(
      service.manage({
        type: "save",
        config: makeConfig({ routes: [{ ...makeConfig().routes[0]!, targetId: "nope" }] }),
      }),
    ).rejects.toThrow();
    await expect(readFile(path.join(dir, "aggregator.json"), "utf8")).rejects.toThrow();
  });

  it("explains a transparent route via testRoute with all protocol urls", async () => {
    await service.manage({ type: "save", config: makeConfig(), secrets: { "t1-key": SECRET } });
    const status = await service.manage({ type: "testRoute", model: "demo-model-x" });
    expect(status.routeTest?.matched).toBe(true);
    expect(status.routeTest?.targetId).toBe("t1");
    expect(status.routeTest?.finalUrl).toBeUndefined();
    expect(status.routeTest?.finalUrls).toEqual([
      { protocol: "responses", url: "http://127.0.0.1:39174/v1/responses" },
      { protocol: "chat_completions", url: "http://127.0.0.1:39174/v1/chat/completions" },
      { protocol: "messages", url: "http://127.0.0.1:39174/v1/messages" },
    ]);
  });

  it("imports an existing ~/.codex-model-aggregator snapshot", async () => {
    const legacy = path.join(home, ".codex-model-aggregator");
    await mkdir(legacy, { recursive: true });
    await writeFile(
      path.join(legacy, "ark-models.json"),
      JSON.stringify([{ alias: "ark/deepseek", model: "ep-deepseek" }]),
    );
    await writeFile(path.join(legacy, "ark.key"), "  " + SECRET + "\n");

    const status = await service.manage({ type: "importExisting" });
    expect(status.importPreview?.targetCount).toBe(2); // ferry + ark defaults
    expect(
      status.config?.routes.some(
        (r) => r.pattern === "ark/deepseek" && r.modelOverride === "ep-deepseek",
      ),
    ).toBe(true);
    expect(status.targets?.find((t) => t.id === "ark")?.secretConfigured).toBe(true);
    const secretsOnDisk = JSON.parse(await readFile(path.join(dir, "secrets.json"), "utf8"));
    expect(secretsOnDisk.ark).toBe(SECRET);
  });

  it("writes an aggregator provider into an isolated CODEX config and backs it up", async () => {
    await service.manage({ type: "save", config: makeConfig(), secrets: { "t1-key": SECRET } });
    const codexDir = path.join(home, ".codex");
    await mkdir(codexDir, { recursive: true });
    await writeFile(path.join(codexDir, "config.toml"), 'model = "keep-me"\n');
    const status = await service.manage({ type: "writeCodexProfile", makeDefault: true });
    expect(status.codex?.providerPresent).toBe(true);
    expect(status.codex?.isDefault).toBe(true);
    const toml = await readFile(path.join(codexDir, "config.toml"), "utf8");
    expect(toml).toContain("[model_providers.aggregator]");
    expect(toml).toContain("http://127.0.0.1:39173/v1");
    expect(toml).toMatch(/model_provider\s*=\s*"aggregator"/);
    expect(toml).toContain('model = "keep-me"');
    expect(status.codex?.backupPath).toBeTruthy();
    await expect(readFile(status.codex!.backupPath!, "utf8")).resolves.toContain("keep-me");
  });
});
