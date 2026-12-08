import { beforeEach, expect, it, vi } from "vitest";
import { AgentDirectoryReplica } from "@/runtime/directory-sync/agent-replica";
import { useSessionStore } from "@/stores/session-store";
import { applyReplicaWaitStates } from "./replica-wait-state";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));
vi.mock("@/attachments/service", () => ({ garbageCollectAttachments: async () => {} }));
const snapshot: AgentSnapshotPayload = {
  id: "a",
  provider: "codex",
  cwd: "/tmp",
  model: null,
  status: "running",
  title: null,
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(1000).toISOString(),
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
  waitState: { reason: "provider", subtype: "limit", since: new Date(1000).toISOString() },
  runLiveness: {
    runId: "r",
    runtimeGeneration: 1,
    lastProgressAt: new Date(1000).toISOString(),
    stalled: true,
  },
};
beforeEach(() => useSessionStore.setState({ sessions: {} }));
it("R1 actual replica retains liveness but stale snapshots cannot overwrite a newer run", () => {
  useSessionStore.getState().initializeSession("host", null);
  const replica = new AgentDirectoryReplica("host", () => {});
  replica.applyDelta({ kind: "upsert", agent: snapshot });
  const current = () => useSessionStore.getState().sessions.host.agents.get("a");
  expect(current()?.runLiveness).toEqual(snapshot.runLiveness);
  const fresh = {
    ...snapshot,
    updatedAt: new Date(2000).toISOString(),
    runLiveness: { ...snapshot.runLiveness!, runId: "new", stalled: false },
  };
  replica.applyDelta({ kind: "upsert", agent: fresh });
  applyReplicaWaitStates("host", [snapshot]);
  expect(current()?.runLiveness?.runId).toBe("new");
  replica.applyDelta({
    kind: "upsert",
    agent: {
      ...fresh,
      updatedAt: new Date(3000).toISOString(),
      status: "idle",
      waitState: null,
      runLiveness: null,
    },
  });
  expect(current()?.runLiveness).toBeNull();
});
