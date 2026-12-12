import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

const id = z.string().min(1);
export const boardEntityKind = z.enum(["task", "session", "note"]);
export const boardActor = z.enum(["web", "cli", "kitten", "rule", "system"]);
export const boardRule = z
  .object({
    entityKinds: z.array(z.enum(["task", "session"])).optional(),
    taskStates: z.array(z.enum(["running", "review", "needs_user", "closed", "plan"])).optional(),
    sessionStates: z.array(id).optional(),
    agentIds: z.array(id).optional(),
    providers: z.array(id).optional(),
    cwdContains: z.string().optional(),
    source: z.string().optional(),
    includeArchived: z.boolean().optional(),
    updatedWithinHours: z.number().finite().nonnegative().optional(),
    maxItems: z.number().finite().nonnegative().optional(),
  })
  .strict();
export const boardFilter = z
  .object({
    agentId: z.string().optional(),
    provider: z.string().optional(),
    state: z.string().optional(),
    source: z.string().optional(),
    cwd: z.string().optional(),
    query: z.string().optional(),
    onlyPinned: z.boolean().optional(),
    showClosed: z.boolean().optional(),
  })
  .strict();
export const columnSpec = z.object({
  name: id,
  color: z.enum(["zinc", "blue", "amber", "orange", "emerald", "sky", "red"]).default("zinc"),
  collapsed: z.boolean().default(false),
  wipLimit: z.number().int().positive().nullable().optional(),
  rule: boardRule.nullable().optional(),
  onDropAction: z.enum(["none", "start_plan", "archive_session", "prompt_kitten"]).default("none"),
});
export const boardRecord = z.object({
  id,
  name: id,
  description: z.string(),
  icon: z.string().nullable().optional(),
  isDefault: z.boolean(),
  viewMode: z.enum(["lanes", "grid"]),
  density: z.enum(["compact", "comfortable"]),
  filter: boardFilter,
  revision: z.number().int(),
  createdAt: id,
  updatedAt: id,
  archivedAt: z.string().nullable().optional(),
});
export const boardColumn = columnSpec.extend({
  id,
  boardId: id,
  position: z.number().finite(),
  createdAt: id,
  updatedAt: id,
});
export const boardItem = z.object({
  id,
  boardId: id,
  columnId: id,
  entityKind: boardEntityKind,
  entityId: id,
  title: z.string().optional(),
  position: z.number().finite(),
  pinned: z.boolean(),
  manualOverride: z.boolean(),
  tags: z.array(z.string()),
  userNote: z.string().nullable().optional(),
  kittenNote: z.string().nullable().optional(),
  kittenNoteAt: z.string().nullable().optional(),
  addedBy: boardActor,
  createdAt: id,
  updatedAt: id,
});
export const boardLive = z.object({
  entityKind: boardEntityKind,
  entityId: id,
  title: z.string(),
  stageTitle: z.string().optional(),
  originalTitle: z.string().optional(),
  visualState: z.string().optional(),
  taskState: z.enum(["running", "review", "needs_user", "closed"]).optional(),
  plan: z.boolean().optional(),
  sessionId: z.string().optional(),
  sessionState: z.string().optional(),
  agentId: z.string().optional(),
  provider: z.string().optional(),
  model: z.string().nullable().optional(),
  cwd: z.string().optional(),
  source: z.string().nullable().optional(),
  activity: z.string().optional(),
  archived: z.boolean().optional(),
  closedAt: z.string().optional(),
  lastMessageAt: z.string().optional(),
  updatedAt: id,
  totalTokens: z.number().optional(),
  pendingPermissionTitle: z.string().optional(),
  waitingSince: z.string().optional(),
  waitingForMs: z.number().optional(),
  stale: z.boolean().optional(),
  adopted: z.boolean().optional(),
  outcome: z.enum(["accepted", "cancelled"]).optional(),
  latestReviewNote: z.string().optional(),
  doneWhenTotal: z.number().optional(),
  doneWhenMet: z.number().optional(),
});
export const hydratedItem = boardItem.extend({
  virtual: z.boolean().optional(),
  live: boardLive,
});
export const hydratedBoard = z.object({
  board: boardRecord,
  columns: z.array(boardColumn.extend({ items: z.array(hydratedItem) })),
  summary: z.object({
    totalItems: z.number(),
    running: z.number(),
    needsAttention: z.number(),
    review: z.number(),
    done: z.number(),
  }),
});
export const boardEvent = z.object({
  seq: z.number().int(),
  boardId: id,
  eventType: z.enum(["board.mutated", "task.updated", "kitten.state"]),
  actor: boardActor,
  clientMutationId: z.string().optional(),
  payload: z.record(z.string(), z.unknown()),
  createdAt: id,
});
export const boardTemplate = z.object({
  version: z.literal(1),
  name: id,
  description: z.string().optional(),
  icon: z.string().nullable().optional(),
  viewMode: z.enum(["lanes", "grid"]).default("lanes"),
  density: z.enum(["compact", "comfortable"]).default("compact"),
  filter: boardFilter.optional(),
  columns: z.array(columnSpec).min(1),
  items: z
    .array(
      z.object({
        columnName: id,
        entityKind: boardEntityKind,
        entityId: id,
        title: z.string().optional(),
        pinned: z.boolean().optional(),
        tags: z.array(z.string()).optional(),
        userNote: z.string().nullable().optional(),
      }),
    )
    .optional(),
});
const mutationBase = z.object({
  boardId: id,
  expectedRevision: z.number().int().optional(),
  actor: boardActor.default("web"),
  clientMutationId: z.string().optional(),
});
export const boardMutation = z.discriminatedUnion("op", [
  mutationBase.extend({
    op: z.literal("board.update"),
    patch: boardRecord
      .pick({
        name: true,
        description: true,
        icon: true,
        viewMode: true,
        density: true,
        filter: true,
      })
      .partial(),
  }),
  mutationBase.extend({ op: z.literal("board.select") }),
  mutationBase.extend({
    op: z.literal("board.archive"),
    archived: z.boolean(),
  }),
  mutationBase.extend({ op: z.literal("board.delete") }),
  mutationBase.extend({
    op: z.literal("column.add"),
    column: columnSpec,
    beforeColumnId: id.optional(),
  }),
  mutationBase.extend({
    op: z.literal("column.update"),
    columnId: id,
    patch: columnSpec.partial(),
  }),
  mutationBase.extend({
    op: z.literal("column.move"),
    columnId: id,
    beforeColumnId: id.optional(),
  }),
  mutationBase.extend({
    op: z.literal("column.delete"),
    columnId: id,
    moveToColumnId: id.optional(),
  }),
  mutationBase.extend({
    op: z.literal("item.add"),
    columnId: id,
    entityKind: boardEntityKind,
    entityId: id.optional(),
    title: z.string().optional(),
    pinned: z.boolean().optional(),
    tags: z.array(z.string()).optional(),
    userNote: z.string().optional(),
    placement: z.enum(["top", "bottom"]).optional(),
  }),
  mutationBase.extend({
    op: z.literal("item.update"),
    itemId: id,
    patch: boardItem
      .pick({
        pinned: true,
        manualOverride: true,
        tags: true,
        userNote: true,
        kittenNote: true,
      })
      .partial(),
    addTags: z.array(z.string()).optional(),
    removeTags: z.array(z.string()).optional(),
  }),
  mutationBase.extend({
    op: z.literal("item.move"),
    itemIds: z.array(id).min(1),
    toColumnId: id,
    beforeItemId: id.optional(),
    afterItemId: id.optional(),
    placement: z.enum(["top", "bottom"]).optional(),
    pin: z.boolean().optional(),
    applyAction: z.boolean().optional(),
  }),
  mutationBase.extend({
    op: z.literal("item.remove"),
    itemIds: z.array(id).min(1),
  }),
]);
export const boardCreate = z.object({
  name: id,
  description: z.string().optional(),
  template: z.enum(["status", "blank", "project"]).default("status"),
  cwds: z.array(z.string()).optional(),
  isDefault: z.boolean().optional(),
});
export const boardsList = defineRpc({
  name: "boards.list",
  input: z.object({ includeArchived: z.boolean().optional() }),
  output: z.array(boardRecord),
});
export const boardsGet = defineRpc({
  name: "boards.get",
  input: z.object({ boardId: id.optional(), filter: boardFilter.optional() }),
  output: hydratedBoard,
});
export const boardsCreate = defineRpc({
  name: "boards.create",
  input: boardCreate,
  output: hydratedBoard,
});
export const boardsMutate = defineRpc({
  name: "boards.mutate",
  input: boardMutation,
  output: z.object({
    board: hydratedBoard.nullable(),
    warnings: z.array(z.string()),
  }),
});
export const boardsExport = defineRpc({
  name: "boards.export",
  input: z.object({ boardId: id, includeItems: z.boolean().default(false) }),
  output: boardTemplate,
});
export const boardsImport = defineRpc({
  name: "boards.import",
  input: z.object({
    template: boardTemplate,
    nameOverride: id.optional(),
    isDefault: z.boolean().optional(),
  }),
  output: hydratedBoard,
});
export const boardsAsk = defineRpc({
  name: "boards.ask",
  input: z.object({
    boardId: id,
    agentId: id,
    itemIds: z.array(id).default([]),
    prompt: id,
  }),
  output: z.object({ dispatched: z.boolean() }),
});
export const boardsWatch = defineSubscription({
  name: "boards.watch",
  input: z.object({
    boardId: id.optional(),
    afterSeq: z.number().int().nonnegative().default(0),
  }),
  event: z.object({
    events: z.array(boardEvent),
    board: hydratedBoard.nullable(),
  }),
});
export type BoardMutation = z.input<typeof boardMutation>;
export type BoardLive = z.infer<typeof boardLive>;
export type BoardRule = z.infer<typeof boardRule>;
export type BoardFilter = z.infer<typeof boardFilter>;
export type BoardItem = z.infer<typeof boardItem>;
export type HydratedBoard = z.infer<typeof hydratedBoard>;
export type BoardTemplate = z.infer<typeof boardTemplate>;
