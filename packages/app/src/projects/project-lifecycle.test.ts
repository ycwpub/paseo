import { describe, expect, it, vi } from "vitest";
import { getProjectLifecycleReadiness, runProjectLifecycle } from "./project-lifecycle";

const project = {
  hosts: [
    { serverId: "a", projectId: "one" },
    { serverId: "b", projectId: "two" },
  ],
};
function client(supported = true, connected = true) {
  return {
    isConnected: connected,
    getLastServerInfoMessage: () => ({ features: { projectLifecycle: supported } }),
    archiveProject: vi.fn(async () => ({})),
    restoreProject: vi.fn(async () => ({})),
    removeProject: vi.fn(async () => ({})),
  };
}

describe("project lifecycle boundary", () => {
  it.each(["archive", "restore", "delete"] as const)(
    "preflights every connection before %s",
    async (action) => {
      const a = client();
      const b = client(true, false);
      const outcome = await runProjectLifecycle({
        project,
        action,
        getClient: (id) => (id === "a" ? a : b),
      });
      expect(outcome).toMatchObject({ kind: "host_disconnected", serverIds: ["b"] });
      expect(a.archiveProject).not.toHaveBeenCalled();
      expect(a.restoreProject).not.toHaveBeenCalled();
      expect(a.removeProject).not.toHaveBeenCalled();
    },
  );

  it.each(["archive", "restore", "delete"] as const)(
    "requires projectLifecycle even for %s on projectRemove-only hosts",
    async (action) => {
      const a = client();
      const b = client(false);
      expect(
        getProjectLifecycleReadiness({ project, getClient: (id) => (id === "a" ? a : b) }),
      ).toMatchObject({ kind: "needs_host_update", serverIds: ["b"] });
      expect(
        await runProjectLifecycle({ project, action, getClient: (id) => (id === "a" ? a : b) }),
      ).toMatchObject({ kind: "needs_host_update" });
      expect(a.removeProject).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["archive", "archiveProject"],
    ["restore", "restoreProject"],
    ["delete", "removeProject"],
  ] as const)("dispatches %s only through %s", async (action, method) => {
    const a = client();
    expect(
      await runProjectLifecycle({
        project: { hosts: [project.hosts[0]!] },
        action,
        getClient: () => a,
      }),
    ).toMatchObject({ kind: "completed", serverIds: ["a"] });
    expect(a[method]).toHaveBeenCalledExactlyOnceWith("one");
    for (const other of ["archiveProject", "restoreProject", "removeProject"] as const) {
      if (other !== method) expect(a[other]).not.toHaveBeenCalled();
    }
  });

  it("reports successful hosts separately when another host fails", async () => {
    const a = client();
    const b = client();
    b.archiveProject.mockRejectedValue(new Error("busy"));
    expect(
      await runProjectLifecycle({
        project,
        action: "archive",
        getClient: (id) => (id === "a" ? a : b),
      }),
    ).toMatchObject({
      kind: "failed",
      serverIds: ["b"],
      completedServerIds: ["a"],
    });
  });

  it("does not consider an empty target ready", () => {
    expect(
      getProjectLifecycleReadiness({ project: { hosts: [] }, getClient: () => client() }).kind,
    ).not.toBe("ready");
  });
});
