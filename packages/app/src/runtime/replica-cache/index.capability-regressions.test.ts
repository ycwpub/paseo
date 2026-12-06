import { describe, expect, it } from "vitest";
import type { StreamItem } from "@/types/stream";
import type { ProjectDescriptor } from "@/stores/session-store";
import { ReplicaCache } from ".";
import { replicaPayloadBytes } from "./payload-bytes";
import type {
  ReplicaHostIndex,
  ReplicaRow,
  ReplicaRowChanges,
  ReplicaRowSize,
  ReplicaRowStore,
} from "./row-store";
const SERVER_ID = "cached-host";
class MemoryStorage implements ReplicaRowStore {
  readonly rows = new Map<string, ReplicaRow>();
  readonly changes: ReplicaRowChanges[] = [];
  readonly reads: Array<{
    serverId: string;
    kinds: readonly ReplicaRow["kind"][];
    ids?: readonly string[];
  }> = [];
  writes = 0;
  cleanups = 0;
  nextWriteFailure: Error | null = null;
  readGate: Promise<void> | null = null;
  onRead: (() => void) | null = null;
  private key(row: Pick<ReplicaRow, "serverId" | "kind" | "id">): string {
    return `${row.serverId}:${row.kind}:${row.id}`;
  }
  async open(): Promise<void> {}
  async read(
    serverId: string,
    kinds: readonly ReplicaRow["kind"][],
    ids?: readonly string[],
  ): Promise<ReplicaRow[]> {
    this.reads.push({ serverId, kinds, ...(ids ? { ids } : {}) });
    this.onRead?.();
    await this.readGate;
    const acceptedKinds = new Set(kinds);
    const acceptedIds = ids ? new Set(ids) : null;
    return [...this.rows.values()].filter(
      (row) =>
        row.serverId === serverId &&
        acceptedKinds.has(row.kind) &&
        (!acceptedIds || acceptedIds.has(row.id)),
    );
  }
  async readIndex(): Promise<ReplicaHostIndex[]> {
    const hosts = new Map<string, ReplicaRowSize[]>();
    for (const { serverId, kind, id, payload } of this.rows.values()) {
      const rows = hosts.get(serverId) ?? [];
      rows.push({ serverId, kind, id, bytes: replicaPayloadBytes(payload) });
      hosts.set(serverId, rows);
    }
    return [...hosts].map(([serverId, rows]) => ({ serverId, rows }));
  }
  async apply(changes: ReplicaRowChanges): Promise<void> {
    this.writes += 1;
    if (this.nextWriteFailure) {
      const error = this.nextWriteFailure;
      this.nextWriteFailure = null;
      throw error;
    }
    this.changes.push(changes);
    for (const key of changes.deletes) this.rows.delete(this.key(key));
    for (const row of changes.upserts) this.rows.set(this.key(row), row);
  }
  async deleteHost(serverId: string): Promise<void> {
    for (const [key, row] of this.rows) if (row.serverId === serverId) this.rows.delete(key);
  }
  async renameHost(oldServerId: string, newServerId: string): Promise<void> {
    for (const [key, row] of this.rows) {
      if (row.serverId !== oldServerId) continue;
      this.rows.delete(key);
      const renamed = { ...row, serverId: newServerId };
      this.rows.set(this.key(renamed), renamed);
    }
  }
  async clear(): Promise<void> {
    this.rows.clear();
  }
}
const noLegacyCleanup = { clearLegacyCache: async () => undefined };
function createCache(storage: MemoryStorage, maxBytes?: number): ReplicaCache {
  const cache = new ReplicaCache(storage, {
    ...noLegacyCleanup,
    ...(maxBytes ? { maxBytes } : {}),
  });
  cache.setHosts([SERVER_ID]);
  return cache;
}
describe("ReplicaCache", () => {
  it("round-trips completed turn changes without losing certified timeline coverage", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    const turnChanges = {
      repositories: [
        {
          cwd: "/repo",
          files: [
            {
              path: "new.ts",
              oldPath: "old.ts",
              isNew: false,
              isDeleted: false,
              additions: 4,
              deletions: 2,
            },
          ],
        },
      ],
    };
    const item: StreamItem = {
      kind: "assistant_message",
      id: "answer",
      text: "Done",
      timestamp: new Date("2026-08-27T10:00:00.000Z"),
      turnChanges,
      timelineCursor: { epoch: "epoch", seq: 1, anchorSeq: 1 },
    };
    writer.commitTimeline(SERVER_ID, "agent", {
      agentId: "agent",
      items: [item],
      range: { epoch: "epoch", startSeq: 1, endSeq: 1 },
      hasOlder: false,
    });
    await writer.flush();
    const restored = await createCache(storage).readTimeline(SERVER_ID, "agent");
    expect(restored?.items).toEqual([item]);
    expect(restored?.range).toEqual({ epoch: "epoch", startSeq: 1, endSeq: 1 });
  });

  it.each([
    { parentProjectId: "parent", projectSourceDirectory: "/source", projectDirectoryless: true },
    { parentProjectId: null, projectSourceDirectory: "", projectDirectoryless: false },
    {},
  ])("round-trips optional Project hierarchy fields: %j", async (fields) => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    const project: ProjectDescriptor = {
      projectId: "child",
      projectKey: "key",
      projectDisplayName: "Child",
      projectCustomName: null,
      projectCustomIconRevision: null,
      projectRootPath: "/managed",
      projectKind: "directory",
      ...fields,
    };
    writer.replaceDirectoryBaseline(SERVER_ID, {
      agents: new Map(),
      workspaces: new Map(),
      projects: new Map([[project.projectId, project]]),
    });
    await writer.flush();
    const restored = await createCache(storage).readDirectory(SERVER_ID);
    expect(restored?.projects.get(project.projectId)).toEqual(project);
  });

  it("rejects invalid cached turn changes instead of restoring them", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    writer.commitTimeline(SERVER_ID, "agent", {
      agentId: "agent",
      items: [{ kind: "assistant_message", id: "answer", text: "Done", timestamp: new Date(0) }],
      range: null,
      hasOlder: false,
    });
    await writer.flush();
    const row = storage.rows.get(`${SERVER_ID}:timeline:agent`)!;
    const payload = JSON.parse(row.payload);
    payload.items[0].turnChanges = { repositories: [{ cwd: "/repo", files: "invalid" }] };
    storage.rows.set(`${SERVER_ID}:timeline:agent`, { ...row, payload: JSON.stringify(payload) });
    expect(await createCache(storage).readTimeline(SERVER_ID, "agent")).toBeUndefined();
    expect(storage.rows.size).toBe(0);
  });

  it("retains a complete tool-heavy turn with authoritative older-history coverage", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    const startedAt = new Date("2026-07-18T08:02:00.000Z");
    const completedAt = new Date("2026-07-18T08:03:00.000Z");
    const items: StreamItem[] = [
      ...Array.from(
        { length: 450 },
        (_, index): StreamItem => ({
          kind: "assistant_message",
          id: `old-${index}`,
          text: `Old ${index}`,
          timestamp: startedAt,
          timelineCursor: { epoch: "epoch-1", seq: index + 1, anchorSeq: index + 1 },
        }),
      ),
      {
        kind: "user_message",
        id: "latest-prompt",
        text: "Investigate the issue",
        timestamp: startedAt,
        timelineCursor: { epoch: "epoch-1", seq: 451, anchorSeq: 451 },
      },
      {
        kind: "thought",
        id: "latest-thinking",
        source: "thinking",
        text: "Inspecting the repository.",
        timestamp: startedAt,
        startedAt,
        completedAt,
        status: "ready",
        timelineCursor: { epoch: "epoch-1", seq: 452, anchorSeq: 452 },
      },
      ...Array.from(
        { length: 97 },
        (_, index): StreamItem => ({
          kind: "tool_call",
          id: `tool-${index}`,
          timestamp: completedAt,
          startedAt,
          completedAt,
          timelineCursor: { epoch: "epoch-1", seq: 453 + index, anchorSeq: 453 + index },
          payload: {
            source: "agent",
            data: {
              provider: "codex",
              callId: `call-${index}`,
              name: "exec_command",
              status: "completed",
              error: null,
              detail: {
                type: "unknown",
                input: `echo ${index}`,
                output: `result ${index}`,
              },
            },
          },
        }),
      ),
      {
        kind: "assistant_message",
        id: "latest-answer",
        text: "Completed",
        timestamp: completedAt,
        timelineCursor: { epoch: "epoch-1", seq: 550, anchorSeq: 550 },
      },
    ];
    writer.commitTimeline(SERVER_ID, "agent-1", {
      agentId: "agent-1",
      items,
      range: { epoch: "epoch-1", startSeq: 1, endSeq: 550 },
      hasOlder: false,
    });
    await writer.flush();
    const restored = await createCache(storage).readTimeline(SERVER_ID, "agent-1");
    expect(restored?.items[0]).toMatchObject({ kind: "user_message", id: "latest-prompt" });
    expect(restored?.items.filter((item) => item.kind === "tool_call")).toHaveLength(97);
    expect(restored?.items.find((item) => item.kind === "thought")).toMatchObject({
      source: "thinking",
      startedAt,
      completedAt,
    });
    expect(restored?.range).toEqual({ epoch: "epoch-1", startSeq: 451, endSeq: 550 });
    expect(restored?.hasOlder).toBe(true);
  });

  it("round-trips reopened tasks alongside anchored feature activity logs", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    const timestamp = new Date("2026-07-18T08:02:00.000Z");
    const items: StreamItem[] = [
      {
        kind: "todo_list",
        id: "reopened-task",
        timestamp,
        timelineCursor: { epoch: "epoch-1", seq: 3, anchorSeq: 1 },
        provider: "codex",
        items: [{ id: "task-1", text: "Retry", completed: false, status: "pending" }],
        activity: { type: "reopened", task: "Retry" },
      },
      {
        kind: "activity_log",
        id: "cancellation",
        timestamp,
        timelineCursor: { epoch: "epoch-1", seq: 4, anchorSeq: 4 },
        activityType: "error",
        message: "Interrupted by the user",
      },
    ];
    writer.commitTimeline(SERVER_ID, "agent-1", {
      agentId: "agent-1",
      items,
      range: { epoch: "epoch-1", startSeq: 1, endSeq: 4 },
      hasOlder: false,
    });
    await writer.flush();
    const restored = await createCache(storage).readTimeline(SERVER_ID, "agent-1");
    expect(restored?.items).toEqual(items);
    expect(restored?.range).toEqual({ epoch: "epoch-1", startSeq: 1, endSeq: 4 });
  });

  it("does not declare complete coverage when an activity log loses metadata", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    writer.commitTimeline(SERVER_ID, "agent-1", {
      agentId: "agent-1",
      items: [
        {
          kind: "activity_log",
          id: "cancelled",
          timestamp: new Date(0),
          timelineCursor: { epoch: "epoch-1", seq: 1, anchorSeq: 1 },
          activityType: "error",
          message: "Interrupted",
          metadata: { reason: "user" },
        },
      ],
      range: { epoch: "epoch-1", startSeq: 1, endSeq: 1 },
      hasOlder: false,
    });
    await writer.flush();
    const restored = await createCache(storage).readTimeline(SERVER_ID, "agent-1");
    expect(restored?.items[0]).toMatchObject({ kind: "activity_log", message: "Interrupted" });
    expect(restored?.range).toBeNull();
  });

  it("never stores display Markdown fragments as canonical assistant messages", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    writer.commitTimeline(SERVER_ID, "agent-1", {
      agentId: "agent-1",
      items: [
        {
          kind: "user_message",
          id: "prompt",
          text: "Continue",
          timestamp: new Date(0),
          timelineCursor: { epoch: "epoch-1", seq: 1, anchorSeq: 1 },
        },
        {
          kind: "assistant_message",
          id: "reply:block:0",
          text: "Part one",
          timestamp: new Date(0),
          timelineCursor: { epoch: "epoch-1", seq: 2, anchorSeq: 2 },
          blockGroupId: "reply",
          blockIndex: 0,
        },
      ],
      range: { epoch: "epoch-1", startSeq: 1, endSeq: 2 },
      hasOlder: false,
    });
    await writer.flush();
    const restored = await createCache(storage).readTimeline(SERVER_ID, "agent-1");
    expect(restored?.items.map((item) => item.id)).toEqual(["prompt"]);
    expect(restored?.range).toBeNull();
  });
});
