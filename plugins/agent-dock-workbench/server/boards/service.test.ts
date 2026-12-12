import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BoardsService } from "./service.js";

const dirs: string[] = [];
async function service() {
  const dir = await mkdtemp(path.join(tmpdir(), "dock-boards-"));
  dirs.push(dir);
  return {
    file: path.join(dir, "boards.json"),
    service: new BoardsService(path.join(dir, "boards.json")),
  };
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
describe("native boards", () => {
  it("creates only one default board for concurrent first loads", async () => {
    const { service: boards } = await service();
    await Promise.all([boards.list(), boards.list(), boards.get()]);
    expect(await boards.list()).toHaveLength(1);
  });
  it("persists templates, notes and ordered bulk moves with revision conflicts", async () => {
    const { service: boards, file } = await service();
    const board = await boards.create({ name: "项目", template: "blank" });
    const [first, second] = board.columns;
    await boards.mutate({
      op: "item.add",
      boardId: board.board.id,
      columnId: first!.id,
      entityKind: "note",
      title: "一",
    });
    let view = await boards.get(board.board.id);
    await boards.mutate({
      op: "item.add",
      boardId: board.board.id,
      columnId: first!.id,
      entityKind: "note",
      title: "二",
    });
    view = await boards.get(board.board.id);
    const ids = view.columns[0]!.items.map((item) => item.id);
    await boards.mutate({
      op: "item.move",
      boardId: board.board.id,
      itemIds: ids,
      toColumnId: second!.id,
      expectedRevision: view.board.revision,
    });
    await expect(
      boards.mutate({
        op: "item.move",
        boardId: board.board.id,
        itemIds: ids,
        toColumnId: first!.id,
        expectedRevision: view.board.revision,
      }),
    ).rejects.toThrow("REVISION_CONFLICT");
    const restored = await new BoardsService(file).get(board.board.id);
    expect(restored.columns[1]!.items.map((item) => item.live.title)).toEqual(["一", "二"]);
    expect(JSON.parse(await readFile(file, "utf8")).events.length).toBeGreaterThan(2);
    const template = await boards.export(board.board.id, true);
    const imported = await boards.import(template);
    expect(imported.columns[1]!.items.map((item) => item.live.title)).toEqual(["一", "二"]);
  });
  it("projects live rules, prioritizes approvals, hides internal sessions and materializes overrides", async () => {
    const { service: boards } = await service();
    const board = await boards.create({ name: "状态", template: "status" });
    await boards.setLive([
      {
        entityKind: "task",
        entityId: "task:1",
        title: "审批",
        taskState: "running",
        sessionState: "waiting_for_permission",
        updatedAt: new Date().toISOString(),
        cwd: "/repo",
        provider: "codex",
        source: "local",
      },
      {
        entityKind: "session",
        entityId: "router:1",
        title: "内部",
        sessionState: "thinking",
        updatedAt: new Date().toISOString(),
        source: "router",
      },
    ]);
    let view = await boards.get(board.board.id);
    expect(view.columns[0]!.items).toHaveLength(1);
    expect(view.columns[1]!.items).toHaveLength(0);
    const virtual = view.columns[0]!.items[0]!;
    await boards.mutate({
      op: "item.move",
      boardId: board.board.id,
      itemIds: [virtual.id],
      toColumnId: view.columns[2]!.id,
    });
    view = await boards.get(board.board.id);
    expect(view.columns[0]!.items).toHaveLength(0);
    expect(view.columns[2]!.items[0]!.manualOverride).toBe(true);
    expect((await boards.get(board.board.id, { provider: "other" })).summary.totalItems).toBe(0);
  });
  it("rejects invalid bulk moves atomically and protects the last active board", async () => {
    const { service: boards } = await service();
    const board = await boards.create({ name: "唯一", template: "blank" });
    const before = await boards.get(board.board.id);
    await expect(
      boards.mutate({
        op: "item.move",
        boardId: board.board.id,
        itemIds: ["missing"],
        toColumnId: board.columns[1]!.id,
      }),
    ).rejects.toThrow();
    expect((await boards.get(board.board.id)).board.revision).toBe(before.board.revision);
    await expect(
      boards.mutate({
        op: "board.archive",
        boardId: board.board.id,
        archived: true,
      }),
    ).rejects.toThrow("LAST_BOARD_PROTECTED");
    await expect(
      boards.import({
        version: 1,
        name: "错误",
        columns: [{ name: "列", rule: { maxItems: -1 } }],
      }),
    ).rejects.toThrow();
  });
  it("executes explicitly confirmed drop actions once and persists failed intents", async () => {
    const { service: boards, file } = await service();
    const execute = vi.fn(async () => {});
    boards.setDropExecutor(execute);
    const board = await boards.create({ name: "动作", template: "blank" });
    await boards.setLive([
      {
        entityKind: "session",
        entityId: "a",
        title: "会话",
        sessionState: "idle",
        updatedAt: new Date().toISOString(),
      },
    ]);
    await boards.mutate({
      op: "column.update",
      boardId: board.board.id,
      columnId: board.columns[1]!.id,
      patch: { onDropAction: "archive_session" },
    });
    await boards.mutate({
      op: "item.add",
      boardId: board.board.id,
      columnId: board.columns[0]!.id,
      entityKind: "session",
      entityId: "a",
    });
    const item = (await boards.get(board.board.id)).columns[0]!.items[0]!;
    const input = {
      op: "item.move" as const,
      boardId: board.board.id,
      itemIds: [item.id],
      toColumnId: board.columns[1]!.id,
      applyAction: true,
      clientMutationId: "drop1",
    };
    await boards.mutate(input);
    await boards.mutate(input);
    expect(execute).toHaveBeenCalledOnce();
    expect(JSON.parse(await readFile(file, "utf8")).dropActions[0].status).toBe("done");
    execute.mockRejectedValueOnce(new Error("retry later"));
    await boards.mutate({ ...input, clientMutationId: "drop2" });
    const restored = new BoardsService(file);
    restored.setDropExecutor(execute);
    await restored.drainDropActions();
    expect(execute).toHaveBeenCalledTimes(3);
  });
});
