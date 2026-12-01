import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AgentDirectoryReplica } from "@/runtime/directory-sync/agent-replica";
import { useSessionStore } from "@/stores/session-store";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));
vi.mock("@/attachments/service", () => ({ garbageCollectAttachments: async () => {} }));

const snapshot: AgentSnapshotPayload = {
  id: "a",
  provider: "codex",
  cwd: "/repo",
  model: null,
  status: "running",
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:01:00.000Z",
  lastUserMessageAt: null,
  activeTurn: { turnId: "t", startedAt: "2026-12-01T00:00:00Z" },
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
  title: "A",
  labels: {},
  waitState: { reason: "tool", detail: "shell", since: "2026-12-01T00:00:55Z" },
};
beforeEach(() => useSessionStore.setState({ sessions: {} }));
describe("wait display capability", () => {
  it("retains wait timestamps through the actual directory replica and clears on idle deltas", () => {
    useSessionStore.getState().initializeSession("host", null);
    const replica = new AgentDirectoryReplica("host", () => {});
    replica.applyDelta({ kind: "upsert", agent: snapshot });
    expect(useSessionStore.getState().sessions.host.agents.get("a")?.waitState).toEqual(
      snapshot.waitState,
    );
    replica.applyDelta({
      kind: "upsert",
      agent: {
        ...snapshot,
        status: "idle",
        activeTurn: null,
        updatedAt: "2026-12-01T00:02:00.000Z",
        waitState: null,
      },
    });
    expect(useSessionStore.getState().sessions.host.agents.get("a")?.waitState).toBeNull();
  });
  it("mounts the current wait in the live turn footer", () => {
    const view = readFileSync(new URL("../view.tsx", import.meta.url), "utf8");
    const footer = readFileSync(new URL("../turn-footer.tsx", import.meta.url), "utf8");
    expect(view).toContain("waitSource={waitSource}");
    expect(footer).toContain("<AgentWaitIndicator");
  });
  it("preserves pending Provider start waits on idle replicas without changing status", () => {
    useSessionStore.getState().initializeSession("host", null);
    const replica = new AgentDirectoryReplica("host", () => {});
    const pending = {
      ...snapshot,
      status: "idle" as const,
      activeTurn: null,
      waitState: { reason: "provider" as const, since: "2026-12-01T00:00:55Z" },
    };
    replica.applyDelta({ kind: "upsert", agent: pending });
    expect(useSessionStore.getState().sessions.host.agents.get("a")).toMatchObject({
      status: "idle",
      waitState: pending.waitState,
    });
    replica.applyDelta({
      kind: "upsert",
      agent: { ...pending, waitState: null, updatedAt: "2026-12-01T00:02:00.000Z" },
    });
    expect(useSessionStore.getState().sessions.host.agents.get("a")?.waitState).toBeNull();
  });
});
