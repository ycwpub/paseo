import { mkdtemp, stat, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ProviderOverride } from "@getpaseo/protocol/provider-config";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { modelSourceCachePath, readModelSourceCache } from "./store.js";
import { ModelSourceService, type ModelSourceTimers } from "./service.js";

const homes: string[] = [];

async function tempHome(): Promise<string> {
  const home = await mkdtemp(path.join(tmpdir(), "paseo-model-sources-"));
  homes.push(home);
  return home;
}

afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

function override(url = "http://127.0.0.1:8790/_ferry/models"): ProviderOverride {
  return {
    modelSources: [
      {
        id: "ferry",
        url,
        format: "ferry",
        refreshIntervalMinutes: 5,
      },
    ],
    modelAliases: { "ferry-old": "ferry-new" },
  };
}

function fakeTimers() {
  let callback: (() => void) | null = null;
  let nextDelay = 0;
  const timers: ModelSourceTimers = {
    setTimeout: vi.fn((fn: () => void, delayMs: number) => {
      callback = fn;
      nextDelay = delayMs;
      return { fn, delayMs };
    }),
    clearTimeout: vi.fn(),
  };
  return {
    timers,
    fire: () => callback?.(),
    get delay() {
      return nextDelay;
    },
  };
}

describe("model source service", () => {
  test("syncs models, persists cache with private permissions, and reports diffs", async () => {
    const paseoHome = await tempHome();
    let payload: unknown = [
      { name: "Old", codex: "ferry-old", context: 1000, efforts: ["low", "high"] },
      { name: "Removed", codex: "ferry-gone" },
    ];
    const service = new ModelSourceService({
      logger: createTestLogger(),
      paseoHome,
      fetchPayload: async () => payload,
      now: () => Date.parse("2026-12-18T00:00:00Z"),
      listAgentBindings: async () => [
        { agentId: "a1", provider: "codex", model: "ferry-old", archived: false },
        { agentId: "a2", provider: "codex", model: "ferry-old", archived: true },
      ],
    });
    service.configure({ codex: override() });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const first = await service.sync();
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      provider: "codex",
      sourceId: "ferry",
      ok: true,
      added: ["ferry-old", "ferry-gone"],
      removed: [],
      affectedAgents: { active: 1, archived: 1 },
      aliasSuggestions: [{ from: "ferry-old", to: "ferry-new" }],
    });
    expect(service.getModelsByProvider().codex?.map((model) => model.id)).toEqual([
      "ferry-old",
      "ferry-gone",
    ]);
    const cachePath = modelSourceCachePath(paseoHome, "codex", "ferry");
    const file = await stat(cachePath);
    expect(file.mode & 0o777).toBe(0o600);
    expect((await readModelSourceCache(paseoHome, "codex", "ferry"))?.models).toHaveLength(2);

    payload = [
      { name: "New label", codex: "ferry-old", context: 2000, efforts: ["max"] },
      { name: "Brand new", codex: "ferry-new" },
    ];
    const second = await service.sync();
    expect(second[0]).toMatchObject({
      ok: true,
      added: ["ferry-new"],
      removed: ["ferry-gone"],
      updated: [{ id: "ferry-old", changes: ["label", "contextWindow", "efforts"] }],
    });
    expect(service.getAliasesByProvider()).toEqual({
      codex: { "ferry-old": "ferry-new" },
    });
    service.dispose();
  });

  test("preserves the last good models when a fetch fails", async () => {
    const paseoHome = await tempHome();
    let fail = false;
    const service = new ModelSourceService({
      logger: createTestLogger(),
      paseoHome,
      fetchPayload: async () => {
        if (fail) throw new Error("HTTP 500");
        return [{ name: "Keep", codex: "ferry-keep" }];
      },
      now: () => Date.parse("2026-12-18T00:00:00Z"),
    });
    service.configure({ codex: override() });
    await service.sync();
    fail = true;
    const [report] = await service.sync();
    expect(report).toMatchObject({ ok: false, error: "HTTP 500", removed: [] });
    expect(service.getModelsByProvider().codex?.map((model) => model.id)).toEqual(["ferry-keep"]);
    const status = service.getStatus()[0]!;
    expect(status).toMatchObject({ ok: false, error: "HTTP 500", modelCount: 1, stale: true });
    expect((await readModelSourceCache(paseoHome, "codex", "ferry"))?.models).toHaveLength(1);
    service.dispose();
  });

  test("schedules a startup sync after the delay and recurring refreshes on the interval", async () => {
    const paseoHome = await tempHome();
    const clock = fakeTimers();
    const fetchPayload = vi.fn(async () => [{ name: "Sol", codex: "ferry-sol" }]);
    const service = new ModelSourceService({
      logger: createTestLogger(),
      paseoHome,
      fetchPayload,
      timers: clock.timers,
      startupDelayMs: 3000,
    });
    service.configure({ codex: override() });
    service.start();
    expect(clock.delay).toBe(3000);
    expect(fetchPayload).not.toHaveBeenCalled();
    clock.fire();
    await vi.waitFor(() => expect(fetchPayload).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(clock.timers.setTimeout).toHaveBeenCalledTimes(2));
    expect(clock.delay).toBe(5 * 60_000);
    service.dispose();
  });

  test("drops disabled sources from model overlays without deleting the cache", async () => {
    const paseoHome = await tempHome();
    const service = new ModelSourceService({
      logger: createTestLogger(),
      paseoHome,
      fetchPayload: async () => [{ name: "Sol", codex: "ferry-sol" }],
    });
    service.configure({ codex: override() });
    await service.sync();
    service.configure({
      codex: {
        modelSources: [{ ...override().modelSources![0]!, enabled: false }],
      },
    });
    expect(service.getModelsByProvider()).toEqual({});
    expect(service.getStatus()).toEqual([]);
    expect(await readModelSourceCache(paseoHome, "codex", "ferry")).not.toBeNull();
    service.dispose();
  });
});
