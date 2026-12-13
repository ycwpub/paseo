import { z } from "zod";
import {
  DomainId,
  DomainMutation,
  type DomainPrincipal,
  type Goal,
  type AuthoritativeTask,
  type AuthoritativeAgent,
  type GoalAuthority,
  type AuthorityReport,
} from "../../../../protocol/src/personal-domains.js";
import type { WriteSql } from "../database/index.js";
import { DomainService, access, parse, fail, version } from "./core.js";
import { readDirection } from "./directions.js";

/**
 * The authoritative side of linked direction goals (gap 10, D01-D03). Directions persist the task/Agent
 * link and the manual goal fields; the authoritative task/Agent truth lives in the parent task and Agent
 * services. This service takes that truth as an injected source and turns it into owner-isolated validation,
 * aggregate progress and a durable takeover that transfers the linked ownership/execution and records events.
 */
export interface AuthoritySource {
  task(id: string): AuthoritativeTask | undefined;
  agent(id: string): AuthoritativeAgent | undefined;
  /** Called after a takeover commits, once per linked task/Agent the transfer owns. */
  transferTask?(id: string, from: string | null, to: string | null): void;
  transferAgent?(id: string, from: string | null, to: string | null): void;
}

const emptySource: AuthoritySource = { task: () => undefined, agent: () => undefined };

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
  state: Goal["state"];
  progress: number;
  wait_reason: string | null;
}

const authoritativeStateMap: Record<AuthoritativeTask["state"], Goal["state"]> = {
  planned: "planned",
  running: "running",
  waiting: "waiting_external",
  done: "completed",
  canceled: "canceled",
};

function authoritativeState(task: AuthoritativeTask | undefined): Goal["state"] | null {
  return task ? authoritativeStateMap[task.state] : null;
}

export class AuthorityService extends DomainService {
  constructor(
    database: import("../database/index.js").DaemonDatabase,
    options: import("./core.js").DomainOptions = {},
    readonly source: AuthoritySource = emptySource,
  ) {
    super(database, options);
  }

  private rows(p: DomainPrincipal) {
    return this.database.read((sql) => ({
      directions: sql.all<DirectionRow>(
        "SELECT * FROM pd_directions WHERE owner_id=? ORDER BY id",
        p.ownerId,
      ),
      goals: sql.all<GoalRow>("SELECT * FROM pd_goals WHERE owner_id=? ORDER BY id", p.ownerId),
    }));
  }

  private authority(g: GoalRow): GoalAuthority {
    const task = g.task_id ? this.source.task(g.task_id) : undefined;
    const agent = g.agent_id ? this.source.agent(g.agent_id) : undefined;
    const missingTask = !!g.task_id && !task;
    const missingAgent = !!g.agent_id && !agent;
    const crossOwner =
      (task ? task.ownerId !== g.owner_id : false) ||
      (agent ? agent.ownerId !== g.owner_id : false);
    const linked = crossOwner ? undefined : (task ?? agent);
    const authoritative = !missingTask && !missingAgent && !crossOwner;
    const nextState = crossOwner ? g.state : (authoritativeState(task) ?? g.state);
    let nextProgress = g.progress;
    if (!crossOwner && task) {
      nextProgress = task.state === "done" ? 1 : task.progress;
    }
    const nextManager = crossOwner || !linked ? g.manager_id : (linked.managerId ?? g.manager_id);
    return {
      goalId: g.id,
      ownerId: g.owner_id,
      taskId: g.task_id,
      agentId: g.agent_id,
      missingTask,
      missingAgent,
      crossOwner,
      authoritative,
      state: nextState,
      progress: nextProgress,
      managerId: nextManager,
    };
  }

  private report(p: DomainPrincipal): AuthorityReport {
    const { goals } = this.rows(p);
    const resolved = goals.map((g) => this.authority(g));
    const active = resolved.filter((g) => g.state !== "canceled" && g.state !== "completed");
    const waiting = resolved.filter(
      (g) => g.state === "waiting_user" || g.state === "waiting_external",
    );
    const completed = resolved.filter((g) => g.state === "completed");
    return {
      ownerId: p.ownerId,
      goals: resolved,
      active: active.length,
      waiting: waiting.length,
      completed: completed.length,
      progress: active.length ? active.reduce((sum, g) => sum + g.progress, 0) / active.length : 0,
    };
  }

