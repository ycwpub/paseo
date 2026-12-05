import * as indexedDb from "fake-indexeddb";
import { afterEach, expect, it } from "vitest";

Object.assign(globalThis, indexedDb);
const { useSessionStore } = await import("@/stores/session-store");
const { updateWorkspaceExplorerState } = await import("./workspace-tree");
const serverId = "explorer-initial-state";
afterEach(() => useSessionStore.getState().clearSession(serverId));

it("initializes both file and directory caches for a new workspace tree", () => {
  useSessionStore.getState().initializeSession(serverId, null);
  const state = updateWorkspaceExplorerState(
    { serverId, stateKey: "workspace:test" },
    (current) => current,
  );
  expect(state?.files).toEqual(new Map());
  expect(state?.directories).toEqual(new Map());
  expect(state?.rootStatus).toBe("idle");
  expect(state?.listingGeneration).toBe(0);
});
