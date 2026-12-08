import { afterEach, describe, expect, it, vi } from "vitest";
import type { FetchAgentsEntry } from "@getpaseo/client/internal/daemon-client";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { useSessionStore } from "@/stores/session-store";
import { AgentDirectoryReplica } from "./agent-replica";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));
vi.mock("@/attachments/service", () => ({ garbageCollectAttachments: async () => {} }));

const iso = (now: number) => new Date(now).toISOString();
function snapshot(id = "a", at = 1000): AgentSnapshotPayload {
  return {
    id,
    provider: "codex",
    cwd: "/tmp",
    model: null,
    status: "running",
    title: null,
    createdAt: iso(0),
    updatedAt: iso(at),
    lastUserMessageAt: null,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: false,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    labels: {},
    waitState: { reason: "provider", subtype: "capacity", since: iso(1000) },
    runLiveness: {
      runId: `run-${id}`,
      runtimeGeneration: 1,
      turnId: `turn-${id}`,
      lastProgressAt: iso(at),
      stalled: true,
    },
  };
}
function entry(agent: AgentSnapshotPayload): FetchAgentsEntry {
  return {
    agent,
    project: {
      projectKey: "/tmp",
      projectName: "mock",
      checkout: {
        cwd: "/tmp",
        isGit: false,
        currentBranch: null,
        remoteUrl: null,
        worktreeRoot: null,
        isPaseoOwnedWorktree: false,
        mainRepoRoot: null,
      },
    },
  };
}
const hosts: string[] = [];
function setup() {
  const serverId = `r1-replica-liveness-${hosts.length}`;
  hosts.push(serverId);
  useSessionStore.getState().initializeSession(serverId, null);
  return {
    replica: new AgentDirectoryReplica(serverId, () => {}),
    current: (id = "a") => useSessionStore.getState().sessions[serverId].agents.get(id)!,
  };
}
afterEach(() => {
  for (const host of hosts.splice(0)) useSessionStore.getState().clearSession(host);
});

describe("R1 public directory replica liveness", () => {
  it("retains the same stalled run during an empty changes-only sync", () => {
    const f = setup();
    const initial = snapshot();
    f.replica.commitSnapshot([entry(initial)], []);
    expect(f.current().runLiveness).toEqual(initial.runLiveness);
    f.replica.commitChanges([], [], []);
    expect(f.current().waitState).toEqual(initial.waitState);
    expect(f.current().updatedAt.toISOString()).toBe(initial.updatedAt);
    expect(f.current().runLiveness).toEqual(initial.runLiveness);
  });

  it("retains unchanged liveness when another agent is updated", () => {
    const f = setup();
    const initial = snapshot();
    f.replica.commitSnapshot([entry(initial), entry(snapshot("b"))], []);
    const other = { ...snapshot("b", 2000), title: "Unrelated updated agent" };
    f.replica.commitChanges([entry(other)], [], []);
    expect(f.current("b").title).toBe(other.title);
    expect(f.current("b").runLiveness).toEqual(other.runLiveness);
    expect(f.current().waitState).toEqual(initial.waitState);
    expect(f.current().runLiveness).toEqual(initial.runLiveness);
  });

  it.each(["null", "missing"] as const)(
    "clears genuinely %s liveness in an incoming host payload",
    (kind) => {
      const f = setup();
      f.replica.commitSnapshot([entry(snapshot())], []);
      const incoming = snapshot("a", 2000);
      if (kind === "null") incoming.runLiveness = null;
      else {
        delete incoming.runLiveness;
        delete incoming.waitState;
      }
      f.replica.commitChanges([entry(incoming)], [], []);
      expect(f.current().runLiveness).toBeNull();
      expect(f.current().waitState).toEqual(incoming.waitState ?? null);
      f.replica.commitChanges([], [], []);
      expect(f.current().runLiveness).toBeNull();
    },
  );

  it("retains the newer owner across stale incremental deltas without bypassing updatedAt", () => {
    const f = setup();
    const old = snapshot();
    f.replica.commitSnapshot([entry(old)], []);
    const fresh = {
      ...snapshot("a", 2000),
      runLiveness: {
        ...old.runLiveness!,
        runId: "successor",
        runtimeGeneration: 2,
        turnId: "successor-turn",
        lastProgressAt: iso(2000),
        stalled: false,
      },
    };
    f.replica.commitChanges([entry(fresh)], [], []);
    expect(f.current().runLiveness).toEqual(fresh.runLiveness);
    f.replica.applyDelta({ kind: "upsert", agent: { ...old, runLiveness: null } });
    expect(f.current().updatedAt.toISOString()).toBe(fresh.updatedAt);
    expect(f.current().runLiveness).toEqual(fresh.runLiveness);
    f.replica.commitChanges([], [], [{ kind: "upsert", agent: old }]);
    expect(f.current().runLiveness).toEqual(fresh.runLiveness);
    f.replica.commitChanges([], [], []);
    expect(f.current().runLiveness).toEqual(fresh.runLiveness);
  });
});
