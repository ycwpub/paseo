import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AlertTroubleshooterConfig } from "@getpaseo/protocol/messages";
import { AlertTroubleshooterQueueStore } from "./alert-troubleshooter-queue-store.js";
import { BambooWorkflowRecordStore } from "./bamboo-workflow-record-store.js";

const homes: string[] = [];
afterEach(() => homes.splice(0).forEach((home) => rmSync(home, { recursive: true, force: true })));
const config = {
  troubleshootingEnabled: true,
  attributionRecordRoot: "https://example.com/wiki/root",
  dateLookbackDays: 2,
  chats: [{ chatId: "oc_1" }],
  troubleshootingSopDoc: "https://example.com/wiki/sop",
} as AlertTroubleshooterConfig;

function harness() {
  const home = mkdtempSync(path.join(tmpdir(), "bamboo-directory-poll-"));
  homes.push(home);
  let now = new Date("2026-12-03T04:00:00Z");
  const queue = new AlertTroubleshooterQueueStore(
    home,
    "bamboo-reconciliation-troubleshooter",
    () => now,
  );
  const collection = {
    upsertMessage: vi.fn(),
    listUnclaimed: vi.fn(),
    getRecord: vi.fn(),
    markRunning: vi.fn(),
    markSucceeded: vi.fn(),
    markFailed: vi.fn(),
  };
  const store = new BambooWorkflowRecordStore(
    home,
    collection,
    () => now,
    (projectId) => queue.list(projectId),
  );
  const input = { config, projectId: "prj_1", pluginId: "bamboo", limit: 20 };
  return {
    home,
    queue,
    store,
    input,
    advance: () => {
      now = new Date(now.getTime() + 30 * 60_000);
    },
  };
}

describe("Bamboo directory polling recovery", () => {
  it.each(["pending", "paused", "failed"] as const)(
    "reuses the original %s task without another claim or parent",
    async (status) => {
      const h = harness();
      const [original] = await h.store.listUnclaimed(h.input);
      const item = h.queue.enqueue("prj_1", { recordId: original!.recordId, trigger: "table" });
      if (status === "paused") h.queue.pause("prj_1", [item.id]);
      else if (status === "failed") h.queue.stopRetry("prj_1", item.id, "repair required");
      else
        h.queue.complete(
          "prj_1",
          item.id,
          "original-parent",
          "pending",
          "existing_processing_records",
        );
      h.advance();
      const [next] = await h.store.listUnclaimed(h.input);
      expect(next).toEqual(original);
      h.queue.enqueue("prj_1", { recordId: next!.recordId, trigger: "table" });
      expect(h.queue.list("prj_1")).toHaveLength(1);
      expect(h.queue.list("prj_1")[0]?.status).toBe(status);
    },
  );

  it("prefers the original claimed batch over a later empty blocked scan", async () => {
    const h = harness();
    const resultDirectory = path.join(h.home, ".tmp/original");
    mkdirSync(resultDirectory, { recursive: true });
    writeFileSync(
      path.join(resultDirectory, "work-items.json"),
      JSON.stringify([{ result_id: "22666969" }]),
    );
    const owner = h.store.createBatchRequest({
      config,
      projectId: "prj_1",
      trigger: "table",
      resultDirectory,
    });
    const task = h.queue.enqueue("prj_1", { recordId: owner.recordId, trigger: "table" });
    h.queue.complete("prj_1", task.id, "original-parent", "pending", "evidence required");
    h.advance();
    const duplicate = h.store.createBatchRequest({
      config,
      projectId: "prj_1",
      trigger: "schedule",
      window: { start: new Date("2026-12-03T03:00:00Z"), end: new Date("2026-12-03T05:00:00Z") },
    });
    h.queue.enqueue("prj_1", { recordId: duplicate.recordId, trigger: "schedule" });
    expect(await h.store.listUnclaimed(h.input)).toEqual([owner]);
  });

  it("allows a new poll after completion and never reuses another directory or project", async () => {
    const h = harness();
    const [original] = await h.store.listUnclaimed(h.input);
    const task = h.queue.enqueue("prj_1", { recordId: original!.recordId, trigger: "table" });
    h.queue.complete("prj_1", task.id, "parent", "succeeded");
    h.advance();
    const [next] = await h.store.listUnclaimed(h.input);
    expect(next?.recordId).not.toBe(original!.recordId);
    h.queue.enqueue("prj_1", { recordId: next!.recordId, trigger: "table" });
    expect(
      (await h.store.listUnclaimed({ ...h.input, projectId: "prj_other" }))[0]?.recordId,
    ).not.toBe(next!.recordId);
    expect(
      (
        await h.store.listUnclaimed({
          ...h.input,
          config: { ...config, attributionRecordRoot: "https://example.com/wiki/other" },
        })
      )[0]?.recordId,
    ).not.toBe(next!.recordId);
  });
});
