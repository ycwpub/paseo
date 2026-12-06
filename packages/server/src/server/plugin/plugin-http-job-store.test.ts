import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PluginHttpJobStore } from "./plugin-http-job-store.js";

describe("PluginHttpJobStore", () => {
  let tempRoot: string | null = null;

  afterEach(() => {
    if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
    tempRoot = null;
  });

  it("serializes concurrent updates and loads drafts before uninitialized reads", async () => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "paseo-plugin-job-concurrency-"));
    const store = new PluginHttpJobStore(tempRoot);
    const job = await store.create({
      pluginId: "demo",
      serviceName: "processor",
      status: "draft",
      input: { count: 0 },
      createdAt: "2026-12-06T00:00:00.000Z",
    });
    const increment = (current: typeof job) => ({
      ...current,
      input: { count: (current.input as { count: number }).count + 1 },
    });
    await Promise.all(Array.from({ length: 10 }, () => store.update(job.id, increment)));
    const restored = new PluginHttpJobStore(tempRoot);
    expect((await restored.list({}))[0]?.input).toEqual({ count: 10 });
    expect((await restored.get(job.id))?.status).toBe("draft");
  });

  it("persists jobs and marks interrupted jobs failed after restart", async () => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "paseo-plugin-http-jobs-"));
    const directory = path.join(tempRoot, "jobs");
    const store = new PluginHttpJobStore(directory);
    await store.initialize("2026-08-18T08:00:00.000Z");
    const created = await store.create({
      pluginId: "demo-plugin",
      serviceName: "processor",
      input: { question: "hello" },
      createdAt: "2026-08-18T08:01:00.000Z",
    });
    await store.update(created.id, (job) => ({
      ...job,
      status: "running",
      startedAt: "2026-08-18T08:02:00.000Z",
    }));

    const reloaded = new PluginHttpJobStore(directory);
    await reloaded.initialize("2026-08-18T08:03:00.000Z");

    expect(await reloaded.get(created.id)).toMatchObject({
      status: "failed",
      errorCode: "DAEMON_RESTARTED",
      endedAt: "2026-08-18T08:03:00.000Z",
      input: { question: "hello" },
    });
  });

  it("preserves draft jobs across daemon restarts", async () => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "paseo-plugin-http-drafts-"));
    const directory = path.join(tempRoot, "jobs");
    const store = new PluginHttpJobStore(directory);
    await store.initialize();
    const created = await store.create({
      pluginId: "byte-development",
      serviceName: "development",
      projectId: "project-1",
      status: "draft",
      input: { flow_title: "支付优化" },
      createdAt: "2026-08-20T08:00:00.000Z",
    });

    const reloaded = new PluginHttpJobStore(directory);
    await reloaded.initialize("2026-08-20T09:00:00.000Z");

    expect(await reloaded.get(created.id)).toMatchObject({
      status: "draft",
      projectId: "project-1",
      input: { flow_title: "支付优化" },
      startedAt: null,
      endedAt: null,
    });
  });

  it("lists the latest plugin jobs and filters them by project", async () => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "paseo-plugin-http-jobs-"));
    const store = new PluginHttpJobStore(path.join(tempRoot, "jobs"));
    await store.initialize();
    await store.create({
      pluginId: "byte-development",
      serviceName: "development",
      input: { projectId: "project-a", flow_title: "Older flow" },
      createdAt: "2026-08-18T08:00:00.000Z",
    });
    await store.create({
      pluginId: "byte-development",
      serviceName: "development",
      input: { projectId: "project-b", flow_title: "Other project" },
      createdAt: "2026-08-18T09:00:00.000Z",
    });
    const latest = await store.create({
      pluginId: "byte-development",
      serviceName: "development",
      input: { project_id: "project-a", flow_title: "Latest flow" },
      createdAt: "2026-08-18T10:00:00.000Z",
    });

    expect(
      (
        await store.list({
          pluginId: "byte-development",
          serviceName: "development",
          projectId: "project-a",
        })
      ).map((job) => job.id),
    ).toEqual([latest.id, expect.any(String)]);
    expect(await store.list({ pluginId: "byte-development", limit: 1 })).toHaveLength(1);
  });

  it("updates job input and deletes persisted jobs", async () => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "paseo-plugin-http-jobs-"));
    const store = new PluginHttpJobStore(path.join(tempRoot, "jobs"));
    await store.initialize();
    const created = await store.create({
      pluginId: "byte-development",
      serviceName: "development",
      input: { flow_title: "旧标题" },
      createdAt: "2026-08-19T10:00:00.000Z",
    });

    await store.update(created.id, (current) => ({
      ...current,
      input: { flow_title: "新标题" },
    }));
    expect((await store.get(created.id))?.input).toEqual({ flow_title: "新标题" });
    await expect(store.delete(created.id)).resolves.toBe(true);
    expect(await store.get(created.id)).toBeNull();
  });

  it("filters managed requests by status, listener, route, and creation time", async () => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "paseo-plugin-http-jobs-"));
    const store = new PluginHttpJobStore(path.join(tempRoot, "jobs"));
    await store.initialize();
    const older = await store.create({
      pluginId: "workflow-http-service",
      serviceName: "project-1:listener-1:route-1",
      projectId: "project-1",
      listenerId: "listener-1",
      routeId: "route-1",
      input: {},
      createdAt: "2026-08-20T08:00:00.000Z",
    });
    await store.update(older.id, (job) => ({
      ...job,
      status: "succeeded",
      endedAt: "2026-08-20T08:01:00.000Z",
    }));
    await store.create({
      pluginId: "workflow-http-service",
      serviceName: "project-1:listener-2:route-2",
      projectId: "project-1",
      listenerId: "listener-2",
      routeId: "route-2",
      input: {},
      createdAt: "2026-08-20T09:00:00.000Z",
    });

    expect(
      await store.list({
        pluginId: "workflow-http-service",
        projectId: "project-1",
        listenerId: "listener-1",
        routeId: "route-1",
        statuses: ["succeeded"],
        createdBefore: "2026-08-20T08:30:00.000Z",
      }),
    ).toEqual([expect.objectContaining({ id: older.id })]);
  });
});
