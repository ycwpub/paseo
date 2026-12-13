import {
  CreatePersonalTaskPlanSchema,
  PersonalTaskPlanSchema,
  type CreatePersonalTaskPlan,
  type PersonalTaskPlan,
  type PersonalTaskPlanItem,
} from "@getpaseo/protocol/personal-tasks";
import type { ReadSql, WriteSql } from "../database/index.js";
import { PersonalTaskError } from "./task-errors.js";
import { readTodo, assertRevision, appendTaskEvent } from "./task-store.js";

export interface PlanIdentity {
  ownerId: string;
  planId: string;
  version?: number;
}
export interface PublishPlanInput {
  ownerId: string;
  planId: string;
  expectedRevision: number;
}
export interface EditPlanInput extends PublishPlanInput {
  title: string;
  items: PersonalTaskPlanItem[];
}
interface PayloadRow {
  payload: string;
}

export function readPlan(sql: ReadSql, input: PlanIdentity): PersonalTaskPlan {
  const row = sql.get<PayloadRow>(
    "SELECT payload FROM personal_tasks_plans WHERE id = ?",
    input.planId,
  );
  if (!row) throw new PersonalTaskError("NOT_FOUND", input.planId, "Plan not found");
  const plan = PersonalTaskPlanSchema.parse(JSON.parse(row.payload));
  if (plan.ownerId !== input.ownerId)
    throw new PersonalTaskError("FORBIDDEN", input.planId, "Plan belongs to another owner");
  if (input.version === undefined) return plan;
  const version = sql.get<PayloadRow>(
    "SELECT payload FROM personal_tasks_plan_versions WHERE plan_id = ? AND version = ?",
    plan.id,
    input.version,
  );
  if (!version) throw new PersonalTaskError("NOT_FOUND", input.planId, "Plan version not found");
  return PersonalTaskPlanSchema.parse(JSON.parse(version.payload));
}

function validateItems(sql: ReadSql, plan: CreatePersonalTaskPlan): void {
  const seen = new Set<string>();
  for (const item of plan.items) {
    if (seen.has(item.todoId))
      throw new PersonalTaskError("INVALID_INPUT", item.todoId, "Duplicate plan item");
    seen.add(item.todoId);
    const todo = readTodo(sql, { ownerId: plan.ownerId, todoId: item.todoId });
    assertRevision(todo, item.expectedRevision);
  }
}

function parsePlanInput(input: CreatePersonalTaskPlan): CreatePersonalTaskPlan {
  const parsed = CreatePersonalTaskPlanSchema.safeParse(input);
  if (!parsed.success) throw new PersonalTaskError("INVALID_INPUT", "plan", parsed.error.message);
  return parsed.data;
}

function journalPlan(sql: WriteSql, plan: PersonalTaskPlan, kind: string): PersonalTaskPlan {
  appendTaskEvent(sql, {
    ownerId: plan.ownerId,
    entityId: plan.id,
    kind,
    revision: plan.revision,
    at: plan.updatedAt,
    detail: { version: plan.version },
  });
  return plan;
}

export function createPlan(
  sql: WriteSql,
  input: CreatePersonalTaskPlan,
  id: string,
  at: string,
): PersonalTaskPlan {
  const parsed = parsePlanInput(input);
  validateItems(sql, parsed);
  const plan = PersonalTaskPlanSchema.parse({
    ...parsed,
    id,
    version: 1,
    revision: 1,
    state: "draft",
    createdAt: at,
    updatedAt: at,
  });
  const payload = JSON.stringify(plan);
  sql.run(
    "INSERT INTO personal_tasks_plans(id, owner_id, payload) VALUES (?, ?, ?)",
    id,
    plan.ownerId,
    payload,
  );
  sql.run(
    "INSERT INTO personal_tasks_plan_versions(plan_id, version, payload) VALUES (?, ?, ?)",
    id,
    1,
    payload,
  );
  return journalPlan(sql, plan, "plan.created");
}

export function editPlan(sql: WriteSql, input: EditPlanInput, at: string): PersonalTaskPlan {
  const plan = readPlan(sql, input);
  assertRevision(plan, input.expectedRevision);
  const parsed = parsePlanInput(input);
  validateItems(sql, parsed);
  const next = PersonalTaskPlanSchema.parse({
    ...plan,
    ...parsed,
    version: plan.version + 1,
    revision: plan.revision + 1,
    state: "draft",
    updatedAt: at,
    publishedAt: undefined,
  });
  const payload = JSON.stringify(next);
  sql.run("UPDATE personal_tasks_plans SET payload = ? WHERE id = ?", payload, plan.id);
  sql.run(
    "INSERT INTO personal_tasks_plan_versions(plan_id, version, payload) VALUES (?, ?, ?)",
    plan.id,
    next.version,
    payload,
  );
  return journalPlan(sql, next, "plan.edited");
}

export function publishPlan(sql: WriteSql, input: PublishPlanInput, at: string): PersonalTaskPlan {
  const plan = readPlan(sql, input);
  assertRevision(plan, input.expectedRevision);
  if (plan.state !== "draft")
    throw new PersonalTaskError("INVALID_STATE", plan.id, "Plan is already published");
  validateItems(sql, plan);
  const next = PersonalTaskPlanSchema.parse({
    ...plan,
    state: "published",
    revision: plan.revision + 1,
    updatedAt: at,
    publishedAt: at,
  });
  const payload = JSON.stringify(next);
  sql.run("UPDATE personal_tasks_plans SET payload = ? WHERE id = ?", payload, plan.id);
  sql.run(
    "UPDATE personal_tasks_plan_versions SET payload = ? WHERE plan_id = ? AND version = ?",
    payload,
    plan.id,
    plan.version,
  );
  return journalPlan(sql, next, "plan.published");
}

export function listPlans(sql: ReadSql, ownerId: string): PersonalTaskPlan[] {
  return sql
    .all<PayloadRow>(
      "SELECT payload FROM personal_tasks_plans WHERE owner_id = ? ORDER BY id",
      ownerId,
    )
    .map((row) => PersonalTaskPlanSchema.parse(JSON.parse(row.payload)));
}
