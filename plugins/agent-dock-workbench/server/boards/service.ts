import { randomUUID } from "node:crypto";
import { z } from "zod";
import { DurableStore } from "../store.js";
import {
  boardColumn,
  boardCreate,
  boardEvent,
  boardItem,
  boardLive,
  boardMutation,
  boardRecord,
  boardTemplate,
  type BoardFilter,
  type BoardItem,
  type BoardLive,
  type BoardMutation,
  type HydratedBoard,
} from "../../shared/boards.js";
import { activityTime, matchesRule, templateColumns, visualState } from "./rules.js";

const dropAction = z.object({
  id: z.string(),
  boardId: z.string(),
  action: z.enum(["start_plan", "archive_session"]),
  item: boardItem,
  status: z.enum(["pending", "done"]),
  error: z.string().optional(),
});
const stateSchema = z.object({
  boards: z.array(boardRecord),
  columns: z.array(boardColumn),
  items: z.array(boardItem),
  events: z.array(boardEvent),
  dropActions: z.array(dropAction).default([]),
});
type State = z.infer<typeof stateSchema>;
const stamp = () => new Date().toISOString();
const key = (live: Pick<BoardLive, "entityKind" | "entityId">) =>
  `${live.entityKind}:${live.entityId}`;
const fail = (code: string): never => {
  throw new Error(code);
};
const tags = (values: string[]) => [
  ...new Set(values.map((value) => value.trim()).filter(Boolean)),
];

interface MutationContext {
  state: State;
  input: z.output<typeof boardMutation>;
  warnings: string[];
  board: State["boards"][number];
  now: string;
  columns: State["columns"];
  column: (id: string) => State["columns"][number];
  view: HydratedBoard;
  materialize: (id: string) => BoardItem;
}

