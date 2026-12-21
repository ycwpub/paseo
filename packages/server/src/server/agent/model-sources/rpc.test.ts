import { describe, expect, test, vi } from "vitest";
import type { SessionOutboundMessage } from "../../messages.js";
import type { ModelSourceService } from "./service.js";
import {
  handleModelSourcesPruneRequest,
  handleModelSourcesSyncRequest,
  type ModelSourcesRpcDeps,
} from "./rpc.js";

function fakeService(overrides: {
  statuses?: Array<{ ok: boolean; modelCount: number }>;
  models?: string[];
  reports?: unknown[];
}): ModelSourceService {
  const statuses = overrides.statuses ?? [{ ok: true, modelCount: 1 }];
  return {
    sync: vi.fn(async () => overrides.reports ?? []),
    getStatus: vi.fn(() =>
      statuses.map((status, index) => ({
        provider: "codex",
        sourceId: `source-${index}`,
        url: "http://127.0.0.1:8790/_ferry/models",
        format: "ferry",
        enabled: true,
        refreshIntervalMinutes: 60,
        fetchedAt: "2026-12-21T00:00:00.000Z",
        ok: status.ok,
        error: status.ok ? null : "boom",
        modelCount: status.modelCount,
        stale: false,
      })),
    ),
    getModelsByProvider: vi.fn(() => ({
      codex: (overrides.models ?? ["current"]).map((id) => ({ id, label: id })),
    })),
  } as unknown as ModelSourceService;
}

function deps(service: ModelSourceService, extra: Partial<ModelSourcesRpcDeps> = {}) {
  const messages: SessionOutboundMessage[] = [];
  return {
    messages,
    deps: {
      emit: (msg: SessionOutboundMessage) => messages.push(msg),
      getService: () => service,
      staleModelIds: (_provider: string, sourceIds: ReadonlySet<string>) =>
        ["current", "stale"].filter((id) => !sourceIds.has(id)),
      ...extra,
    } satisfies ModelSourcesRpcDeps,
  };
}

describe("model sources RPC", () => {
  test("sync response previews configured models missing from healthy sources", async () => {
    const service = fakeService({ models: ["current"] });
    const { messages, deps: rpcDeps } = deps(service);
    await handleModelSourcesSyncRequest(rpcDeps, {
      type: "provider.model_sources.sync.request",
      provider: "codex",
      requestId: "r1",
    });
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      type: "provider.model_sources.sync.response",
      payload: { requestId: "r1", error: null, staleModels: ["stale"] },
    });
  });

  test("sync response omits stale preview when a source is unhealthy", async () => {
    const service = fakeService({
      statuses: [
        { ok: true, modelCount: 1 },
        { ok: false, modelCount: 0 },
      ],
    });
    const { messages, deps: rpcDeps } = deps(service);
    await handleModelSourcesSyncRequest(rpcDeps, {
      type: "provider.model_sources.sync.request",
      provider: "codex",
      requestId: "r1",
    });
    expect(messages[0]).toMatchObject({
      type: "provider.model_sources.sync.response",
      payload: { requestId: "r1", error: null },
    });
    expect(
      (
        messages[0] as Extract<
          SessionOutboundMessage,
          { type: "provider.model_sources.sync.response" }
        >
      ).payload.staleModels,
    ).toBeUndefined();
  });

  test("prune removes stale models only after every source is healthy", async () => {
    const service = fakeService({ models: ["current", "stale"] });
    const pruneStaleModels = vi.fn(async () => ({ removed: ["stale"] }));
    const { messages, deps: rpcDeps } = deps(service, { pruneStaleModels });
    await handleModelSourcesPruneRequest(rpcDeps, {
      type: "provider.model_sources.prune.request",
      provider: "codex",
      requestId: "r2",
    });
    expect(pruneStaleModels).toHaveBeenCalledWith("codex", new Set(["current", "stale"]));
    expect(messages[0]).toMatchObject({
      type: "provider.model_sources.prune.response",
      payload: { requestId: "r2", removed: ["stale"], error: null },
    });
  });

  test("prune refuses to run when a source failed or returned no models", async () => {
    const service = fakeService({ statuses: [{ ok: true, modelCount: 0 }] });
    const pruneStaleModels = vi.fn(async () => ({ removed: ["stale"] }));
    const { messages, deps: rpcDeps } = deps(service, { pruneStaleModels });
    await handleModelSourcesPruneRequest(rpcDeps, {
      type: "provider.model_sources.prune.request",
      provider: "codex",
      requestId: "r3",
    });
    expect(pruneStaleModels).not.toHaveBeenCalled();
    expect(messages[0]).toMatchObject({
      type: "provider.model_sources.prune.response",
      payload: { requestId: "r3", removed: [] },
    });
    expect(
      (
        messages[0] as Extract<
          SessionOutboundMessage,
          { type: "provider.model_sources.prune.response" }
        >
      ).payload.error,
    ).toContain("已取消删除旧模型");
  });

  test("prune refuses when the provider has no enabled sources", async () => {
    const service = fakeService({ statuses: [] });
    const pruneStaleModels = vi.fn(async () => ({ removed: ["stale"] }));
    const { messages, deps: rpcDeps } = deps(service, { pruneStaleModels });
    await handleModelSourcesPruneRequest(rpcDeps, {
      type: "provider.model_sources.prune.request",
      provider: "codex",
      requestId: "r4",
    });
    expect(pruneStaleModels).not.toHaveBeenCalled();
    expect(messages[0]).toMatchObject({
      type: "provider.model_sources.prune.response",
      payload: { requestId: "r4", removed: [], error: "该 Provider 没有启用的模型源" },
    });
  });
});
