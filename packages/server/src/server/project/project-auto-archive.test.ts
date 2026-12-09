import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectAutoArchiveSettings } from "./project-auto-archive.js";
import {
  readProjectConfigForProject,
  writeProjectConfigForProject,
} from "./project-config-storage.js";
import { createProjectAutoArchive } from "./project-auto-archive-service.js";
import type { StoredAgentRecord } from "../agent/agent-storage.js";

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});
const logger = pino({ level: "silent" });
async function setup() {
  const paseoHome = await mkdtemp(path.join(tmpdir(), "project-auto-archive-"));
  homes.push(paseoHome);
  const project = { projectId: "prj_0123456789abcdef", rootPath: null, archivedAt: null };
  const owner = new ProjectAutoArchiveSettings({
    paseoHome,
    projects: { get: async (id: string) => (id === project.projectId ? project : null) },
  });
  return { paseoHome, project, owner };
}
describe("shared Project archive settings", () => {
  it("defaults to disabled with one day", async () => {
    const { owner, project } = await setup();
    expect(await owner.read(project.projectId)).toEqual({ enabled: false, days: 1 });
  });
  it("saves physical Project config, preserves unrelated fields and reopens from disk", async () => {
    const { paseoHome, owner, project } = await setup();
    await writeProjectConfigForProject({
      paseoHome,
      project,
      expectedRevision: null,
      config: { scripts: { dev: { command: "run" } }, project: { variables: { a: "b" } } },
    });
    await owner.save(project.projectId, { enabled: true, days: 0 }, async () => "saved");
    const current = await readProjectConfigForProject({ paseoHome, project });
    if (!current.ok) throw new Error("Read failed");
    expect(JSON.parse(await readFile(current.configPath, "utf8"))).toMatchObject({
      scripts: { dev: { command: "run" } },
      project: { variables: { a: "b" }, autoArchive: { enabled: true, days: 0 } },
    });
    expect((await setup()).owner.get(project.projectId)).toEqual({ enabled: false, days: 1 });
    const reopened = new ProjectAutoArchiveSettings({
      paseoHome,
      projects: { get: async () => project },
    });
    expect(await reopened.read(project.projectId)).toEqual({ enabled: true, days: 0 });
  });
  it("rolls back Project settings when channel persistence fails", async () => {
    const { owner, project } = await setup();
    await expect(
      owner.save(project.projectId, { enabled: true, days: 4 }, async () => {
        throw new Error("channel save failed");
      }),
    ).rejects.toThrow("channel save failed");
    expect(await owner.read(project.projectId)).toEqual({ enabled: false, days: 1 });
  });
  it("rejects missing Project without calling the channel save", async () => {
    const { owner } = await setup();
    const save = vi.fn();
    await expect(owner.save("missing", { enabled: true, days: 1 }, save)).rejects.toThrow();
    expect(save).not.toHaveBeenCalled();
  });
});

const day = 86_400_000;
const record = (patch: Partial<StoredAgentRecord> = {}): StoredAgentRecord => ({
  id: "agent-1",
  provider: "claude",
  cwd: "/tmp",
  workspaceId: "ws-1",
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
  lastStatus: "idle",
  lastTurnOutcome: "completed",
  labels: {},
  metadata: {},
  config: {},
  ...patch,
});
describe("Project archive scheduling", () => {
  function fixture() {
    let records = [record()];
    let now = day;
    let policy = { enabled: true, days: 1 };
    let protectedAgent = false;
    const archived: string[] = [];
    const service = createProjectAutoArchive({
      records: async () => records,
      projectFor: async () => "project",
      readPolicy: async () => policy,
      isProtected: () => protectedAgent,
      archive: async (candidate, revalidate) => {
        if (!(await revalidate())) return false;
        archived.push(candidate.id);
        for (const r of records) r.archivedAt = new Date(now).toISOString();
        return true;
      },
      now: () => now,
      logger,
      schedule: () => () => {},
    });
    return {
      service,
      archived,
      setRecords: (v: StoredAgentRecord[]) => {
        records = v;
      },
      setNow: (v: number) => {
        now = v;
      },
      setPolicy: (v: typeof policy) => {
        policy = v;
      },
      protect: () => {
        protectedAgent = true;
      },
    };
  }
  it("archives at updatedAt plus days, without using lastActivityAt", async () => {
    const f = fixture();
    f.setRecords([record({ lastActivityAt: new Date(day).toISOString() })]);
    await f.service.sweep();
    expect(f.archived).toEqual(["agent-1"]);
  });
  it("zero is immediate but the switch can disable it", async () => {
    const f = fixture();
    f.setNow(0);
    f.setPolicy({ enabled: false, days: 0 });
    await f.service.sweep();
    expect(f.archived).toEqual([]);
    f.setPolicy({ enabled: true, days: 0 });
    await f.service.sweep();
    expect(f.archived).toEqual(["agent-1"]);
  });
  it("recomputes deadline after an update and recovers on a new service", async () => {
    const f = fixture();
    f.setRecords([record({ updatedAt: new Date(day).toISOString() })]);
    await f.service.sweep();
    expect(f.archived).toEqual([]);
    f.setNow(day * 2);
    await f.service.sweep();
    expect(f.archived).toEqual(["agent-1"]);
    const restarted = fixture();
    await restarted.service.sweep();
    expect(restarted.archived).toEqual(["agent-1"]);
  });
  it.each(["running", "initializing", "error"])("retains %s sessions", async (lastStatus) => {
    const f = fixture();
    f.setRecords([record({ lastStatus: lastStatus as StoredAgentRecord["lastStatus"] })]);
    await f.service.sweep();
    expect(f.archived).toEqual([]);
  });
  it("retains queued, failed reply and permission sessions", async () => {
    const f = fixture();
    f.protect();
    await f.service.sweep();
    expect(f.archived).toEqual([]);
    const g = fixture();
    g.setRecords([record({ attentionReason: "permission" })]);
    await g.service.sweep();
    expect(g.archived).toEqual([]);
    const h = fixture();
    h.setRecords([record({ larkReplyFailed: true })]);
    await h.service.sweep();
    expect(h.archived).toEqual([]);
  });
  it("revalidates configuration at archive admission", async () => {
    const f = fixture();
    f.setPolicy({ enabled: false, days: 1 });
    await f.service.sweep();
    expect(f.archived).toEqual([]);
    await f.service.close();
    f.setPolicy({ enabled: true, days: 0 });
    await f.service.sweep();
    expect(f.archived).toEqual([]);
  });
});
