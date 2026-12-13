import { z } from "zod";
import {
  DomainPrincipalSchema,
  DomainIdentity,
  DomainMutation,
  DomainEmpty,
  DomainTime,
  HealthGrantSchema,
  AuthorizeHealthSchema,
  CreateIntakeSchema,
  UpdateIntakeSchema,
  IntakeSchema,
  CreateWorkoutSchema,
  UpdateWorkoutSchema,
  WorkoutSchema,
  CreateProfileSchema,
  UpdateProfileSchema,
  ProfileSchema,
  HealthNoticeSchema,
  type DomainPrincipal,
  type HealthGrant,
  type Intake,
  type Workout,
  type HealthProfile,
} from "../../../../protocol/src/personal-domains.js";
import type { ReadSql, WriteSql } from "../database/index.js";
import { DomainService, parse, owned, version, available, fail, removeRow } from "./core.js";

interface GrantRow {
  id: string;
  owner_id: string;
  actor_id: string;
  version: number;
  permissions: string;
  revoked: number;
}
interface IntakeRow {
  id: string;
  owner_id: string;
  version: number;
  kind: Intake["kind"];
  amount: number;
  unit: string;
  at: string;
  note: string;
}
interface WorkoutRow {
  id: string;
  owner_id: string;
  version: number;
  activity: string;
  duration_minutes: number;
  at: string;
  note: string;
}
interface ProfileRow {
  id: string;
  owner_id: string;
  version: number;
  birth_year: number;
  height_cm: number;
  note: string;
}
type HealthKind = "intake" | "workout" | "profile";
const HealthRange = z
  .strictObject({ from: DomainTime.optional(), to: DomainTime.optional() })
  .refine((r) => !r.from || !r.to || Date.parse(r.from) <= Date.parse(r.to), "Invalid time range");
function grant(r: GrantRow): HealthGrant {
  return HealthGrantSchema.parse({
    id: r.id,
    ownerId: r.owner_id,
    actorId: r.actor_id,
    version: r.version,
    permissions: JSON.parse(r.permissions),
    revoked: !!r.revoked,
  });
}
function intake(r: IntakeRow): Intake {
  return IntakeSchema.parse({
    id: r.id,
    ownerId: r.owner_id,
    version: r.version,
    kind: r.kind,
    amount: r.amount,
    unit: r.unit,
    at: r.at,
    note: r.note,
  });
}
function workout(r: WorkoutRow): Workout {
  return WorkoutSchema.parse({
    id: r.id,
    ownerId: r.owner_id,
    version: r.version,
    activity: r.activity,
    durationMinutes: r.duration_minutes,
    at: r.at,
    note: r.note,
  });
}
function profile(r: ProfileRow): HealthProfile {
  return ProfileSchema.parse({
    id: r.id,
    ownerId: r.owner_id,
    version: r.version,
    birthYear: r.birth_year,
    heightCm: r.height_cm,
    note: r.note,
  });
}
function manage(p: DomainPrincipal): void {
  parse(DomainPrincipalSchema, p);
  if (p.scope !== "personal" || p.actorId !== p.ownerId || !p.permissions.includes("health.manage"))
    fail("FORBIDDEN");
}
function access(sql: ReadSql, p: DomainPrincipal, write = false): void {
  parse(DomainPrincipalSchema, p);
  const permission = write ? "health.write" : "health.read";
  if (p.scope !== "health" || !p.healthGrantId || !p.permissions.includes(permission))
    fail("FORBIDDEN");
  const row = sql.get<GrantRow>("SELECT * FROM ph_grants WHERE id=?", p.healthGrantId);
  if (
    !row ||
    row.owner_id !== p.ownerId ||
    row.actor_id !== p.actorId ||
    row.revoked ||
    !grant(row).permissions.includes(permission)
  )
    fail("FORBIDDEN");
}
function unused(sql: ReadSql, p: DomainPrincipal, id: string, kind: HealthKind): void {
  if (
    sql.get(
      "SELECT entity_id FROM ph_tombstones WHERE owner_id=? AND entity_id=? AND kind=?",
      p.ownerId,
      id,
      kind,
    )
  )
    fail("CONFLICT", "Deleted ID cannot be resurrected");
}
function readIntake(sql: ReadSql, p: DomainPrincipal, id: string): Intake {
  return intake(owned(sql.get<IntakeRow>("SELECT * FROM ph_intakes WHERE id=?", id), p));
}
function readWorkout(sql: ReadSql, p: DomainPrincipal, id: string): Workout {
  return workout(owned(sql.get<WorkoutRow>("SELECT * FROM ph_workouts WHERE id=?", id), p));
}
function readProfile(sql: ReadSql, p: DomainPrincipal, id: string): HealthProfile {
  return profile(owned(sql.get<ProfileRow>("SELECT * FROM ph_profiles WHERE id=?", id), p));
}

