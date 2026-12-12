import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, vi } from "vitest";
import type { PaseoApi, PaseoAgentHandle } from "@getpaseo/plugin/server";
import { CompanionService } from "./service.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

// Only native SDK calls are injected; domain state uses real atomic filesystem writes.
export async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-companion-"));
  directories.push(directory);
  const agents = new Map<string, PaseoAgentHandle>();
  const calls: Array<{ id: string; text: string; options: unknown }> = [];
  const handle = (id: string): PaseoAgentHandle => {
    if (!agents.has(id)) {
      const snapshot = {
        id,
        provider: "codex",
        model: "test-model",
        cwd: directory,
        archivedAt: null,
        status: "idle",
        options: {},
      };
      agents.set(id, {
        id,
        cwd: directory,
        archivedAt: null,
        current: () => snapshot,
        refresh: vi.fn(async () => ({ agent: snapshot })),
        setMetadata: vi.fn(async () => {}),
        send: vi.fn(async (text, options) => {
          calls.push({ id, text, options });
        }),
        archive: vi.fn(async () => ({ archivedAt: "2026-12-12T00:00:00Z" })),
        detach: vi.fn(async () => {}),
        reload: vi.fn(async () => ({ agent: snapshot })),
        respondToPermission: vi.fn(async () => {}),
        queue: { list: vi.fn(async () => ({ held: false, items: [] })) },
        timeline: { refetch: vi.fn(async () => ({ entries: [] })) },
      } as unknown as PaseoAgentHandle);
    }
    return agents.get(id)!;
  };
  const create = vi.fn(async (input) => handle(input.agentId ?? input.idempotencyKey));
  const paseo = { agents: { ref: handle, create } } as unknown as PaseoApi;
  let now = Date.parse("2026-12-12T00:00:00Z");
  const file = path.join(directory, "companion.json");
  const service = new CompanionService({ file, paseo, now: () => now });
  return {
    directory,
    file,
    service,
    paseo,
    calls,
    handle,
    create,
    advance: (ms: number) => {
      now += ms;
    },
  };
}
