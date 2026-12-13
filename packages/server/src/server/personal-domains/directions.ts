import { z } from "zod";
import {
  CreateDirectionSchema,
  UpdateDirectionSchema,
  DirectionSchema,
  CreateGoalSchema,
  UpdateGoalSchema,
  GoalSchema,
  GoalStateSchema,
  DomainIdentity,
  DomainMutation,
  DomainEmpty,
  DomainId,
  DomainEventSchema,
  type DomainPrincipal,
  type Direction,
  type Goal,
  type DirectionProjection,
  type GoalState,
} from "../../../../protocol/src/personal-domains.js";
import type { ReadSql, WriteSql } from "../database/index.js";
import {
  DomainService,
  access,
  parse,
  fail,
  owned,
  version,
  available,
  removeRow,
} from "./core.js";

interface DirectionRow {
  id: string;
  owner_id: string;
  version: number;
  title: string;
  parent_id: string | null;
  manager_id: string | null;
  archived: number;
}
interface GoalRow {
  id: string;
  owner_id: string;
  version: number;
  direction_id: string;
  task_id: string | null;
  agent_id: string | null;
  title: string;
  manager_id: string | null;
  state: GoalState;
  progress: number;
  wait_reason: string | null;
}
function direction(row: DirectionRow): Direction {
  return DirectionSchema.parse({
    id: row.id,
    ownerId: row.owner_id,
    version: row.version,
    title: row.title,
    parentId: row.parent_id,
    managerId: row.manager_id,
    archived: !!row.archived,
  });
}
function goal(row: GoalRow): Goal {
  return GoalSchema.parse({
    id: row.id,
    ownerId: row.owner_id,
    version: row.version,
    directionId: row.direction_id,
    taskId: row.task_id,
    agentId: row.agent_id,
    title: row.title,
    managerId: row.manager_id,
    state: row.state,
    progress: row.progress,
    waitReason: row.wait_reason,
  });
}
export function readDirection(sql: ReadSql, p: DomainPrincipal, id: string): Direction {
  return direction(owned(sql.get<DirectionRow>("SELECT * FROM pd_directions WHERE id = ?", id), p));
}
export function readGoal(sql: ReadSql, p: DomainPrincipal, id: string): Goal {
  return goal(owned(sql.get<GoalRow>("SELECT * FROM pd_goals WHERE id = ?", id), p));
}
function parent(sql: ReadSql, p: DomainPrincipal, id: string, parentId: string | null): void {
  const visited = new Set([id]);
  let next = parentId;
  while (next) {
    if (visited.has(next)) fail("CYCLE");
    visited.add(next);
    const d = readDirection(sql, p, next);
    if (d.archived) fail("IN_USE", "Parent is archived");
    next = d.parentId;
  }
}
function validGoal(g: Goal): Goal {
  if (!g.taskId && !g.agentId) fail("INVALID_INPUT", "Goal needs a task or agent link");
  if ((g.state === "waiting_user" || g.state === "waiting_external") && !g.waitReason?.trim())
    fail("INVALID_INPUT", "Waiting goal needs a reason");
  if (g.state === "completed") return { ...g, progress: 1, waitReason: null };
  if (g.state !== "waiting_user" && g.state !== "waiting_external")
    return { ...g, waitReason: null };
  return g;
}
function saveGoal(sql: WriteSql, g: Goal, expected: number): void {
  const result = sql.run(
    "UPDATE pd_goals SET version=?, direction_id=?, task_id=?, agent_id=?, title=?, manager_id=?, state=?, progress=?, wait_reason=? WHERE id=? AND version=?",
    g.version,
    g.directionId,
    g.taskId,
    g.agentId,
    g.title,
    g.managerId,
    g.state,
    g.progress,
    g.waitReason,
    g.id,
    expected,
  );
  if (result.changes !== 1) fail("CONFLICT");
}