export class HealthService extends DomainService {
  private notice(
    sql: WriteSql,
    p: DomainPrincipal,
    id: string,
    kind: HealthKind,
    action: "created" | "updated" | "removed",
    revision: number,
  ): void {
    sql.run(
      "INSERT INTO ph_notices(owner_id,entity_id,kind,action,version,at) VALUES(?,?,?,?,?,?)",
      p.ownerId,
      id,
      kind,
      action,
      revision,
      this.now(),
    );
  }
  authorize(p: DomainPrincipal, input: unknown): HealthGrant {
    manage(p);
    const i = parse(AuthorizeHealthSchema, input);
    return this.database.write((sql) => {
      available(sql, "ph_grants", i.id);
      sql.run(
        "INSERT INTO ph_grants VALUES(?,?,?,?,?,?)",
        i.id,
        p.ownerId,
        i.actorId,
        1,
        JSON.stringify([...new Set(i.permissions)].sort()),
        0,
      );
      return grant(sql.get<GrantRow>("SELECT * FROM ph_grants WHERE id=?", i.id)!);
    });
  }
  grants(p: DomainPrincipal, input: unknown): HealthGrant[] {
    manage(p);
    parse(DomainEmpty, input);
    return this.database.read((sql) =>
      sql
        .all<GrantRow>("SELECT * FROM ph_grants WHERE owner_id=? ORDER BY id", p.ownerId)
        .map(grant),
    );
  }
  revoke(p: DomainPrincipal, input: unknown): HealthGrant {
    manage(p);
    const i = parse(DomainMutation, input);
    return this.database.write((sql) => {
      const old = grant(owned(sql.get<GrantRow>("SELECT * FROM ph_grants WHERE id=?", i.id), p));
      version(old.version, i.expectedVersion);
      if (old.revoked) fail("CONFLICT");
      sql.run(
        "UPDATE ph_grants SET revoked=1,version=version+1 WHERE id=? AND version=?",
        old.id,
        old.version,
      );
      return { ...old, revoked: true, version: old.version + 1 };
    });
  }
  createIntake(p: DomainPrincipal, input: unknown): Intake {
    const i = parse(CreateIntakeSchema, input);
    return this.database.write((sql) => {
      access(sql, p, true);
      unused(sql, p, i.id, "intake");
      available(sql, "ph_intakes", i.id);
      sql.run(
        "INSERT INTO ph_intakes VALUES(?,?,?,?,?,?,?,?)",
        i.id,
        p.ownerId,
        1,
        i.kind,
        i.amount,
        i.unit,
        i.at,
        i.note,
      );
      this.notice(sql, p, i.id, "intake", "created", 1);
      return readIntake(sql, p, i.id);
    });
  }
  getIntake(p: DomainPrincipal, input: unknown): Intake {
    const i = parse(DomainIdentity, input);
    return this.database.read((sql) => {
      access(sql, p);
      return readIntake(sql, p, i.id);
    });
  }
  listIntakes(p: DomainPrincipal, input: unknown): Intake[] {
    const i = parse(HealthRange, input);
    return this.database.read((sql) => {
      access(sql, p);
      return sql
        .all<IntakeRow>(
          "SELECT * FROM ph_intakes WHERE owner_id=? AND (? IS NULL OR julianday(at)>=julianday(?)) AND (? IS NULL OR julianday(at)<=julianday(?)) ORDER BY julianday(at),id",
          p.ownerId,
          i.from ?? null,
          i.from ?? null,
          i.to ?? null,
          i.to ?? null,
        )
        .map(intake);
    });
  }
  updateIntake(p: DomainPrincipal, input: unknown): Intake {
    const i = parse(UpdateIntakeSchema, input);
    return this.database.write((sql) => {
      access(sql, p, true);
      const old = readIntake(sql, p, i.id);
      version(old.version, i.expectedVersion);
      const { expectedVersion: _expected, ...patch } = i;
      const next = parse(IntakeSchema, {
        ...old,
        ...patch,
        version: old.version + 1,
      });
      sql.run(
        "UPDATE ph_intakes SET amount=?,at=?,note=?,version=? WHERE id=? AND version=?",
        next.amount,
        next.at,
        next.note,
        next.version,
        old.id,
        old.version,
      );
      this.notice(sql, p, old.id, "intake", "updated", next.version);
      return next;
    });
  }
  createWorkout(p: DomainPrincipal, input: unknown): Workout {
    const i = parse(CreateWorkoutSchema, input);
    return this.database.write((sql) => {
      access(sql, p, true);
      unused(sql, p, i.id, "workout");
      available(sql, "ph_workouts", i.id);
      sql.run(
        "INSERT INTO ph_workouts VALUES(?,?,?,?,?,?,?)",
        i.id,
        p.ownerId,
        1,
        i.activity,
        i.durationMinutes,
        i.at,
        i.note,
      );
      this.notice(sql, p, i.id, "workout", "created", 1);
      return readWorkout(sql, p, i.id);
    });
  }
  getWorkout(p: DomainPrincipal, input: unknown): Workout {
    const i = parse(DomainIdentity, input);
    return this.database.read((sql) => {
      access(sql, p);
      return readWorkout(sql, p, i.id);
    });
  }
  listWorkouts(p: DomainPrincipal, input: unknown): Workout[] {
    const i = parse(HealthRange, input);
    return this.database.read((sql) => {
      access(sql, p);
      return sql
        .all<WorkoutRow>(
          "SELECT * FROM ph_workouts WHERE owner_id=? AND (? IS NULL OR julianday(at)>=julianday(?)) AND (? IS NULL OR julianday(at)<=julianday(?)) ORDER BY julianday(at),id",
          p.ownerId,
          i.from ?? null,
          i.from ?? null,
          i.to ?? null,
          i.to ?? null,
        )
        .map(workout);
    });
  }
  updateWorkout(p: DomainPrincipal, input: unknown): Workout {
    const i = parse(UpdateWorkoutSchema, input);
    return this.database.write((sql) => {
      access(sql, p, true);
      const old = readWorkout(sql, p, i.id);
      version(old.version, i.expectedVersion);
      const { expectedVersion: _expected, ...patch } = i;
      const next = parse(WorkoutSchema, {
        ...old,
        ...patch,
        version: old.version + 1,
      });
      sql.run(
        "UPDATE ph_workouts SET activity=?,duration_minutes=?,at=?,note=?,version=? WHERE id=? AND version=?",
        next.activity,
        next.durationMinutes,
        next.at,
        next.note,
        next.version,
        old.id,
        old.version,
      );
      this.notice(sql, p, old.id, "workout", "updated", next.version);
      return next;
    });
  }
  createProfile(p: DomainPrincipal, input: unknown): HealthProfile {
    const i = parse(CreateProfileSchema, input);
    return this.database.write((sql) => {
      access(sql, p, true);
      unused(sql, p, i.id, "profile");
      available(sql, "ph_profiles", i.id);
      if (sql.get("SELECT id FROM ph_profiles WHERE owner_id=?", p.ownerId))
        fail("CONFLICT", "Owner already has a profile");
      sql.run(
        "INSERT INTO ph_profiles VALUES(?,?,?,?,?,?)",
        i.id,
        p.ownerId,
        1,
        i.birthYear,
        i.heightCm,
        i.note,
      );
      this.notice(sql, p, i.id, "profile", "created", 1);
      return readProfile(sql, p, i.id);
    });
  }
  getProfile(p: DomainPrincipal, input: unknown): HealthProfile {
    const i = parse(DomainIdentity, input);
    return this.database.read((sql) => {
      access(sql, p);
      return readProfile(sql, p, i.id);
    });
  }
  updateProfile(p: DomainPrincipal, input: unknown): HealthProfile {
    const i = parse(UpdateProfileSchema, input);
    return this.database.write((sql) => {
      access(sql, p, true);
      const old = readProfile(sql, p, i.id);
      version(old.version, i.expectedVersion);
      const { expectedVersion: _expected, ...patch } = i;
      const next = parse(ProfileSchema, {
        ...old,
        ...patch,
        version: old.version + 1,
      });
      sql.run(
        "UPDATE ph_profiles SET birth_year=?,height_cm=?,note=?,version=? WHERE id=? AND version=?",
        next.birthYear,
        next.heightCm,
        next.note,
        next.version,
        old.id,
        old.version,
      );
      this.notice(sql, p, old.id, "profile", "updated", next.version);
      return next;
    });
  }
  private remove(p: DomainPrincipal, input: unknown, kind: HealthKind) {
    const i = parse(DomainMutation, input);
    return this.database.write((sql) => {
      access(sql, p, true);
      const readers = {
        intake: readIntake,
        workout: readWorkout,
        profile: readProfile,
      };
      const tables = {
        intake: "ph_intakes",
        workout: "ph_workouts",
        profile: "ph_profiles",
      } as const;
      const old = readers[kind](sql, p, i.id);
      version(old.version, i.expectedVersion);
      removeRow(sql, tables[kind], old.id, old.version);
      sql.run(
        "INSERT INTO ph_tombstones VALUES(?,?,?,?,?)",
        p.ownerId,
        old.id,
        kind,
        old.version + 1,
        this.now(),
      );
      this.notice(sql, p, old.id, kind, "removed", old.version + 1);
      return { id: old.id, version: old.version + 1, removed: true };
    });
  }
  removeIntake(p: DomainPrincipal, input: unknown) {
    return this.remove(p, input, "intake");
  }
  removeWorkout(p: DomainPrincipal, input: unknown) {
    return this.remove(p, input, "workout");
  }
  removeProfile(p: DomainPrincipal, input: unknown) {
    return this.remove(p, input, "profile");
  }
  summary(p: DomainPrincipal, input: unknown) {
    const i = parse(HealthRange, input);
    return this.database.read((sql) => {
      access(sql, p);
      const intakes = this.listIntakes(p, i);
      const workouts = this.listWorkouts(p, i);
      return {
        waterMl: intakes.filter((r) => r.kind === "water").reduce((sum, r) => sum + r.amount, 0),
        proteinG: intakes.filter((r) => r.kind === "protein").reduce((sum, r) => sum + r.amount, 0),
        workoutMinutes: workouts.reduce((sum, r) => sum + r.durationMinutes, 0),
        workoutCount: workouts.length,
      };
    });
  }
  notifications(p: DomainPrincipal, input: unknown) {
    const i = parse(
      z.strictObject({
        afterSequence: z.number().int().nonnegative().default(0),
        limit: z.number().int().min(1).max(500).default(100),
      }),
      input,
    );
    return this.database.read((sql) => {
      access(sql, p);
      return sql
        .all<{
          sequence: number;
          entity_id: string;
          kind: string;
          action: string;
          version: number;
          at: string;
        }>(
          "SELECT * FROM ph_notices WHERE owner_id=? AND sequence>? ORDER BY sequence LIMIT ?",
          p.ownerId,
          i.afterSequence,
          i.limit,
        )
        .map((r) =>
          HealthNoticeSchema.parse({
            sequence: r.sequence,
            entityId: r.entity_id,
            kind: r.kind,
            action: r.action,
            version: r.version,
            at: r.at,
          }),
        );
    });
  }
  tombstones(p: DomainPrincipal, input: unknown) {
    parse(DomainEmpty, input);
    return this.database.read((sql) => {
      access(sql, p);
      return sql
        .all<{
          entity_id: string;
          kind: HealthKind;
          version: number;
          at: string;
        }>("SELECT * FROM ph_tombstones WHERE owner_id=? ORDER BY at,entity_id", p.ownerId)
        .map((r) => ({
          entityId: r.entity_id,
          kind: r.kind,
          version: r.version,
          at: r.at,
        }));
    });
  }
}
