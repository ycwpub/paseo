import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import {
  MODEL_COORDINATION_DEFAULT_LOCK_WAIT_MS,
  MODEL_COORDINATION_DEFAULT_PORT,
  MODEL_COORDINATION_DEFAULT_TPM_WAIT_MS,
  MODEL_COORDINATION_SECRET_KEY,
} from "@getpaseo/protocol/model-coordination";
import { renderCoordinationLaunchAgent, renderCoordinationSystemdUnit } from "./autostart.js";
import { buildAggregatorRuntimeExtras } from "./integration.js";
import { getModelCoordinationService, ModelCoordinationService } from "./service.js";

describe("ModelCoordinationService", () => {
  it("saves config and write-only secrets into private runtime files", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "model-coordination-"));
    try {
      const service = new ModelCoordinationService(path.dirname(directory), directory);
      const initial = await service.status();
      expect(initial).toMatchObject({
        supported: true,
        installed: false,
        running: false,
        secretConfigured: false,
      });
      expect(initial.config).toBeUndefined();

      const saved = await service.manage({
        type: "save",
        config: {
          version: 1,
          enabled: true,
          host: "127.0.0.1",
          port: MODEL_COORDINATION_DEFAULT_PORT,
          autostart: true,
          coordinatorUrl: "http://10.0.0.2:8792",
          fallbackLocal: false,
          tpmWaitMs: 30_000,
          lockWaitMs: 0,
        },
        secret: "shared-secret",
      });
      expect(saved.secretConfigured).toBe(true);
      expect(saved.config).toMatchObject({
        coordinatorUrl: "http://10.0.0.2:8792",
        fallbackLocal: false,
        tpmWaitMs: 30_000,
        lockWaitMs: 0,
      });
      expect(await service.clientSettings()).toMatchObject({
        url: "http://10.0.0.2:8792",
        secret: "shared-secret",
        fallbackLocal: false,
        tpmWaitMs: 30_000,
        lockWaitMs: 0,
      });
      const runtime = JSON.parse(
        await readFile(path.join(directory, "runtime.json"), "utf8"),
      ) as Record<string, unknown>;
      expect(runtime).toEqual({
        host: "127.0.0.1",
        port: MODEL_COORDINATION_DEFAULT_PORT,
        secret: "shared-secret",
      });

      const updated = await service.manage({
        type: "save",
        config: {
          version: 1,
          enabled: true,
          host: "127.0.0.1",
          port: MODEL_COORDINATION_DEFAULT_PORT,
          autostart: true,
          fallbackLocal: true,
          tpmWaitMs: MODEL_COORDINATION_DEFAULT_TPM_WAIT_MS,
          lockWaitMs: MODEL_COORDINATION_DEFAULT_LOCK_WAIT_MS,
        },
      });
      expect(updated.secretConfigured).toBe(true);
      expect(await service.clientSettings()).toMatchObject({
        url: `http://127.0.0.1:${MODEL_COORDINATION_DEFAULT_PORT}`,
        secret: "shared-secret",
        fallbackLocal: true,
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("renders macOS and Linux autostart units with the runtime path", () => {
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

  it("injects Ark model TPM rules and coordination settings into aggregator runtime extras", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "model-coordination-home-"));
    try {
      const service = getModelCoordinationService(home);
      await service.manage({
        type: "save",
        config: {
          version: 1,
          enabled: true,
          host: "127.0.0.1",
          port: MODEL_COORDINATION_DEFAULT_PORT,
          autostart: true,
          fallbackLocal: true,
          tpmWaitMs: 12_345,
          lockWaitMs: MODEL_COORDINATION_DEFAULT_LOCK_WAIT_MS,
        },
        secret: "shared-secret",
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
        url: `http://127.0.0.1:${MODEL_COORDINATION_DEFAULT_PORT}`,
        secret: "shared-secret",
        fallbackLocal: true,
        tpmWaitMs: 12_345,
      });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("keeps the shared secret key stable", () => {
    expect(MODEL_COORDINATION_SECRET_KEY).toBe("model-coordination");
  });
});