export class DirectionService extends DomainService {
  private event(
    sql: WriteSql,
    p: DomainPrincipal,
    id: string,
    kind: z.infer<typeof DomainEventSchema>["kind"],
    revision: number,
    from: string | null = null,
    to: string | null = null,
  ) {
    sql.run(
      "INSERT INTO pd_events(owner_id,entity_id,kind,version,at,from_manager_id,to_manager_id) VALUES(?,?,?,?,?,?,?)",
      p.ownerId,
      id,
      kind,
      revision,
      this.now(),
      from,
      to,
    );
  }
  create(p: DomainPrincipal, input: unknown): Direction {
    access(p, true);
    const i = parse(CreateDirectionSchema, input);
    return this.database.write((sql) => {
      available(sql, "pd_directions", i.id);
      parent(sql, p, i.id, i.parentId);
      sql.run(
        "INSERT INTO pd_directions VALUES(?,?,?,?,?,?,?)",
        i.id,
        p.ownerId,
        1,
        i.title,
        i.parentId,
        i.managerId,
        +i.archived,
      );
      this.event(sql, p, i.id, "direction.created", 1);
      return readDirection(sql, p, i.id);
    });
  }
  get(p: DomainPrincipal, input: unknown): Direction {
    access(p);
    const i = parse(DomainIdentity, input);
    return this.database.read((sql) => readDirection(sql, p, i.id));
  }
  list(p: DomainPrincipal, input: unknown): Direction[] {
    access(p);
    parse(DomainEmpty, input);
    return this.database.read((sql) =>
      sql
        .all<DirectionRow>("SELECT * FROM pd_directions WHERE owner_id=? ORDER BY id", p.ownerId)
        .map(direction),
    );
  }
  update(p: DomainPrincipal, input: unknown): Direction {
    access(p, true);
    const i = parse(UpdateDirectionSchema, input);
    return this.database.write((sql) => {
      const old = readDirection(sql, p, i.id);
      version(old.version, i.expectedVersion);
      if (i.managerId !== undefined && i.managerId !== old.managerId)
        fail("INVALID_INPUT", "Use succeed for manager handover");
      const d = { ...old, ...i, version: old.version + 1 };
      parent(sql, p, d.id, d.parentId);
      if (
        d.archived &&
        (sql.get("SELECT id FROM pd_directions WHERE parent_id=? AND archived=0", d.id) ||
          sql.get(
            "SELECT id FROM pd_goals WHERE direction_id=? AND state NOT IN ('completed','canceled')",
            d.id,
          ))
      )
        fail("IN_USE");
      if (
        sql.run(
          "UPDATE pd_directions SET title=?,parent_id=?,archived=?,version=? WHERE id=? AND version=?",
          d.title,
          d.parentId,
          +d.archived,
          d.version,
          d.id,
          old.version,
        ).changes !== 1
      )
        fail("CONFLICT");
      this.event(sql, p, d.id, "direction.updated", d.version);
      return readDirection(sql, p, d.id);
    });
  }
  remove(p: DomainPrincipal, input: unknown) {
    access(p, true);
    const i = parse(DomainMutation, input);
    return this.database.write((sql) => {
      const d = readDirection(sql, p, i.id);
      version(d.version, i.expectedVersion);
      if (
        sql.get("SELECT id FROM pd_directions WHERE parent_id=?", d.id) ||
        sql.get("SELECT id FROM pd_goals WHERE direction_id=?", d.id)
      )
        fail("IN_USE");
      removeRow(sql, "pd_directions", d.id, d.version);
      this.event(sql, p, d.id, "direction.removed", d.version + 1);
      return { id: d.id, version: d.version + 1, removed: true };
    });
  }
  succeed(p: DomainPrincipal, input: unknown): Direction {
    access(p, true);
    const i = parse(DomainMutation.extend({ managerId: DomainId.nullable() }), input);
    return this.database.write((sql) => {
      const d = readDirection(sql, p, i.id);
      version(d.version, i.expectedVersion);
      if (d.managerId === i.managerId) return d;
      const active = sql
        .all<GoalRow>(
          "SELECT * FROM pd_goals WHERE direction_id=? AND state NOT IN ('completed','canceled') ORDER BY id",
          d.id,
        )
        .map(goal);
      for (const g of active) {
        if (g.managerId !== d.managerId) continue;
        saveGoal(sql, { ...g, managerId: i.managerId, version: g.version + 1 }, g.version);
        this.event(sql, p, g.id, "goal.handed_over", g.version + 1, d.managerId, i.managerId);
      }
      sql.run(
        "UPDATE pd_directions SET manager_id=?,version=version+1 WHERE id=? AND version=?",
        i.managerId,
        d.id,
        d.version,
      );
      this.event(sql, p, d.id, "direction.succeeded", d.version + 1, d.managerId, i.managerId);
      return readDirection(sql, p, d.id);
    });
  }
  createGoal(p: DomainPrincipal, input: unknown): Goal {
    access(p, true);
    const i = parse(CreateGoalSchema, input);
    return this.database.write((sql) => {
      available(sql, "pd_goals", i.id);
      const d = readDirection(sql, p, i.directionId);
      if (d.archived) fail("IN_USE");
      const { expectedVersion: _expected, ...fields } = i;
      const g = validGoal(GoalSchema.parse({ ...fields, ownerId: p.ownerId, version: 1 }));
      sql.run(
        "INSERT INTO pd_goals VALUES(?,?,?,?,?,?,?,?,?,?,?)",
        g.id,
        p.ownerId,
        1,
        g.directionId,
        g.taskId,
        g.agentId,
        g.title,
        g.managerId,
        g.state,
        g.progress,
        g.waitReason,
      );
      this.event(sql, p, g.id, "goal.created", 1);
      return g;
    });
  }
  getGoal(p: DomainPrincipal, input: unknown): Goal {
    access(p);
    const i = parse(DomainIdentity, input);
    return this.database.read((sql) => readGoal(sql, p, i.id));
  }
  goals(p: DomainPrincipal, input: unknown): Goal[] {
    access(p);
    const i = parse(z.strictObject({ directionId: DomainId.optional() }), input);
    return this.database.read((sql) => {
      if (i.directionId) readDirection(sql, p, i.directionId);
      return sql
        .all<GoalRow>(
          "SELECT * FROM pd_goals WHERE owner_id=? AND (? IS NULL OR direction_id=?) ORDER BY id",
          p.ownerId,
          i.directionId ?? null,
          i.directionId ?? null,
        )
        .map(goal);
    });
  }
  updateGoal(p: DomainPrincipal, input: unknown): Goal {
    access(p, true);
    const i = parse(UpdateGoalSchema, input);
    return this.database.write((sql) => {
      const old = readGoal(sql, p, i.id);
      version(old.version, i.expectedVersion);
      if (readDirection(sql, p, i.directionId ?? old.directionId).archived) fail("IN_USE");
      const { expectedVersion: _expected, ...patch } = i;
      const g = validGoal(GoalSchema.parse({ ...old, ...patch, version: old.version + 1 }));
      saveGoal(sql, g, old.version);
      this.event(sql, p, g.id, "goal.updated", g.version);
      if (g.managerId !== old.managerId)
        this.event(sql, p, g.id, "goal.handed_over", g.version, old.managerId, g.managerId);
      return g;
    });
  }
  removeGoal(p: DomainPrincipal, input: unknown) {
    access(p, true);
    const i = parse(DomainMutation, input);
    return this.database.write((sql) => {
      const g = readGoal(sql, p, i.id);
      version(g.version, i.expectedVersion);
      removeRow(sql, "pd_goals", g.id, g.version);
      this.event(sql, p, g.id, "goal.removed", g.version + 1);
      return { id: g.id, version: g.version + 1, removed: true };
    });
  }
  tree(p: DomainPrincipal, input: unknown): DirectionProjection[] {
    access(p);
    parse(DomainEmpty, input);
    return this.database.read((sql) => {
      const ds = sql
        .all<DirectionRow>("SELECT * FROM pd_directions WHERE owner_id=? ORDER BY id", p.ownerId)
        .map(direction);
      const gs = sql
        .all<GoalRow>("SELECT * FROM pd_goals WHERE owner_id=? ORDER BY id", p.ownerId)
        .map(goal);
      const build = (d: Direction): DirectionProjection => {
        const own = gs.filter((g) => g.directionId === d.id);
        const children = ds.filter((child) => child.parentId === d.id).map(build);
        const descendants = [...own, ...children.flatMap((child) => allGoals(child))];
        const counts = Object.fromEntries(
          GoalStateSchema.options.map((state) => [
            state,
            descendants.filter((g) => g.state === state).length,
          ]),
        ) as Record<GoalState, number>;
        const active = descendants.filter((g) => g.state !== "canceled");
        return {
          ...d,
          goals: own,
          children,
          counts,
          progress: active.length
            ? active.reduce((sum, g) => sum + g.progress, 0) / active.length
            : 0,
        };
      };
      return ds.filter((d) => d.parentId === null).map(build);
    });
  }
  events(p: DomainPrincipal, input: unknown) {
    access(p);
    const i = parse(
      z.strictObject({
        afterSequence: z.number().int().nonnegative().default(0),
        limit: z.number().int().min(1).max(500).default(100),
      }),
      input,
    );
    return this.database.read((sql) =>
      sql
        .all<{
          sequence: number;
          owner_id: string;
          entity_id: string;
          kind: string;
          version: number;
          at: string;
          from_manager_id: string | null;
          to_manager_id: string | null;
        }>(
          "SELECT * FROM pd_events WHERE owner_id=? AND sequence>? ORDER BY sequence LIMIT ?",
          p.ownerId,
          i.afterSequence,
          i.limit,
        )
        .map((r) =>
          DomainEventSchema.parse({
            sequence: r.sequence,
            ownerId: r.owner_id,
            entityId: r.entity_id,
            kind: r.kind,
            version: r.version,
            at: r.at,
            fromManagerId: r.from_manager_id,
            toManagerId: r.to_manager_id,
          }),
        ),
    );
  }
}
function allGoals(d: DirectionProjection): Goal[] {
  return [...d.goals, ...d.children.flatMap(allGoals)];
}
