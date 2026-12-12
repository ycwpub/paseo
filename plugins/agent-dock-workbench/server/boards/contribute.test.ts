import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { expect, it, vi } from "vitest";
import { contributeBoards } from "./index.js";

it("uses host-scoped data and projects real SDK agents into live subscription snapshots", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "dock-boards-rpc-"));
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const server = {
    dataDirectory: dir,
    handle: (contract: { name: string }, handler: (...args: unknown[]) => unknown) =>
      handlers.set(contract.name, handler),
  } as unknown as PluginServerContext;
  const paseo = {
    agents: {
      list: vi.fn(async () => ({
        entries: [
          {
            agent: {
              id: "real",
              title: "真实会话",
              status: "running",
              provider: "codex",
              cwd: "/repo",
              updatedAt: new Date().toISOString(),
              pendingPermissions: [],
            },
          },
        ],
        pageInfo: { hasMore: false },
      })),
      subscribe: vi.fn(() => () => {}),
    },
  } as unknown as PaseoApi;
  const stop = contributeBoards(server);
  try {
    const list = (await handlers.get("boards.list")!({}, { paseo })) as Array<{ id: string }>;
    const board = (await handlers.get("boards.get")!({ boardId: list[0].id }, { paseo })) as {
      board: { id: string };
      columns: Array<{ items: Array<{ live: { entityId: string } }> }>;
    };
    expect(board.columns[1].items[0].live.entityId).toBe("real");
    expect(JSON.parse(await readFile(path.join(dir, "boards.json"), "utf8")).boards).toHaveLength(
      1,
    );
    const push = vi.fn(async () => {}),
      controller = new AbortController();
    expect(
      handlers.get("boards.watch")!(
        { boardId: board.board.id, afterSeq: 0 },
        { paseo, push, signal: controller.signal },
      ),
    ).toBeUndefined();
    await vi.waitFor(() => expect(push).toHaveBeenCalled());
    controller.abort();
    expect(paseo.agents.list).toHaveBeenCalledWith({
      includeBackground: true,
      page: { limit: 100 },
    });
  } finally {
    stop();
    await rm(dir, { recursive: true, force: true });
  }
});
