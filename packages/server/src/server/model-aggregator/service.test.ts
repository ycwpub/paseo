import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { classifyAggregatorRunnerHealth, ModelAggregatorService } from "./service.js";
import { AggregatorAutostart } from "./autostart.js";
import { AGGREGATOR_RUNNER_SOURCE } from "./runner-source.js";
import { coordinationDirectory } from "../model-coordination/paths.js";
import { saveCoordinationSecrets } from "../model-coordination/store.js";
import {
  MODEL_AGGREGATOR_ACCESS_KEY,
  MODEL_AGGREGATOR_REMOTE_SECRET_KEY,
  type AggregatorConfig,
} from "@getpaseo/protocol/model-aggregator";
import { MODEL_COORDINATION_SECRET_KEY } from "@getpaseo/protocol/model-coordination";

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
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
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

  it("embeds envKey credentials resolved via the login shell into the runtime snapshot", async () => {
    const config = makeConfig({
      targets: [
        {
          id: "t1",
          name: "Env auth",
          baseUrl: "http://127.0.0.1:39174/v1",
          auth: { type: "bearer", envKey: "TEST_AGG_ENV_KEY" },
        },
      ],
    });
    const resolver = vi.fn(async () => ({ value: "login-shell-secret" }));
    const envService = new ModelAggregatorService(home, dir, { resolveCredential: resolver });
    const status = await envService.manage({ type: "save", config });

    expect(JSON.stringify(status)).not.toContain("login-shell-secret");
    expect(resolver).toHaveBeenCalledWith("TEST_AGG_ENV_KEY");
    const runtime = JSON.parse(await readFile(path.join(dir, "runtime.json"), "utf8"));
    expect(runtime.targets[0].auth).toEqual({
      type: "bearer",
      secret: "login-shell-secret",
      envKey: "TEST_AGG_ENV_KEY",
    });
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

  it("allows non-loopback hosts and rejects bad references without persisting", async () => {
    await expect(
      service.manage({
        type: "save",
        config: makeConfig({ routes: [{ ...makeConfig().routes[0]!, targetId: "nope" }] }),
      }),
    ).rejects.toThrow();
    await expect(readFile(path.join(dir, "aggregator.json"), "utf8")).rejects.toThrow();
    const saved = await service.manage({
      type: "save",
      config: makeConfig({ host: "0.0.0.0" }),
    });
    expect(saved.config?.host).toBe("0.0.0.0");
  });

  it("requires a remote key when connecting to a remote aggregator and reveals keys only on request", async () => {
    const remoteConfig = makeConfig({
      mode: "remote",
      remote: { url: "http://10.0.0.2:8791/" },
    });
    await expect(service.manage({ type: "save", config: remoteConfig })).rejects.toThrow(
      /需要密钥/u,
    );
    const saved = await service.manage({
      type: "save",
      config: remoteConfig,
      secrets: { [MODEL_AGGREGATOR_REMOTE_SECRET_KEY]: "remote-key-123" },
    });
    expect(saved.mode).toBe("remote");
    expect(saved.config?.remote?.url).toBe("http://10.0.0.2:8791");
    expect(saved.remoteSecretConfigured).toBe(true);
    const regular = await service.manage({ type: "status" });
    expect(regular.localKey).toBeUndefined();
    expect(regular.remoteKey).toBeUndefined();
    const localKey = await service.manage({ type: "localKey" });
    expect(localKey.localKey).toMatch(/^paseo-aggregator-/u);
    const remoteKey = await service.manage({ type: "remoteKey" });
    expect(remoteKey.remoteKey).toBe("remote-key-123");
  });

  it("migrates the legacy coordination secret into the aggregator access key", async () => {
    const coordDir = coordinationDirectory(home);
    saveCoordinationSecrets(coordDir, {
      [MODEL_COORDINATION_SECRET_KEY]: "legacy-coord-secret",
      "remote:host-b": "keep-me",
    });
    const revealed = await service.manage({ type: "localKey" });
    expect(revealed.localKey).toBe("legacy-coord-secret");
    const aggregatorSecrets = JSON.parse(
      await readFile(path.join(dir, "secrets.json"), "utf8"),
    ) as Record<string, string>;
    expect(aggregatorSecrets[MODEL_AGGREGATOR_ACCESS_KEY]).toBe("legacy-coord-secret");
    const coordSecrets = JSON.parse(
      await readFile(path.join(coordDir, "secrets.json"), "utf8"),
    ) as Record<string, string>;
    expect(coordSecrets[MODEL_COORDINATION_SECRET_KEY]).toBeUndefined();
    expect(coordSecrets["remote:host-b"]).toBe("keep-me");
  });

  it("defaults a route without wireApi to the Responses URL via testRoute", async () => {
    await service.manage({ type: "save", config: makeConfig(), secrets: { "t1-key": SECRET } });
    const status = await service.manage({ type: "testRoute", model: "demo-model-x" });
    expect(status.routeTest?.matched).toBe(true);
    expect(status.routeTest?.targetId).toBe("t1");
    expect(status.routeTest?.finalUrl).toBe("http://127.0.0.1:39174/v1/responses");
    expect(status.routeTest?.finalUrls).toBeUndefined();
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

  it("resolves an Ark model name from the endpoint using the saved target credential", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      if (init?.method === "POST")
        return Response.json({
          model: "deepseek-v4-1-flash-260910",
          output_text: "PASEO_MODEL_CONNECTION_OK",
        });
      return Response.json({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);
    const config = makeConfig({
      defaultTargetId: "ark",
      targets: [
        {
          id: "ark",
          name: "方舟",
          sourceType: "ark",
          baseUrl: "https://ark.example/api",
          wireApi: "responses",
          wireApis: ["responses", "chat_completions"],
          auth: { type: "bearer", secretRef: "ark-key" },
          models: [{ endpoint: "ep-deepseek" }],
        },
      ],
      routes: [],
    });
    await service.manage({ type: "save", config, secrets: { "ark-key": SECRET } });

    const status = await service.manage({
      type: "resolveArkModelName",
      targetId: "ark",
      endpoint: "ep-deepseek",
    });
    expect(status.arkModelLookup).toEqual({
      endpoint: "ep-deepseek",
      modelName: "deepseek-v4-1-flash-260910",
    });
    expect(JSON.stringify(status)).not.toContain(SECRET);
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(post?.[0]).toBe("https://ark.example/api/v3/responses");
    expect(post?.[1]?.headers).toMatchObject({ authorization: `Bearer ${SECRET}` });
    expect(JSON.parse(post?.[1]?.body as string)).toMatchObject({
      model: "ep-deepseek",
      max_output_tokens: 64,
    });
  });

  it("resolves an Ark model name from draft fields without persisting the typed secret", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      if (init?.method === "POST")
        return Response.json({
          model: "deepseek-v4-1-flash-260910",
          output_text: "PASEO_MODEL_CONNECTION_OK",
        });
      return Response.json({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);
    await service.manage({ type: "save", config: makeConfig({ routes: [] }) });
    const draftSecret = "sk-draft-secret";

    const status = await service.manage({
      type: "resolveArkModelName",
      targetId: "draft-ark",
      endpoint: "ep-two",
      baseUrl: "https://ark.example/api/v3",
      wireApis: ["chat_completions", "messages"],
      auth: { type: "bearer", secretRef: "target-draft-ark-key" },
      secret: draftSecret,
    });
    expect(status.arkModelLookup).toEqual({
      endpoint: "ep-two",
      modelName: "deepseek-v4-1-flash-260910",
    });
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(post?.[0]).toBe("https://ark.example/api/v3/chat/completions");
    expect(post?.[1]?.headers).toMatchObject({ authorization: `Bearer ${draftSecret}` });
    expect(JSON.parse(post?.[1]?.body as string)).toMatchObject({
      model: "ep-two",
      messages: [{ role: "user", content: expect.any(String) }],
    });
    const secretsOnDisk = await readFile(path.join(dir, "secrets.json"), "utf8");
    expect(secretsOnDisk).not.toContain(draftSecret);
  });

  it("rejects Ark model name lookup when no credential can be resolved", async () => {
    await expect(
      service.manage({
        type: "resolveArkModelName",
        endpoint: "ep-missing",
        baseUrl: "https://ark.example/api",
        auth: { type: "bearer", secretRef: "missing-key" },
      }),
    ).rejects.toThrow("未找到认证密钥");
  });

  it("classifies runner health from reported hash and runtime path", () => {
    const expected = { runnerHash: "new", runtimePath: "/tmp/current/runtime.json" };
    expect(classifyAggregatorRunnerHealth(expected, { ok: false })).toBe("unreachable");
    expect(classifyAggregatorRunnerHealth(expected, { ok: true })).toBe("stale-runner");
    expect(
      classifyAggregatorRunnerHealth(expected, {
        ok: true,
        runnerHash: "old",
        runtimePath: "/tmp/current/runtime.json",
      }),
    ).toBe("stale-runner");
    expect(
      classifyAggregatorRunnerHealth(expected, {
        ok: true,
        runnerHash: "new",
        runtimePath: "/tmp/legacy/runtime.json",
      }),
    ).toBe("stale-runtime");
    expect(
      classifyAggregatorRunnerHealth(expected, {
        ok: true,
        runnerHash: "new",
        runtimePath: "/tmp/current/runtime.json",
      }),
    ).toBe("current");
  });

  it("warns in status checks when a healthy port is served by a stale runner or runtime", async () => {
    await service.manage({
      type: "save",
      config: makeConfig(),
      secrets: { "t1-key": SECRET },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ ok: true, service: "paseo-model-aggregator", port: 39173 }),
      ),
    );
    const stale = await service.manage({ type: "status" });
    expect(stale.health).toBe(true);
    expect(stale.checks).toContainEqual(expect.objectContaining({ id: "runner", status: "warn" }));

    const runnerHash = createHash("sha256").update(AGGREGATOR_RUNNER_SOURCE).digest("hex");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          ok: true,
          service: "paseo-model-aggregator",
          port: 39173,
          runnerHash,
          runtimePath: path.join(dir, "runtime.json"),
        }),
      ),
    );
    const current = await service.manage({ type: "status" });
    expect(current.checks).toContainEqual(
      expect.objectContaining({ id: "runner", status: "pass" }),
    );
  });

  it("notifies catalog consumers after saving config", async () => {
    const handler = vi.fn();
    service.setModelCatalogChangedHandler(handler);
    await service.manage({ type: "save", config: makeConfig(), secrets: { "t1-key": SECRET } });
    expect(handler).toHaveBeenCalledTimes(1);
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

  it("checks and upgrades the local aggregator version on daemon restart", async () => {
    const unconfigured = new ModelAggregatorService(home, path.join(root, "unconfigured"));
    expect(await unconfigured.checkVersionAndUpgradeOnRestart()).toEqual({
      checked: false,
      upgraded: false,
    });

    await service.manage({ type: "save", config: makeConfig(), secrets: { "t1-key": SECRET } });
    const heal = vi
      .spyOn(service, "healStaleRunner")
      .mockResolvedValue({ restarted: true, state: "stale-runner" });
    expect(await service.checkVersionAndUpgradeOnRestart()).toEqual({
      checked: true,
      upgraded: true,
      state: "stale-runner",
    });
    expect(heal).toHaveBeenCalledOnce();

    await service.manage({
      type: "save",
      config: makeConfig({ mode: "remote", remote: { url: "http://127.0.0.1:1" } }),
      secrets: { [MODEL_AGGREGATOR_REMOTE_SECRET_KEY]: SECRET },
    });
    heal.mockClear();
    expect(await service.checkVersionAndUpgradeOnRestart()).toEqual({
      checked: true,
      upgraded: true,
      state: "stale-runner",
    });
    expect(heal).toHaveBeenCalledOnce();
  });

  it("restarts an already running aggregator on install so listen host changes apply", async () => {
    const order: string[] = [];
    vi.spyOn(AggregatorAutostart.prototype, "writeUnit").mockResolvedValue();
    vi.spyOn(AggregatorAutostart.prototype, "isRunning").mockResolvedValue(true);
    vi.spyOn(AggregatorAutostart.prototype, "stop").mockImplementation(async () => {
      order.push("stop");
    });
    vi.spyOn(AggregatorAutostart.prototype, "start").mockImplementation(async () => {
      order.push("start");
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ ok: true, service: "paseo-model-aggregator" })),
    );

    const status = await service.manage({
      type: "install",
      config: makeConfig({ host: "10.37.55.187" }),
      secrets: { "t1-key": SECRET },
      nodePath: process.execPath,
    });

    expect(order).toEqual(["stop", "start"]);
    expect(status.health).toBe(true);
    expect(status.config?.host).toBe("10.37.55.187");
  });

  it("restarts a running aggregator when save changes listen host or port, but not for other edits", async () => {
    await service.manage({ type: "save", config: makeConfig(), secrets: { "t1-key": SECRET } });
    const order: string[] = [];
    vi.spyOn(AggregatorAutostart.prototype, "isRunning").mockResolvedValue(true);
    vi.spyOn(AggregatorAutostart.prototype, "stop").mockImplementation(async () => {
      order.push("stop");
    });
    vi.spyOn(AggregatorAutostart.prototype, "start").mockImplementation(async () => {
      order.push("start");
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ ok: true, service: "paseo-model-aggregator" })),
    );

    await service.manage({
      type: "save",
      config: makeConfig({ host: "10.37.55.187" }),
      secrets: { "t1-key": SECRET },
    });
    expect(order).toEqual(["stop", "start"]);

    order.length = 0;
    await service.manage({
      type: "save",
      config: makeConfig({ host: "10.37.55.187", name: "renamed" }),
      secrets: { "t1-key": SECRET },
    });
    expect(order).toEqual([]);
  });
});
