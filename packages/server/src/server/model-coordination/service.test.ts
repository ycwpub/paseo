import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import {
  MODEL_AGGREGATOR_ACCESS_KEY,
  MODEL_AGGREGATOR_DEFAULT_PORT,
  MODEL_AGGREGATOR_REMOTE_SECRET_KEY,
} from "@getpaseo/protocol/model-aggregator";
import { getModelAggregatorService } from "../model-aggregator/service.js";
import { aggregatorDirectory } from "../model-aggregator/paths.js";
import {
  MODEL_COORDINATION_DEFAULT_LOCK_WAIT_MS,
  MODEL_COORDINATION_DEFAULT_PORT,
  MODEL_COORDINATION_SECRET_KEY,
} from "@getpaseo/protocol/model-coordination";
import { renderCoordinationLaunchAgent, renderCoordinationSystemdUnit } from "./autostart.js";
import { buildAggregatorRuntimeExtras } from "./integration.js";
import { getModelCoordinationService, ModelCoordinationService } from "./service.js";

describe("ModelCoordinationService", () => {
  it("uses the aggregator access key and follows the aggregator connection settings", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "model-coordination-home-"));
    try {
      const service = new ModelCoordinationService(home);
      const initial = await service.status();
      expect(initial).toMatchObject({
        supported: true,
        installed: false,
        secretConfigured: true,
        embedded: true,
      });
      const localSecret = await service.ensureLocalSecret();
      expect(localSecret).toMatch(/^paseo-aggregator-/u);
      expect(await service.ensureLocalSecret()).toBe(localSecret);
      const aggregatorSecrets = JSON.parse(
        await readFile(path.join(aggregatorDirectory(home), "secrets.json"), "utf8"),
      ) as Record<string, string>;
      expect(aggregatorSecrets[MODEL_AGGREGATOR_ACCESS_KEY]).toBe(localSecret);
      await expect(
        readFile(path.join(service.directory, "secrets.json"), "utf8"),
      ).rejects.toThrow();

      const saved = await service.manage({
        type: "save",
        config: {
          version: 1,
          enabled: true,
          host: "127.0.0.1",
          port: MODEL_COORDINATION_DEFAULT_PORT,
          autostart: true,
          coordinatorUrl: "http://127.0.0.1:8792",
          remoteHosts: [{ id: "host-b", name: "开发机 B", url: "http://10.0.0.2:8792" }],
          fallbackLocal: false,
          tpmWaitMs: 30_000,
          lockWaitMs: 0,
        },
        secret: "manual-secret",
        remoteSecrets: { "host-b": "remote-secret-b" },
      });
      expect(saved.secretConfigured).toBe(true);
      expect(saved.remoteSecretHostIds).toEqual([]);
      expect(await service.ensureLocalSecret()).toBe(localSecret);
      expect(await service.clientSettings()).toMatchObject({
        url: `http://127.0.0.1:${MODEL_AGGREGATOR_DEFAULT_PORT}`,
        secret: localSecret,
        fallbackLocal: false,
        tpmWaitMs: 30_000,
        lockWaitMs: 0,
      });

      await getModelAggregatorService(home).manage({
        type: "save",
        config: {
          version: 1,
          name: "remote-agg",
          mode: "remote",
          remote: { url: "http://10.0.0.2:8791" },
          host: "127.0.0.1",
          port: MODEL_AGGREGATOR_DEFAULT_PORT,
          autostart: false,
          targets: [],
          routes: [],
        },
        secrets: { [MODEL_AGGREGATOR_REMOTE_SECRET_KEY]: "remote-secret-b" },
      });
      expect(await service.clientSettings()).toMatchObject({
        url: "http://10.0.0.2:8791",
        secret: "remote-secret-b",
        fallbackLocal: false,
      });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("renders legacy macOS and Linux cleanup units with the runtime path", () => {
    const options = {
      nodePath: "/usr/local/bin/node",
      runnerPath: "/tmp/coord/coordinator.mjs",
      runtimePath: "/tmp/coord/runtime.json",
      outLog: "/tmp/coord/out.log",
      errLog: "/tmp/coord/err.log",
      label: "local.paseo.model-coordination",
    };
    const plist = renderCoordinationLaunchAgent(options);
    expect(plist).toContain("<string>local.paseo.model-coordination</string>");
    expect(plist).toContain("<key>KeepAlive</key>");
    expect(plist).toContain("<string>/tmp/coord/runtime.json</string>");
    const unit = renderCoordinationSystemdUnit(options);
    expect(unit).toContain('ExecStart="/usr/local/bin/node" "/tmp/coord/coordinator.mjs"');
    expect(unit).toContain("Environment=MODEL_COORDINATOR_RUNTIME=/tmp/coord/runtime.json");
    expect(unit).toContain("Restart=always");
  });

  it("injects Ark model TPM rules and embedded coordination settings into aggregator runtime extras", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "model-coordination-home-"));
    try {
      const service = getModelCoordinationService(home);
      const localSecret = await service.ensureLocalSecret();
      await service.manage({
        type: "save",
        config: {
          version: 1,
          enabled: true,
          host: "127.0.0.1",
          port: MODEL_COORDINATION_DEFAULT_PORT,
          autostart: true,
          remoteHosts: [],
          fallbackLocal: true,
          tpmWaitMs: 12_345,
          lockWaitMs: MODEL_COORDINATION_DEFAULT_LOCK_WAIT_MS,
        },
      });
      const connections: Record<string, ArkConnection> = {
        "ark-main": {
          id: "ark-main",
          endpoint: "ep-flash",
          api_key: "ARK_KEY",
          base_url: "https://ark.example/api",
          wire_api: "responses",
          agents: ["codex"],
          addTerminal: false,
          defaultModelId: "flash",
          models: {
            flash: { endpoint: "ep-flash", tokensPerMinute: 60_000, maxConcurrency: 2 },
          },
        },
      };
      const extras = await buildAggregatorRuntimeExtras(home, connections);
      expect(extras.modelLimits).toEqual([
        {
          key: "model:ark-main:ep-flash",
          models: ["ep-flash", "flash", "ark-main/ep-flash", "ark-main/flash"],
          tokensPerMinute: 60_000,
        },
      ]);
      expect(extras.coordination).toEqual({
        enabled: true,
        secret: localSecret,
        fallbackLocal: true,
        tpmWaitMs: 12_345,
        lockWaitMs: MODEL_COORDINATION_DEFAULT_LOCK_WAIT_MS,
      });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("reveals the local secret only on an explicit copy request", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "model-coordination-home-"));
    try {
      const service = new ModelCoordinationService(home);
      const localSecret = await service.ensureLocalSecret();
      const regularStatus = await service.manage({ type: "status" });
      expect(regularStatus.localSecret).toBeUndefined();
      const revealed = await service.manage({ type: "localSecret" });
      expect(revealed.localSecret).toBe(localSecret);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("ignores legacy coordination remote secrets and follows remote aggregator mode", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "model-coordination-home-"));
    try {
      const service = new ModelCoordinationService(home);
      const baseConfig = {
        version: 1 as const,
        enabled: true,
        host: "127.0.0.1",
        port: MODEL_COORDINATION_DEFAULT_PORT,
        autostart: true,
        coordinatorUrl: "http://10.0.0.2:8792",
        remoteHosts: [{ id: "remote-10-0-0-2-8792", url: "http://10.0.0.2:8792" }],
        fallbackLocal: true,
        tpmWaitMs: 30_000,
        lockWaitMs: 0,
      };
      const saved = await service.manage({
        type: "save",
        config: baseConfig,
        remoteSecrets: { "remote-10-0-0-2-8792": "remote-secret-b" },
      });
      expect(saved.remoteSecretHostIds).toEqual([]);
      await expect(
        readFile(path.join(service.directory, "secrets.json"), "utf8"),
      ).rejects.toThrow();
      expect(await service.clientSettings()).toMatchObject({
        url: `http://127.0.0.1:${MODEL_AGGREGATOR_DEFAULT_PORT}`,
        secret: await service.ensureLocalSecret(),
      });
      await getModelAggregatorService(home).manage({
        type: "save",
        config: {
          version: 1,
          name: "remote-agg",
          mode: "remote",
          remote: { url: "http://10.0.0.2:8791" },
          host: "127.0.0.1",
          port: MODEL_AGGREGATOR_DEFAULT_PORT,
          autostart: false,
          targets: [],
          routes: [],
        },
        secrets: { [MODEL_AGGREGATOR_REMOTE_SECRET_KEY]: "remote-secret-b" },
      });
      expect(await service.clientSettings()).toMatchObject({
        url: "http://10.0.0.2:8791",
        secret: "remote-secret-b",
      });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("keeps the shared secret key stable", () => {
    expect(MODEL_COORDINATION_SECRET_KEY).toBe("model-coordination");
  });
});
