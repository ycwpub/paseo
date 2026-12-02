import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, test } from "vitest";
import { CodexAppServerAgentClient } from "../agent/providers/codex-app-server-agent.js";
import type { MemoryReadAuditRecord } from "../memory/memory-read-audit.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestPaseoDaemon } from "../test-utils/paseo-daemon.js";

test.skipIf(process.env.RUN_LIVE_MEMORY_E2E !== "1")(
  "real Codex checks scoped memory and persists reads independently of learning",
  async () => {
    const logger = pino({ level: "silent" });
    const root = mkdtempSync(path.join(tmpdir(), "paseo-memory-live-"));
    const daemon = await createTestPaseoDaemon({
      paseoHomeRoot: root,
      cleanup: false,
      logger,
      mcpEnabled: false,
      pluginsEnabled: false,
      autoArchiveAfterMerge: false,
      agentClients: { codex: new CodexAppServerAgentClient(logger) },
    });
    const client = new DaemonClient({
      url: `ws://127.0.0.1:${daemon.port}/ws`,
      appVersion: "0.7.0-beta.1",
    });
    const marker = `QUASAR_${randomUUID()}`;
    try {
      await client.connect();
      await client.fetchAgents({ subscribe: { subscriptionId: "memory-live" } });
      const initial = await client.getMemoryState();
      expect(initial.error).toBeNull();
      const update = await client.updateMemoryState({
        settings: {
          ...initial.memory!.settings,
          enabled: true,
          autoExtract: false,
          autoConsolidate: false,
        },
        createDetails: [
          {
            title: "Quasar RPC validation workflow",
            category: "procedure",
            content: `Project Quasar's validation marker is ${marker}. Validate historical RPC clues against current code and live data.`,
            keywords: ["quasar", "rpc", "validation"],
            scope: { type: "global" },
          },
        ],
      });
      expect(update.error).toBeNull();
      const detail = update.memory!.details[0]!;
      const agent = await client.createAgent({
        provider: "codex",
        cwd: root,
        modeId: "full-access",
        thinkingOptionId: "low",
        labels: { "paseo.memory-mode": "read-only" },
        title: "Memory read acceptance",
      });
      await client.sendMessage(
        agent.id,
        "Investigate project Quasar's RPC validation workflow. Read the visible memory total index, relevant overview, and selected detail in that order. For each memory document, issue a separate shell command containing only cat followed by its quoted file path, with no other commands, pipelines, or wrappers; this acceptance test audits single-file reads. Report its validation marker and evidence requirement. Do not change files or call external business services.",
      );
      const finish = await client.waitForFinish(agent.id, 75_000);
      expect(finish.status).toBe("idle");
      expect(finish.final?.lastError).toBeUndefined();
      const timeline = await client.fetchAgentTimeline(agent.id, {
        direction: "tail",
        limit: 0,
        projection: "canonical",
      });
      const answer = timeline.entries
        .flatMap((entry) => (entry.item.type === "assistant_message" ? [entry.item.text] : []))
        .join("\n");
      // Providers may wrap the marker across streamed lines; require every non-whitespace byte.
      expect(answer.replace(/\s+/gu, "")).toContain(marker);
      const auditsPath = path.join(daemon.paseoHome, "memory", "read-audits", "recent.json");
      const audits: MemoryReadAuditRecord[] = JSON.parse(readFileSync(auditsPath, "utf8"));
      const audit = audits.find((value) => value.agentId === agent.id)!;
      expect(audit).toMatchObject({
        status: "details_read",
        totalDocumentRead: true,
        memoryIds: [detail.id],
      });
      expect(audit.overviewPaths.length).toBeGreaterThan(0);
      expect(statSync(auditsPath).mode & 0o777).toBe(0o600);
      const catalog = JSON.parse(
        readFileSync(path.join(daemon.paseoHome, "memory", "catalog.json"), "utf8"),
      );
      expect(catalog.details.find((value: { id: string }) => value.id === detail.id).useCount).toBe(
        1,
      );
      expect(catalog.recentUsages).toEqual([
        expect.objectContaining({
          agentId: agent.id,
          assistantMessageId: audit.assistantMessageId,
          memoryIds: [detail.id],
        }),
      ]);
      expect(readFileSync(auditsPath, "utf8")).not.toContain(marker);
      const disabled = await client.createAgent({
        provider: "codex",
        cwd: root,
        modeId: "full-access",
        thinkingOptionId: "low",
        labels: { "paseo.memory-mode": "off" },
        title: "Disabled memory acceptance",
      });
      await client.sendMessage(
        disabled.id,
        "Investigate project Quasar's RPC validation workflow. If you cannot find its validation marker, say unavailable. Do not change files.",
      );
      const offFinish = await client.waitForFinish(disabled.id, 75_000);
      expect(offFinish.status).toBe("idle");
      const allAudits: MemoryReadAuditRecord[] = JSON.parse(readFileSync(auditsPath, "utf8"));
      expect(allAudits.find((value) => value.agentId === disabled.id)).toMatchObject({
        status: "disabled",
        memoryIds: [],
      });
      console.log(
        JSON.stringify(
          {
            result: "PASS",
            provider: "codex",
            paseoHome: daemon.paseoHome,
            port: daemon.port,
            auditPath: auditsPath,
            readAudit: audit,
            disabledAudit: allAudits.find((value) => value.agentId === disabled.id),
            physicalUseCount: 1,
            autoExtract: false,
          },
          null,
          2,
        ),
      );
    } finally {
      console.log(`Memory smoke evidence directory: ${daemon.paseoHome}`);
      await client.close().catch(() => undefined);
      await daemon.close();
    }
  },
  180_000,
);
