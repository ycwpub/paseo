import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { aggregatorDirectory } from "./model-aggregator/paths.js";
import { coordinationDirectory } from "./model-coordination/paths.js";
import { DaemonClient } from "./test-utils/daemon-client.js";
import { createTestPaseoDaemon } from "./test-utils/paseo-daemon.js";

describe("model gateway home wiring", () => {
  it("migrates legacy Paseo-home data and writes Codex profiles into the OS user home", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "paseo-model-home-e2e-"));
    const paseoHome = path.join(root, ".paseo");
    const userHome = path.join(root, "user-home");
    const legacyAggregator = aggregatorDirectory(paseoHome);
    await mkdir(legacyAggregator, { recursive: true });
    await writeFile(
      path.join(legacyAggregator, "aggregator.json"),
      JSON.stringify({
        version: 1,
        name: "Legacy",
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
        routes: [],
      }),
    );

    let daemon: Awaited<ReturnType<typeof createTestPaseoDaemon>> | undefined;
    let client: DaemonClient | undefined;
    try {
      daemon = await createTestPaseoDaemon({
        paseoHomeRoot: root,
        userHome,
        relayEnabled: false,
      });
      expect(
        await readFile(path.join(aggregatorDirectory(userHome), "aggregator.json"), "utf8"),
      ).toContain("Legacy");

      client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
      await client.connect();

      const profilePayload = await client.requestModelAggregator({
        type: "writeCodexProfile",
        makeDefault: true,
      });
      expect(profilePayload.error).toBeNull();
      expect(profilePayload.result?.codex?.providerPresent).toBe(true);
      const codexConfig = await readFile(path.join(userHome, ".codex", "config.toml"), "utf8");
      expect(codexConfig).toContain("[model_providers.aggregator]");
      expect(codexConfig).toContain('model_provider = "aggregator"');
      await expect(
        readFile(path.join(paseoHome, ".codex", "config.toml"), "utf8"),
      ).rejects.toMatchObject({ code: "ENOENT" });

      const coordinationPayload = await client.requestModelCoordination({ type: "status" });
      expect(coordinationPayload.error).toBeNull();
      expect(path.resolve(coordinationPayload.result!.directory)).toBe(
        path.resolve(coordinationDirectory(userHome)),
      );
    } finally {
      await client?.close().catch(() => undefined);
      await daemon?.close().catch(() => undefined);
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);
});
