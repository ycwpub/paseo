import { readFileSync } from "node:fs";
import path from "node:path";
import type { AlertTroubleshooterTask } from "@getpaseo/protocol/messages";
import type { AlertTroubleshooterRecord } from "./alert-troubleshooter-record-store.js";

interface DirectoryRequest {
  projectId: string;
  target: string;
  record: AlertTroubleshooterRecord;
}

function hasOriginalClaim(record: AlertTroubleshooterRecord): boolean {
  const workflow = record.extra?.paseoWorkflow as
    | { cwd?: string; resultDirectory?: string; workItemsFile?: string }
    | undefined;
  if (!workflow?.resultDirectory) return false;
  const directory = path.resolve(workflow.cwd ?? ".", workflow.resultDirectory);
  const file = workflow.workItemsFile
    ? path.resolve(workflow.cwd ?? directory, workflow.workItemsFile)
    : path.join(directory, "work-items.json");
  try {
    const items: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(items) && items.length > 0;
  } catch {
    // Missing or unreadable artifacts still require recovery; they do not permit a new claim.
    return false;
  }
}

export function findUnfinishedBambooDirectoryRequest(input: {
  projectId: string;
  target: string;
  dateKeys: string[];
  requests: readonly DirectoryRequest[];
  tasks: readonly AlertTroubleshooterTask[];
}): AlertTroubleshooterRecord | undefined {
  const dates = [...input.dateKeys].sort();
  const requests = new Map(
    input.requests
      .filter((entry) => {
        const workflow = entry.record.extra?.paseoWorkflow as
          | { mode?: string; dateKeys?: unknown }
          | undefined;
        return (
          entry.projectId === input.projectId &&
          entry.target === input.target &&
          workflow?.mode === "batch" &&
          Array.isArray(workflow.dateKeys) &&
          JSON.stringify([...workflow.dateKeys].sort()) === JSON.stringify(dates)
        );
      })
      .map((entry) => [entry.record.recordId, entry.record]),
  );
  const candidates = input.tasks
    .filter((task) => ["queued", "running", "paused", "pending", "failed"].includes(task.status))
    .toSorted((a, b) => a.queuedAt.localeCompare(b.queuedAt))
    .map((task) => requests.get(task.recordId))
    .filter((record): record is AlertTroubleshooterRecord => Boolean(record));
  // The claim owner may be pending while later scans were blocked with empty work items.
  const original = candidates.find(hasOriginalClaim) ?? candidates[0];
  return original ? structuredClone(original) : undefined;
}
