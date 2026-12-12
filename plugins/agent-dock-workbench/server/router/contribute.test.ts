import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { expect, it, vi } from "vitest";
import { contributeRouter, getRouterService } from "./index.js";
import { RouterService } from "./service.js";

it("startup API starts queue processing without a panel RPC and cleanup stops its timer", async () => {
  vi.useFakeTimers();
  const tick = vi.spyOn(RouterService.prototype, "tick").mockResolvedValue(undefined);
  const dir = await mkdtemp(path.join(tmpdir(), "dock-router-startup-"));
  const server = {
    dataDirectory: dir,
    handle: vi.fn(),
    addHook: vi.fn(() => () => {}),
  } as unknown as PluginServerContext;
  const release = contributeRouter(server, {} as PaseoApi);
  try {
    expect(tick).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    expect(tick).toHaveBeenCalledTimes(2);
    release();
    vi.advanceTimersByTime(3000);
    expect(tick).toHaveBeenCalledTimes(2);
  } finally {
    release();
    tick.mockRestore();
    vi.useRealTimers();
    await rm(dir, { recursive: true, force: true });
  }
});

it("isolates explicit daemon directories and keeps subscription handlers synchronous", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "dock-router-rpc-"));
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const server = {
    dataDirectory: path.join(dir, "one"),
    handle: (contract: { name: string }, handler: (...args: unknown[]) => unknown) =>
      handlers.set(contract.name, handler),
    addHook: vi.fn(() => () => {}),
  } as unknown as PluginServerContext;
  const other = {
    ...server,
    dataDirectory: path.join(dir, "two"),
  } as PluginServerContext;
  const paseo = {} as PaseoApi;
  const stop = contributeRouter(server);
  try {
    await handlers.get("router.mutate")!(
      {
        op: "source.save",
        source: { id: "one", name: "实例一", kind: "webhook", config: {} },
      },
      { paseo },
    );
    expect((await getRouterService(paseo, other).snapshot()).sources).toHaveLength(0);
    expect(
      JSON.parse(await readFile(path.join(dir, "one", "router.json"), "utf8")).sources[0].id,
    ).toBe("one");
    const controller = new AbortController(),
      push = vi.fn(async () => {});
    expect(
      handlers.get("router.watch")!(
        { afterRevision: 0 },
        { paseo, push, signal: controller.signal },
      ),
    ).toBeUndefined();
    await vi.waitFor(() => expect(push).toHaveBeenCalled());
    controller.abort();
    const input = { sourceId: "one", body: "{}", headers: {} };
    expect(await handlers.get("router.http-ingress")!(input, { paseo })).toMatchObject({
      ok: false,
      statusCode: 503,
      error: { code: "SOURCE_SECRET_MISSING" },
    });
    expect(
      await handlers.get("router.http-dry-run")!({ ...input, sourceId: "missing" }, { paseo }),
    ).toMatchObject({
      ok: false,
      statusCode: 404,
      error: { code: "SOURCE_NOT_FOUND" },
    });
  } finally {
    stop();
    getRouterService(paseo, other).close();
    await rm(dir, { recursive: true, force: true });
  }
});
