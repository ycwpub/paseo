import { describe, expect, it, vi } from "vitest";
import type { AlertTroubleshooterTask } from "@getpaseo/protocol/messages";
import { retryAlertTroubleshooterTask } from "./alert-troubleshooter-task-actions";

describe("Bamboo original task continuation", () => {
  it.each(["pending", "paused", "failed"] as const)(
    "retains the original %s task and Agent after enqueue",
    async (status) => {
      const task: AlertTroubleshooterTask = {
        id: "original-task",
        recordId: "bamboo-directory:original",
        uniqueId: "bamboo-directory:original",
        resultId: null,
        tableDate: "20261203",
        messageId: null,
        trigger: "table",
        status,
        matchedCount: 1,
        attempts: 1,
        queuedAt: "2026-12-03T04:00:00Z",
        updatedAt: "2026-12-03T04:10:00Z",
        agentId: "original-parent",
        error: "repair required",
      };
      const resumed = { ...task, status: "queued" as const, error: null };
      const client = {
        enqueueAlertTroubleshooterRecord: vi.fn(async () => ({ queued: true, error: null })),
        deleteAlertTroubleshooterTasks: vi.fn(async () => ({ tasks: [], error: null })),
        listAlertTroubleshooterTasks: vi.fn(async () => ({ tasks: [resumed], error: null })),
      };
      const request = {
        pluginId: "bamboo-reconciliation-troubleshooter",
        appId: "bamboo-troubleshooter-console",
        projectId: "prj_1",
      };
      expect(await retryAlertTroubleshooterTask(client, request, task)).toEqual([resumed]);
      expect(client.deleteAlertTroubleshooterTasks).not.toHaveBeenCalled();
      expect(client.listAlertTroubleshooterTasks).toHaveBeenCalledWith(request);
      expect(client.enqueueAlertTroubleshooterRecord).toHaveBeenCalledWith({
        ...request,
        uniqueId: task.uniqueId,
      });
    },
  );
});
