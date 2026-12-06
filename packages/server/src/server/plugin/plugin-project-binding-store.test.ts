import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PluginProjectBindingStore } from "./plugin-project-binding-store.js";

describe("PluginProjectBindingStore", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  async function createStore(): Promise<{
    root: string;
    store: PluginProjectBindingStore;
  }> {
    const root = mkdtempSync(path.join(os.tmpdir(), "paseo-plugin-project-binding-"));
    roots.push(root);
    const store = new PluginProjectBindingStore(path.join(root, "bindings"));
    await store.initialize();
    return { root, store };
  }

  it("persists one plugin project binding per Project", async () => {
    const { root, store } = await createStore();
    const first = await store.claim(
      {
        projectId: "prj_1",
        pluginProjectId: "app:demo:main:prj_1",
        pluginId: "demo",
        kind: "app",
        appId: "main",
      },
      "2026-08-29T00:00:00.000Z",
    );

    expect(first.created).toBe(true);
    expect(await store.get("prj_1")).toMatchObject({
      pluginProjectId: "app:demo:main:prj_1",
      kind: "app",
    });

    const reloaded = new PluginProjectBindingStore(path.join(root, "bindings"));
    await reloaded.initialize();
    expect(await reloaded.get("prj_1")).toEqual(await store.get("prj_1"));
  });

  it("rejects a second plugin project until the original binding is released", async () => {
    const { store } = await createStore();
    await store.claim(
      {
        projectId: "prj_1",
        pluginProjectId: "job_1",
        pluginId: "byte-development",
        kind: "job",
        serviceName: "development",
      },
      "2026-08-29T00:00:00.000Z",
    );

    await expect(
      store.claim(
        {
          projectId: "prj_1",
          pluginProjectId: "job_2",
          pluginId: "byte-reconciliation",
          kind: "job",
          serviceName: "reconciliation",
        },
        "2026-08-29T00:01:00.000Z",
      ),
    ).rejects.toThrow("一个 Project 只能绑定一个插件项目");

    expect(await store.release("prj_1", "job_1")).toBe(true);
    await expect(
      store.claim(
        {
          projectId: "prj_1",
          pluginProjectId: "job_2",
          pluginId: "byte-reconciliation",
          kind: "job",
          serviceName: "reconciliation",
        },
        "2026-08-29T00:02:00.000Z",
      ),
    ).resolves.toMatchObject({ created: true });
  });

  it("loads persisted bindings before reads and serializes competing claims", async () => {
    const { root, store } = await createStore();
    const results = await Promise.allSettled(
      ["first", "second"].map(
        async (pluginProjectId) =>
          await store.claim(
            {
              projectId: "shared",
              pluginProjectId,
              pluginId: "demo",
              kind: "job",
              serviceName: "processor",
            },
            "2026-12-06T00:00:00.000Z",
          ),
      ),
    );
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
    const restored = new PluginProjectBindingStore(path.join(root, "bindings"));
    expect((await restored.get("shared"))?.pluginProjectId).toBe("first");
  });
});
