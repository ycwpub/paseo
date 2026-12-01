import { mkdtemp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { BUILTIN_PROVIDER_IDS } from "@getpaseo/protocol/provider-manifest";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestPaseoDaemon } from "../test-utils/paseo-daemon.js";
import { parseStoredAgentRecord } from "../agent/agent-storage.js";

function assistantText(entries: ReadonlyArray<{ item: { type: string; text?: string } }>): string {
  return entries
    .filter((entry) => entry.item.type === "assistant_message")
    .map((entry) => entry.item.text ?? "")
    .join("");
}

describe.skipIf(process.env.RUN_DOUBAO_REAL_E2E !== "1")("daemon real Doubao provider", () => {
  it("uses the registered provider and restores native context after daemon restart", async () => {
    const root = await mkdtemp(join(tmpdir(), "paseo-doubao-daemon-real-"));
    const cwd = join(root, "workspace");
    const staticDir = join(root, "static");
    await mkdir(cwd);
    await mkdir(staticDir);
    const fixture = "DOUBAO_DAEMON_READ_20261201";
    const marker = "DOUBAO_DAEMON_CONTEXT_20261201";
    await writeFile(join(cwd, "fixture.txt"), fixture);
    const logger = pino({ level: "warn" }, pino.destination(join(root, "daemon.log")));
    const options = {
      paseoHomeRoot: root,
      staticDir,
      cleanup: false,
      logger,
      daemonVersion: "0.7.0-beta.1",
      agentClients: {},
      pluginsEnabled: false,
      // Default mcpEnabled=true exercises capability-aware automatic tool injection.
      providerOverrides: Object.fromEntries(
        BUILTIN_PROVIDER_IDS.map((id) => [id, { enabled: id === "doubao" }]),
      ),
    };
    let daemon = await createTestPaseoDaemon(options);
    let client = new DaemonClient({
      url: `ws://127.0.0.1:${daemon.port}/ws`,
      appVersion: "0.7.0-beta.1",
    });
    const evidence: Record<string, unknown> = { root, cwd, firstPort: daemon.port };
    try {
      await client.connect();
      await client.fetchAgents({ subscribe: { subscriptionId: "doubao-real" } });
      const catalog = await client.listProviderModels("doubao", { cwd });
      expect(catalog.models.length).toBeGreaterThan(0);
      evidence.catalog = catalog;
      const agent = await client.createAgent({
        provider: "doubao",
        cwd,
        title: "Doubao provider acceptance",
        model: "4",
        thinkingOptionId: "low",
        initialPrompt: `记住校验词 ${marker}，不要使用工具，只回复该词。`,
      });
      const first = await client.waitForFinish(agent.id, 90_000);
      evidence.first = first;
      expect(first.status, first.error ?? "").toBe("idle");
      expect(first.lastMessage).toContain(marker);
      const liveTimeline = await client.fetchAgentTimeline(agent.id, {
        direction: "tail",
        limit: 0,
        projection: "canonical",
      });
      evidence.liveTimeline = liveTimeline;
      expect(assistantText(liveTimeline.entries)).toContain(marker);
      await daemon.daemon.agentManager.flush();
      const files = await readdir(daemon.config.agentStoragePath!, { recursive: true });
      const relativeFile = files.find((file) => file.endsWith(`${agent.id}.json`));
      expect(relativeFile).toBeDefined();
      const storageFile = join(daemon.config.agentStoragePath!, relativeFile!);
      const stored = parseStoredAgentRecord(JSON.parse(await readFile(storageFile, "utf8")));
      expect(stored.persistence).toMatchObject({
        provider: "doubao",
        nativeHandle: expect.stringMatching(/^\d+$/),
      });
      evidence.storageFile = storageFile;
      evidence.stored = stored;
      await client.close();
      await daemon.close();

      daemon = await createTestPaseoDaemon(options);
      client = new DaemonClient({
        url: `ws://127.0.0.1:${daemon.port}/ws`,
        appVersion: "0.7.0-beta.1",
      });
      await client.connect();
      await client.fetchAgents({ subscribe: { subscriptionId: "doubao-restart" } });
      const restored = await client.fetchAgent({ agentId: agent.id });
      expect(restored.agent.id).toBe(agent.id);
      evidence.restored = restored;
      evidence.secondPort = daemon.port;
      const physicalFile = join(cwd, "physical.txt");
      await client.sendMessage(
        agent.id,
        `先说出上一轮校验词，必须使用 Read 读取 fixture.txt，再使用 Bash 运行 printf 'DOUBAO_DAEMON_PHYSICAL_OK' > '${physicalFile}'，最后回复校验词和文件内容。所有本地操作已授权，不要联网。`,
      );
      const resumed = await client.waitForFinish(agent.id, 90_000);
      evidence.resumed = resumed;
      expect(resumed.status, resumed.error ?? "").toBe("idle");
      expect(resumed.lastMessage).toContain(marker);
      expect(resumed.lastMessage).toContain(fixture);
      expect(await readFile(physicalFile, "utf8")).toBe("DOUBAO_DAEMON_PHYSICAL_OK");
      evidence.physicalFile = physicalFile;
      const toolTimeline = await client.fetchAgentTimeline(agent.id, {
        direction: "tail",
        limit: 0,
        projection: "canonical",
      });
      expect(
        toolTimeline.entries.some(
          (entry) => entry.item.type === "tool_call" && entry.item.status === "completed",
        ),
      ).toBe(true);
      evidence.toolTimeline = toolTimeline;
      await expect(
        client.importAgent({
          provider: "doubao",
          sessionId: stored.persistence!.nativeHandle as string,
          cwd,
        }),
      ).rejects.toThrow(/already imported/);
      await client.close();
      await daemon.close();
      daemon = await createTestPaseoDaemon({
        ...options,
        paseoHomeRoot: join(root, "import-home"),
      });
      client = new DaemonClient({
        url: `ws://127.0.0.1:${daemon.port}/ws`,
        appVersion: "0.7.0-beta.1",
      });
      await client.connect();
      await client.fetchAgents({ subscribe: { subscriptionId: "doubao-import" } });
      const imported = await client.importAgent({
        provider: "doubao",
        sessionId: stored.persistence!.nativeHandle as string,
        cwd,
      });
      const importedHistory = await client.fetchAgentTimeline(imported.id, {
        direction: "tail",
        limit: 0,
        projection: "canonical",
      });
      evidence.imported = imported;
      evidence.importedHistory = importedHistory;
      expect(assistantText(importedHistory.entries)).toContain(marker);
    } finally {
      await writeFile(join(root, "evidence.json"), JSON.stringify(evidence, null, 2));
      console.log(`Doubao daemon real evidence: ${root}/evidence.json`);
      await client.close().catch(() => undefined);
      await daemon.close();
      logger.flush();
    }
  }, 240_000);
});