export class BoardsService {
  private readonly store: DurableStore<State>;
  private live: BoardLive[] = [];
  private readonly listeners = new Set<() => void>();
  private dropExecutor?: (
    action: "start_plan" | "archive_session",
    item: BoardItem,
  ) => Promise<void>;
  private draining?: Promise<string[]>;
  private initializing?: Promise<void>;
  constructor(file: string) {
    this.store = new DurableStore(file, stateSchema, () => ({
      boards: [],
      columns: [],
      items: [],
      events: [],
      dropActions: [],
    }));
  }
  setDropExecutor(
    executor: (action: "start_plan" | "archive_session", item: BoardItem) => Promise<void>,
  ) {
    this.dropExecutor = executor;
  }
  drainDropActions(): Promise<string[]> {
    if (this.draining) return this.draining;
    this.draining = (async () => {
      const warnings: string[] = [];
      for (const intent of (await this.store.read()).dropActions.filter(
        (action) => action.status === "pending",
      )) {
        try {
          if (!this.dropExecutor) throw new Error("落列动作尚未连接原生执行器");
          await this.dropExecutor(intent.action, intent.item);
          await this.store.update((state) => {
            const current = state.dropActions.find((action) => action.id === intent.id)!;
            current.status = "done";
            current.error = undefined;
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : "落列动作失败";
          warnings.push(message);
          await this.store.update((state) => {
            state.dropActions.find((action) => action.id === intent.id)!.error = message;
          });
        }
      }
      return warnings;
    })().finally(() => {
      this.draining = undefined;
    });
    return this.draining;
  }
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private changed() {
    for (const listener of this.listeners) listener();
  }
  async setLive(values: BoardLive[]) {
    const live = values.map((value) => boardLive.parse(value));
    if (JSON.stringify(this.live) === JSON.stringify(live)) return;
    this.live = live;
    await this.store.update((state) => {
      for (const board of state.boards)
        state.events.push({
          seq: (state.events.at(-1)?.seq ?? 0) + 1,
          boardId: board.id,
          eventType: "task.updated",
          actor: "system",
          payload: { entityIds: live.map((item) => item.entityId) },
          createdAt: stamp(),
        });
    });
    this.changed();
  }
  async kittenState(boardId: string, payload: Record<string, unknown>) {
    await this.store.update((state) => {
      state.events.push({
        seq: (state.events.at(-1)?.seq ?? 0) + 1,
        boardId,
        eventType: "kitten.state",
        actor: "kitten",
        payload,
        createdAt: stamp(),
      });
    });
    this.changed();
  }
  async list(includeArchived = false): Promise<z.infer<typeof boardRecord>[]> {
    const state = await this.store.read();
    if (!state.boards.length) {
      this.initializing ??= this.create({
        name: "运行状态",
        template: "status",
        isDefault: true,
      })
        .then(() => {
          return undefined;
        })
        .finally(() => {
          this.initializing = undefined;
        });
      await this.initializing;
      return this.list(includeArchived);
    }
    return state.boards.filter((board) => includeArchived || !board.archivedAt);
  }
  async create(raw: z.input<typeof boardCreate>): Promise<HydratedBoard> {
    const input = boardCreate.parse(raw);
    const id = randomUUID();
    await this.store.update((state) => {
      const now = stamp();
      const isDefault = input.isDefault || !state.boards.some((board) => !board.archivedAt);
      if (isDefault)
        state.boards.forEach((board) => {
          board.isDefault = false;
        });
      state.boards.push({
        id,
        name: input.name.trim().slice(0, 48) || fail("INVALID_NAME"),
        description: (input.description ?? "").slice(0, 200),
        isDefault,
        viewMode: "lanes",
        density: "compact",
        filter: {},
        revision: 0,
        createdAt: now,
        updatedAt: now,
      });
      state.columns.push(
        ...templateColumns(input.template, input.cwds).map((spec, position) =>
          Object.assign({}, spec, {
            id: randomUUID(),
            boardId: id,
            position,
            createdAt: now,
            updatedAt: now,
          }),
        ),
      );
      this.event(state, id, "board.created");
    });
    this.changed();
    return this.get(id);
  }
  private event(
    state: State,
    id: string,
    op: string,
    actor: z.infer<typeof boardEvent>["actor"] = "web",
    clientMutationId?: string,
  ) {
    const board = state.boards.find((candidateBoard) => candidateBoard.id === id)!;
    board.revision++;
    board.updatedAt = stamp();
    state.events.push({
      seq: (state.events.at(-1)?.seq ?? 0) + 1,
      boardId: id,
      eventType: "board.mutated",
      actor,
      clientMutationId,
      payload: { op, revision: board.revision },
      createdAt: board.updatedAt,
    });
  }
  async events(afterSeq = 0, boardId?: string) {
    return (await this.store.read()).events.filter(
      (event) => event.seq > afterSeq && (!boardId || event.boardId === boardId),
    );
  }
  async get(boardId?: string, filter?: BoardFilter): Promise<HydratedBoard> {
    if (!(await this.store.read()).boards.length) await this.list();
    return this.hydrate(await this.store.read(), boardId, filter);
  }
  private hydrate(state: State, boardId?: string, extra?: BoardFilter): HydratedBoard {
    const board =
      state.boards.find((candidateBoard) =>
        boardId
          ? candidateBoard.id === boardId
          : candidateBoard.isDefault && !candidateBoard.archivedAt,
      ) ??
      (boardId ? undefined : state.boards.find((candidateBoard) => !candidateBoard.archivedAt));
    if (!board) return fail("BOARD_NOT_FOUND");
    const filter = { ...board.filter, ...extra };
    const columns = state.columns
      .filter((col) => col.boardId === board.id)
      .sort((a, b) => a.position - b.position)
      .map((col) =>
        Object.assign({}, col, {
          items: [] as HydratedBoard["columns"][number]["items"],
        }),
      );
    const candidates = this.live
      .filter(
        (live) =>
          !(
            live.entityKind === "session" &&
            /^(lark-avatar|router|delegated)/.test(live.source ?? "")
          ),
      )
      .sort((a, b) => activityTime(b) - activityTime(a) || key(a).localeCompare(key(b)));
    const byKey = new Map(this.live.map((live) => [key(live), live]));
    const occupied = new Set<string>();
    const push = (
      col: (typeof columns)[number],
      item: BoardItem,
      live: BoardLive,
      virtual = false,
    ) => {
      const digest = {
        ...live,
        visualState: live.visualState ?? visualState(live),
      };
      if (
        (filter.agentId && digest.agentId !== filter.agentId) ||
        (filter.provider && digest.provider !== filter.provider) ||
        (filter.source && digest.source !== filter.source) ||
        (filter.state && digest.visualState !== filter.state)
      )
        return;
      if (
        (filter.cwd && !digest.cwd?.toLowerCase().includes(filter.cwd.toLowerCase())) ||
        (filter.onlyPinned && !item.pinned) ||
        (filter.showClosed === false && digest.taskState === "closed")
      )
        return;
      if (
        filter.query &&
        ![digest.title, digest.stageTitle, item.userNote, item.kittenNote, ...item.tags]
          .join(" ")
          .toLowerCase()
          .includes(filter.query.toLowerCase())
      )
        return;
      col.items.push({ ...item, virtual, live: digest });
    };
    for (const item of state.items.filter((candidateItem) => candidateItem.boardId === board.id)) {
      const live = byKey.get(key(item)) ?? {
        entityKind: item.entityKind,
        entityId: item.entityId,
        title: item.title ?? item.userNote ?? item.entityId,
        updatedAt: item.updatedAt,
      };
      const col =
        item.manualOverride || item.entityKind === "note"
          ? columns.find((candidateColumn) => candidateColumn.id === item.columnId)
          : (columns.find(
              (candidateColumn) => candidateColumn.rule && matchesRule(candidateColumn.rule, live),
            ) ?? columns.find((candidateColumn) => candidateColumn.id === item.columnId));
      occupied.add(key(item));
      if (col) push(col, item, live);
    }
    const representedSessions = new Set(
      candidates
        .filter((live) => live.entityKind === "task")
        .map((live) => live.sessionId)
        .filter(Boolean),
    );
    for (const live of candidates) {
      if (
        occupied.has(key(live)) ||
        (live.entityKind === "session" && representedSessions.has(live.entityId))
      )
        continue;
      const col = columns.find(
        (candidateColumn) => candidateColumn.rule && matchesRule(candidateColumn.rule, live),
      );
      if (
        !col ||
        (col.rule?.maxItems && col.items.filter((item) => item.virtual).length >= col.rule.maxItems)
      )
        continue;
      occupied.add(key(live));
      push(
        col,
        {
          id: `virt:${board.id}:${key(live)}`,
          boardId: board.id,
          columnId: col.id,
          entityKind: live.entityKind,
          entityId: live.entityId,
          position: 1_000_000 + col.items.length,
          pinned: false,
          manualOverride: false,
          tags: [],
          addedBy: "rule",
          createdAt: live.updatedAt,
          updatedAt: live.updatedAt,
        },
        live,
        true,
      );
    }
    columns.forEach((col) =>
      col.items.sort(
        (a, b) =>
          Number(b.pinned) - Number(a.pinned) ||
          a.position - b.position ||
          a.id.localeCompare(b.id),
      ),
    );
    const items = columns.flatMap((col) => col.items);
    return {
      board,
      columns,
      summary: {
        totalItems: items.length,
        running: items.filter((item) => ["running", "thinking"].includes(item.live.visualState!))
          .length,
        needsAttention: items.filter((item) =>
          ["needs_user", "waiting_approval", "plan", "failed"].includes(item.live.visualState!),
        ).length,
        review: items.filter((item) => item.live.visualState === "review").length,
        done: items.filter((item) => item.live.visualState === "done").length,
      },
    };
  }

  private mutateBoard(context: MutationContext) {
    const { state, input, board, now } = context;
    switch (input.op) {
      case "board.update":
        Object.assign(board, input.patch);
        if (!board.name.trim()) fail("INVALID_NAME");
        break;
      case "board.select":
        if (board.archivedAt) fail("BOARD_ARCHIVED");
        state.boards.forEach((other) => {
          other.isDefault = other.id === board.id;
        });
        break;
      case "board.archive":
      case "board.delete": {
        const archived = input.op === "board.delete" || input.archived;
        if (
          archived &&
          !board.archivedAt &&
          state.boards.filter((other) => !other.archivedAt).length === 1
        )
          fail("LAST_BOARD_PROTECTED");
        board.archivedAt = archived ? now : null;
        if (archived && board.isDefault) {
          board.isDefault = false;
          const next = state.boards.find((other) => !other.archivedAt);
          if (next) next.isDefault = true;
        }
        break;
      }
    }
  }
  private mutateColumn(context: MutationContext) {
    const { state, input, board, now, columns, column } = context;
    switch (input.op) {
      case "column.add": {
        const index = input.beforeColumnId
          ? columns.indexOf(column(input.beforeColumnId))
          : columns.length;
        const col = {
          ...input.column,
          id: randomUUID(),
          boardId: board.id,
          position: index,
          createdAt: now,
          updatedAt: now,
        };
        state.columns.push(col);
        columns.splice(index, 0, col);
        columns.forEach((candidateColumn, position) => {
          candidateColumn.position = position;
        });
        break;
      }
      case "column.update":
        Object.assign(column(input.columnId), input.patch, {
          updatedAt: now,
        });
        break;
      case "column.move": {
        const moved = column(input.columnId);
        const ordered = columns.filter((col) => col !== moved);
        const index = input.beforeColumnId
          ? ordered.indexOf(column(input.beforeColumnId))
          : ordered.length;
        if (index < 0) fail("INVALID_NEIGHBOR");
        ordered.splice(index, 0, moved);
        ordered.forEach((col, position) => {
          col.position = position;
        });
        break;
      }
      case "column.delete": {
        column(input.columnId);
        if (columns.length <= 1) fail("LAST_COLUMN_PROTECTED");
        const items = state.items.filter((item) => item.columnId === input.columnId);
        if (items.length && !input.moveToColumnId) fail("COLUMN_NOT_EMPTY");
        if (input.moveToColumnId) {
          if (input.moveToColumnId === input.columnId) fail("INVALID_TARGET");
          column(input.moveToColumnId);
          items.forEach((item) => {
            item.columnId = input.moveToColumnId!;
          });
        }
        state.columns = state.columns.filter((col) => col.id !== input.columnId);
        break;
      }
    }
  }
  private mutateItem(context: MutationContext) {
    const { state, input, board, now, column, view, materialize } = context;
    switch (input.op) {
      case "item.add": {
        column(input.columnId);
        const entityId =
          input.entityId ??
          (input.entityKind === "note" ? randomUUID() : fail("ENTITY_ID_REQUIRED"));
        const live = this.live.find(
          (candidateLive) =>
            candidateLive.entityId === entityId && candidateLive.entityKind === input.entityKind,
        );
        if (input.entityKind !== "note" && !live) fail("ENTITY_NOT_FOUND");
        const existing = state.items.find(
          (item) =>
            item.boardId === board.id &&
            item.entityId === entityId &&
            item.entityKind === input.entityKind,
        );
        if (existing) {
          existing.columnId = input.columnId;
          break;
        }
        const items = view.columns.find((col) => col.id === input.columnId)!.items;
        const position =
          input.placement === "top"
            ? (items[0]?.position ?? 0) - 1
            : (items.at(-1)?.position ?? -1) + 1;
        state.items.push({
          id: randomUUID(),
          boardId: board.id,
          columnId: input.columnId,
          entityKind: input.entityKind,
          entityId,
          title: input.title,
          position,
          pinned: input.pinned ?? false,
          manualOverride: true,
          tags: tags(input.tags ?? []),
          userNote: input.userNote,
          addedBy: input.actor,
          createdAt: now,
          updatedAt: now,
        });
        break;
      }
      case "item.update": {
        const item = materialize(input.itemId);
        Object.assign(item, input.patch, { updatedAt: now });
        item.tags = tags([...(input.patch.tags ?? item.tags), ...(input.addTags ?? [])]).filter(
          (tag) => !input.removeTags?.includes(tag),
        );
        if (input.patch.kittenNote !== undefined)
          item.kittenNoteAt = input.patch.kittenNote ? now : null;
        break;
      }
      case "item.remove":
        state.items = state.items.filter(
          (item) => item.boardId !== board.id || !input.itemIds.includes(item.id),
        );
        break;
    }
  }
  private moveItems(context: MutationContext, input: Extract<BoardMutation, { op: "item.move" }>) {
    const { state, warnings, board, now, column, view, materialize } = context;

    const target = column(input.toColumnId);
    const ids = [...new Set(input.itemIds)];
    const moved = ids.map(materialize);
    const ordered = view.columns
      .find((col) => col.id === target.id)!
      .items.filter(
        (item) => !ids.includes(item.id) && !moved.some((saved) => key(saved) === key(item)),
      )
      .map((item) =>
        item.virtual ? materialize(item.id) : state.items.find((saved) => saved.id === item.id)!,
      );
    let index = input.placement === "top" ? 0 : ordered.length;
    if (input.beforeItemId) {
      index = ordered.findIndex(
        (item) =>
          item.id === input.beforeItemId ||
          view.columns
            .flatMap((col) => col.items)
            .some((virtual) => virtual.id === input.beforeItemId && key(virtual) === key(item)),
      );
      if (index < 0) fail("INVALID_NEIGHBOR");
    }
    if (input.afterItemId) {
      index = ordered.findIndex(
        (item) =>
          item.id === input.afterItemId ||
          view.columns
            .flatMap((col) => col.items)
            .some((virtual) => virtual.id === input.afterItemId && key(virtual) === key(item)),
      );
      if (index < 0) fail("INVALID_NEIGHBOR");
      index++;
    }
    moved.forEach((item) => {
      item.columnId = target.id;
      item.updatedAt = now;
      const live = this.live.find((candidateLive) => key(candidateLive) === key(item));
      item.manualOverride = !target.rule || !live || !matchesRule(target.rule, live);
      if (input.pin !== undefined) item.pinned = input.pin;
    });
    ordered.splice(index, 0, ...moved);
    ordered.forEach((item, position) => {
      item.position = position;
    });
    if (target.onDropAction !== "none") {
      if (target.onDropAction === "prompt_kitten")
        warnings.push("prompt_kitten 上游仅声明，未实现落列动作；请使用看板指令。");
      else if (!input.applyAction)
        warnings.push(`落列动作 ${target.onDropAction} 需要显式执行确认。`);
      else
        for (const item of moved)
          state.dropActions.push({
            id: randomUUID(),
            boardId: board.id,
            item: structuredClone(item),
            action: target.onDropAction,
            status: "pending",
          });
    }
  }
  async mutate(raw: BoardMutation): Promise<{ board: HydratedBoard | null; warnings: string[] }> {
    const input = boardMutation.parse(raw);
    const warnings: string[] = [];
    await this.store.update((state) => {
      const board =
        state.boards.find((candidateBoard) => candidateBoard.id === input.boardId) ??
        fail("BOARD_NOT_FOUND");
      if (
        input.clientMutationId &&
        state.events.some(
          (event) =>
            event.boardId === board.id && event.clientMutationId === input.clientMutationId,
        )
      )
        return;
      if (input.expectedRevision !== undefined && input.expectedRevision !== board.revision)
        fail("REVISION_CONFLICT");
      const now = stamp();
      const columns = state.columns
        .filter((col) => col.boardId === board.id)
        .sort((a, b) => a.position - b.position);
      const column = (id: string) =>
        columns.find((col) => col.id === id) ?? fail("COLUMN_NOT_FOUND");
      const view = this.hydrate(state, board.id, {
        query: "",
        onlyPinned: false,
        showClosed: true,
        agentId: "",
        provider: "",
        source: "",
        state: "",
        cwd: "",
      });
      const materialize = (id: string): BoardItem => {
        const existing = state.items.find((item) => item.id === id && item.boardId === board.id);
        if (existing) return existing;
        const virtual =
          view.columns.flatMap((col) => col.items).find((item) => item.id === id) ??
          fail("ITEM_NOT_FOUND");
        const { live: _live, virtual: _virtual, ...record } = virtual;
        const saved = {
          ...record,
          id: randomUUID(),
          addedBy: input.actor,
          createdAt: now,
        };
        state.items.push(saved);
        return saved;
      };
      const context = { state, input, warnings, board, now, columns, column, view, materialize };
      if (input.op.startsWith("board.")) this.mutateBoard(context);
      else if (input.op.startsWith("column.")) this.mutateColumn(context);
      else if (input.op === "item.move") this.moveItems(context, input);
      else this.mutateItem(context);
      this.event(state, board.id, input.op, input.actor, input.clientMutationId);
      if (input.op === "board.delete") {
        state.boards = state.boards.filter((other) => other !== board);
        state.columns = state.columns.filter((col) => col.boardId !== board.id);
        state.items = state.items.filter((item) => item.boardId !== board.id);
      }
    });
    warnings.push(...(await this.drainDropActions()));
    this.changed();
    return {
      board: input.op === "board.delete" ? null : await this.get(input.boardId),
      warnings,
    };
  }
  async export(boardId: string, includeItems = false) {
    const { board, columns } = await this.get(boardId);
    return boardTemplate.parse({
      version: 1,
      name: board.name,
      description: board.description,
      icon: board.icon,
      viewMode: board.viewMode,
      density: board.density,
      filter: board.filter,
      columns: columns.map(
        ({
          items: _items,
          id: _id,
          boardId: _boardId,
          position: _position,
          createdAt: _createdAt,
          updatedAt: _updatedAt,
          ...spec
        }) => spec,
      ),
      items: includeItems
        ? columns.flatMap((col) =>
            col.items
              .filter((item) => !item.virtual)
              .map((item) => ({
                columnName: col.name,
                entityKind: item.entityKind,
                entityId: item.entityId,
                title: item.title ?? item.live.title,
                pinned: item.pinned,
                tags: item.tags,
                userNote: item.userNote,
              })),
          )
        : undefined,
    });
  }
  async import(raw: unknown, nameOverride?: string, isDefault = false): Promise<HydratedBoard> {
    const template = boardTemplate.parse(raw);
    const id = randomUUID();
    await this.store.update((state) => {
      const now = stamp();
      if (isDefault)
        state.boards.forEach((board) => {
          board.isDefault = false;
        });
      state.boards.push({
        id,
        name: nameOverride ?? template.name,
        description: template.description ?? "",
        icon: template.icon,
        isDefault: isDefault || !state.boards.length,
        viewMode: template.viewMode,
        density: template.density,
        filter: template.filter ?? {},
        revision: 0,
        createdAt: now,
        updatedAt: now,
      });
      const cols = template.columns.map((spec, position) => ({
        ...spec,
        id: randomUUID(),
        boardId: id,
        position,
        createdAt: now,
        updatedAt: now,
      }));
      state.columns.push(...cols);
      for (const item of template.items ?? []) {
        if (item.entityKind !== "note" && !this.live.some((live) => key(live) === key(item)))
          continue;
        const col =
          cols.find((candidateColumn) => candidateColumn.name === item.columnName) ?? cols[0]!;
        state.items.push({
          ...item,
          id: randomUUID(),
          boardId: id,
          columnId: col.id,
          position: state.items.length,
          pinned: item.pinned ?? false,
          tags: tags(item.tags ?? []),
          manualOverride: true,
          addedBy: "cli",
          createdAt: now,
          updatedAt: now,
        });
      }
      this.event(state, id, "board.imported", "cli");
    });
    this.changed();
    return this.get(id);
  }
}