  /** Rejects any goal whose linked task/Agent belongs to a different owner. */
  validate(p: DomainPrincipal, input: unknown): AuthorityReport {
    access(p);
    parse(z.strictObject({ directionId: DomainId.optional() }), input);
    const report = this.report(p);
    for (const goal of report.goals) {
      if (goal.crossOwner) fail("FORBIDDEN", "Linked task/Agent belongs to another owner");
    }
    return report;
  }

  /**
   * Aggregates authoritative state without throwing on deleted references: a removed task/Agent link is
   * flagged (missingTask/missingAgent) instead of crashing the projection.
   */
  aggregate(p: DomainPrincipal, input: unknown): AuthorityReport {
    access(p);
    const i = parse(z.strictObject({ directionId: DomainId.optional() }), input);
    const report = this.report(p);
    if (!i.directionId) return report;
    const { directions } = this.rows(p);
    const descendants = new Set<string>([i.directionId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const d of directions) {
        if (d.parent_id && descendants.has(d.parent_id) && !descendants.has(d.id)) {
          descendants.add(d.id);
          grew = true;
        }
      }
    }
    const { goals } = this.rows(p);
    const filtered = goals
      .filter((g) => descendants.has(g.direction_id))
      .map((g) => this.authority(g));
    return {
      ownerId: p.ownerId,
      goals: filtered,
      active: filtered.filter((g) => g.state !== "canceled" && g.state !== "completed").length,
      waiting: filtered.filter((g) => g.state === "waiting_user" || g.state === "waiting_external")
        .length,
      completed: filtered.filter((g) => g.state === "completed").length,
      progress: 0,
    };
  }

  /**
   * Transfers a direction manager and cascades to the subtree and its linked goals: the linked task/Agent
   * ownership/execution moves to the new manager, durable events are recorded, and the injected transfer
   * hooks are invoked after the commit succeeds.
   */
  takeover(p: DomainPrincipal, input: unknown): AuthorityReport {
    access(p, true);
    const i = parse(DomainMutation.extend({ managerId: DomainId.nullable() }), input);
    const transfers: Array<{
      kind: "task" | "agent";
      id: string;
      from: string | null;
      to: string | null;
    }> = [];
    this.database.write((sql) => {
      const d = readDirection(sql, p, i.id);
      version(d.version, i.expectedVersion);
      if (d.managerId === i.managerId) return;
      const directions = sql.all<DirectionRow>(
        "SELECT * FROM pd_directions WHERE owner_id=? ORDER BY id",
        p.ownerId,
      );
      const subtree = new Set<string>([d.id]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const child of directions) {
          if (child.parent_id && subtree.has(child.parent_id) && !subtree.has(child.id)) {
            subtree.add(child.id);
            grew = true;
          }
        }
      }
      const follow = directions.filter(
        (candidate) => subtree.has(candidate.id) && candidate.manager_id === d.managerId,
      );
      const goals = sql
        .all<GoalRow>("SELECT * FROM pd_goals WHERE owner_id=? ORDER BY id", p.ownerId)
        .filter((g) => subtree.has(g.direction_id) && g.manager_id === d.managerId);
      for (const g of goals) {
        const next = g.version + 1;
        sql.run(
          "UPDATE pd_goals SET manager_id=?,version=? WHERE id=? AND version=?",
          i.managerId,
          next,
          g.id,
          g.version,
        );
        this.event(sql, p, g.id, "goal.transferred", next, d.managerId, i.managerId);
        if (g.task_id)
          transfers.push({ kind: "task", id: g.task_id, from: d.managerId, to: i.managerId });
        if (g.agent_id)
          transfers.push({ kind: "agent", id: g.agent_id, from: d.managerId, to: i.managerId });
      }
      for (const child of follow) {
        const next = child.version + 1;
        sql.run(
          "UPDATE pd_directions SET manager_id=?,version=? WHERE id=? AND version=?",
          i.managerId,
          next,
          child.id,
          child.version,
        );
        this.event(sql, p, child.id, "direction.taken_over", next, d.managerId, i.managerId);
      }
    });
    for (const transfer of transfers) {
      if (transfer.kind === "task")
        this.source.transferTask?.(transfer.id, transfer.from, transfer.to);
      else this.source.transferAgent?.(transfer.id, transfer.from, transfer.to);
    }
    return this.aggregate(p, {});
  }

  private event(
    sql: WriteSql,
    p: DomainPrincipal,
    id: string,
    kind: "direction.taken_over" | "goal.transferred",
    revision: number,
    from: string | null,
    to: string | null,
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
}
