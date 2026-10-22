import { describe, expect, it } from "vitest";
import {
  loadIgnoredChildNodeIds,
  saveIgnoredChildNodeIds,
  securityRequestTypePreferenceKey,
} from "./security-request-type-preferences";

function createStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: async (key: string) => values.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      values.set(key, value);
    },
    values,
  };
}

describe("security request type preferences", () => {
  it("persists ignored child node ids per Host and scope", async () => {
    const storage = createStorage();
    const key = securityRequestTypePreferenceKey({
      serverId: "server-1",
      scope: "project",
      projectId: "project-1",
    });

    await saveIgnoredChildNodeIds(storage, key, new Set(["node-a", "node-b"]));
    await expect(loadIgnoredChildNodeIds(storage, key)).resolves.toEqual(
      new Set(["node-a", "node-b"]),
    );
  });

  it("ignores malformed persisted preferences", async () => {
    const storage = createStorage({ broken: '{"ignoredNodeIds":"not-an-array"}' });
    await expect(loadIgnoredChildNodeIds(storage, "broken")).resolves.toEqual(new Set());
  });
});
