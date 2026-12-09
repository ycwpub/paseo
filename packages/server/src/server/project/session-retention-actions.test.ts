import pino from "pino";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import type { StoredAgentRecord } from "../agent/agent-storage.js";
import { createProjectAutoArchive } from "./project-auto-archive-service.js";
import { ProjectAutoArchiveSettings } from "./project-auto-archive.js";

const logger = pino({ level: "silent" });
const completed: StoredAgentRecord = {
  id: "00000000-0000-4000-8000-000000000111",
  provider: "codex",
  cwd: "/tmp/retention-test",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:01:00.000Z",
  lastStatus: "idle",
  lastTurnOutcome: "completed",
  labels: {},
  metadata: {},
  config: {},
};

it("uses deletion instead of archive when the shared zero-day policy selects delete", async () => {
  let archived = 0;
  let deleted = 0;
  const scheduler = createProjectAutoArchive({
    records: async () => [completed],
    projectFor: async () => "project",
    readPolicy: async () => ({ enabled: true, days: 0, action: "delete" as const }),
    isProtected: () => false,
    archive: async (_record, revalidate) => {
      if (!(await revalidate())) return false;
      archived++;
      return true;
    },
    remove: async (_record: StoredAgentRecord, revalidate: () => Promise<boolean>) => {
      if (!(await revalidate())) return false;
      deleted++;
      return true;
    },
    logger,
  });
  try {
    await scheduler.sweep();
    expect(deleted).toBe(1);
    expect(archived).toBe(0);
  } finally {
    await scheduler.close();
  }
});

it.each(["action", "days", "enabled"] as const)(
  "cancels deletion when %s changes at admission",
  async (field) => {
    let removed = false;
    let reads = 0;
    const scheduler = createProjectAutoArchive({
      records: async () => [completed],
      projectFor: async () => "project",
      readPolicy: async () => {
        reads++;
        const policy = { enabled: true, days: 0, action: "delete" as "archive" | "delete" };
        if (reads > 1) {
          if (field === "action") policy.action = "archive";
          if (field === "days") policy.days = 1;
          if (field === "enabled") policy.enabled = false;
        }
        return policy;
      },
      isProtected: () => false,
      archive: async () => {
        throw new Error("Must not change the selected action");
      },
      remove: async (_record, revalidate) => {
        removed = await revalidate();
        return removed;
      },
      logger,
    });
    try {
      await scheduler.sweep();
      expect(removed).toBe(false);
    } finally {
      await scheduler.close();
    }
  },
);

it("resolves a disabled policy from the latest serialized save and preserves its action", async () => {
  const paseoHome = await mkdtemp(path.join(tmpdir(), "retention-save-race-"));
  const project = { projectId: "prj_0123456789abcdef", rootPath: null, archivedAt: null };
  const owner = new ProjectAutoArchiveSettings({
    paseoHome,
    projects: { get: async () => project },
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered = false;
  const first = owner.save(
    project.projectId,
    { enabled: true, days: 3, action: "delete" },
    async () => {
      entered = true;
      await gate;
    },
  );
  try {
    await expect.poll(() => entered).toBe(true);
    const second = owner.save(
      project.projectId,
      (current) => ({ ...current, enabled: false, days: 7 }),
      async () => undefined,
    );
    release();
    await Promise.all([first, second]);
    expect(await owner.read(project.projectId)).toEqual({
      enabled: false,
      days: 7,
      action: "delete",
    });
    await owner.save(
      project.projectId,
      { enabled: true, days: 0, action: "archive" },
      async () => undefined,
    );
    expect(await owner.read(project.projectId)).toEqual({
      enabled: true,
      days: 0,
      action: "archive",
    });
  } finally {
    release();
    await first;
    await rm(paseoHome, { recursive: true, force: true });
  }
});
