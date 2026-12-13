import {
  ToneSchema,
  CreateToneSchema,
  UpdateToneSchema,
  ToneBindingSchema,
  ToneTargetSchema,
  BindToneSchema,
  ResolveToneSchema,
  DomainIdentity,
  DomainMutation,
  DomainEmpty,
  DomainVersion,
  type DomainPrincipal,
  type Tone,
  type ToneBinding,
  type ToneResolution,
} from "../../../../protocol/src/personal-domains.js";
import type { ReadSql } from "../database/index.js";
import {
  DomainService,
  parse,
  access,
  owned,
  version,
  available,
  removeRow,
  fail,
} from "./core.js";
import { readDirection } from "./directions.js";

interface ToneRow {
  id: string;
  owner_id: string;
  version: number;
  title: string;
  instruction: string;
  guardrails: string;
  confirmed: number;
}
interface BindingRow {
  owner_id: string;
  level: ToneBinding["level"];
  target_id: string;
  version: number;
  card_id: string | null;
  card_version: number | null;
  removed: number;
}
function decode(r: ToneRow): Tone {
  return ToneSchema.parse({
    id: r.id,
    ownerId: r.owner_id,
    version: r.version,
    title: r.title,
    instruction: r.instruction,
    guardrails: JSON.parse(r.guardrails),
    confirmed: !!r.confirmed,
  });
}
function binding(r: BindingRow): ToneBinding {
  return ToneBindingSchema.parse({
    ownerId: r.owner_id,
    level: r.level,
    targetId: r.target_id,
    version: r.version,
    cardId: r.card_id,
    cardVersion: r.card_version,
  });
}
function readTone(sql: ReadSql, p: DomainPrincipal, id: string): Tone {
  return decode(owned(sql.get<ToneRow>("SELECT * FROM pd_tones WHERE id=?", id), p));
}
function linkedDirection(
  sql: ReadSql,
  p: DomainPrincipal,
  field: "task_id" | "agent_id",
  id: string,
): string {
  const rows = sql.all<{ owner_id: string; direction_id: string }>(
    `SELECT owner_id,direction_id FROM pd_goals WHERE ${field}=?`,
    id,
  );
  if (!rows.length) fail("NOT_FOUND", "Target needs a linked goal");
  const own = rows.filter((r) => r.owner_id === p.ownerId);
  if (!own.length) fail("FORBIDDEN");
  const directions = new Set(own.map((r) => r.direction_id));
  if (directions.size !== 1) fail("CONFLICT", "Ambiguous direction link");
  return own[0].direction_id;
}
function target(sql: ReadSql, p: DomainPrincipal, level: ToneBinding["level"], id: string): void {
  if (level === "owner") {
    if (id !== p.ownerId) fail("FORBIDDEN");
  } else if (level === "direction") readDirection(sql, p, id);
  else linkedDirection(sql, p, level === "task" ? "task_id" : "agent_id", id);
}

export class ToneService extends DomainService {
  create(p: DomainPrincipal, input: unknown): Tone {
    access(p, true);
    const i = parse(CreateToneSchema, input);
    return this.database.write((sql) => {
      available(sql, "pd_tones", i.id);
      sql.run(
        "INSERT INTO pd_tones VALUES(?,?,?,?,?,?,?)",
        i.id,
        p.ownerId,
        1,
        i.title,
        i.instruction,
        JSON.stringify(i.guardrails),
        +i.confirmed,
      );
      return readTone(sql, p, i.id);
    });
  }
  get(p: DomainPrincipal, input: unknown): Tone {
    access(p);
    const i = parse(DomainIdentity, input);
    return this.database.read((sql) => readTone(sql, p, i.id));
  }
  list(p: DomainPrincipal, input: unknown): Tone[] {
    access(p);
    parse(DomainEmpty, input);
    return this.database.read((sql) =>
      sql
        .all<ToneRow>("SELECT * FROM pd_tones WHERE owner_id=? ORDER BY id", p.ownerId)
        .map(decode),
    );
  }
  update(p: DomainPrincipal, input: unknown): Tone {
    access(p, true);
    const i = parse(UpdateToneSchema, input);
    return this.database.write((sql) => {
      const t = readTone(sql, p, i.id);
      version(t.version, i.expectedVersion);
      const { expectedVersion: _expected, ...patch } = i;
      const edited = i.instruction !== undefined || i.guardrails !== undefined;
      const next = ToneSchema.parse({
        ...t,
        ...patch,
        confirmed: i.confirmed ?? (edited ? false : t.confirmed),
        version: t.version + 1,
      });
      sql.run(
        "UPDATE pd_tones SET title=?,instruction=?,guardrails=?,confirmed=?,version=? WHERE id=? AND version=?",
        next.title,
        next.instruction,
        JSON.stringify(next.guardrails),
        +next.confirmed,
        next.version,
        t.id,
        t.version,
      );
      return next;
    });
  }
  remove(p: DomainPrincipal, input: unknown) {
    access(p, true);
    const i = parse(DomainMutation, input);
    return this.database.write((sql) => {
      const t = readTone(sql, p, i.id);
      version(t.version, i.expectedVersion);
      if (sql.get("SELECT target_id FROM pd_tone_bindings WHERE card_id=?", t.id)) fail("IN_USE");
      removeRow(sql, "pd_tones", t.id, t.version);
      return { id: t.id, version: t.version + 1, removed: true };
    });
  }
  bind(p: DomainPrincipal, input: unknown): ToneBinding {
    access(p, true);
    const i = parse(BindToneSchema, input);
    if ((i.cardId === null) !== (i.cardVersion === null))
      fail("INVALID_INPUT", "None requires null card and version");
    return this.database.write((sql) => {
      target(sql, p, i.level, i.targetId);
      const old = sql.get<BindingRow>(
        "SELECT * FROM pd_tone_bindings WHERE owner_id=? AND level=? AND target_id=?",
        p.ownerId,
        i.level,
        i.targetId,
      );
      // Rebinding must use the unbind revision, never restart a removed key at zero.
      version(old?.version ?? 0, i.expectedVersion);
      if (i.cardId) {
        const t = readTone(sql, p, i.cardId);
        version(t.version, i.cardVersion!);
        if (!t.confirmed) fail("UNCONFIRMED");
      }
      sql.run(
        "INSERT INTO pd_tone_bindings(owner_id,level,target_id,version,card_id,card_version,removed) VALUES(?,?,?,?,?,?,0) ON CONFLICT(owner_id,level,target_id) DO UPDATE SET version=excluded.version,card_id=excluded.card_id,card_version=excluded.card_version,removed=0",
        p.ownerId,
        i.level,
        i.targetId,
        i.expectedVersion + 1,
        i.cardId,
        i.cardVersion,
      );
      return {
        ownerId: p.ownerId,
        level: i.level,
        targetId: i.targetId,
        version: i.expectedVersion + 1,
        cardId: i.cardId,
        cardVersion: i.cardVersion,
      };
    });
  }
  bindings(p: DomainPrincipal, input: unknown): ToneBinding[] {
    access(p);
    parse(DomainEmpty, input);
    return this.database.read((sql) =>
      sql
        .all<BindingRow>(
          "SELECT * FROM pd_tone_bindings WHERE owner_id=? AND removed=0 ORDER BY level,target_id",
          p.ownerId,
        )
        .map(binding),
    );
  }
  unbind(p: DomainPrincipal, input: unknown) {
    access(p, true);
    const i = parse(ToneTargetSchema.extend({ expectedVersion: DomainVersion }), input);
    return this.database.write((sql) => {
      const old = sql.get<BindingRow>(
        "SELECT * FROM pd_tone_bindings WHERE owner_id=? AND level=? AND target_id=?",
        p.ownerId,
        i.level,
        i.targetId,
      );
      if (!old || old.removed) fail("NOT_FOUND");
      version(old.version, i.expectedVersion);
      sql.run(
        "UPDATE pd_tone_bindings SET version=version+1,removed=1,card_id=NULL,card_version=NULL WHERE owner_id=? AND level=? AND target_id=? AND version=?",
        p.ownerId,
        i.level,
        i.targetId,
        i.expectedVersion,
      );
      return { removed: true, version: i.expectedVersion + 1 };
    });
  }
  resolve(p: DomainPrincipal, input: unknown): ToneResolution {
    access(p);
    const i = parse(ResolveToneSchema, input);
    return this.database.read((sql) => {
      const candidates: Array<[ToneBinding["level"], string]> = [];
      let directionId = i.directionId;
      for (const [level, id] of [
        ["agent", i.agentId],
        ["task", i.taskId],
      ] as const) {
        if (!id) continue;
        const linked = linkedDirection(sql, p, level === "task" ? "task_id" : "agent_id", id);
        if (directionId && directionId !== linked) fail("CONFLICT", "Target direction mismatch");
        directionId = linked;
        candidates.push([level, id]);
      }
      while (directionId) {
        const d = readDirection(sql, p, directionId);
        candidates.push(["direction", d.id]);
        directionId = d.parentId ?? undefined;
      }
      candidates.push(["owner", p.ownerId]);
      for (const [level, id] of candidates) {
        const row = sql.get<BindingRow>(
          "SELECT * FROM pd_tone_bindings WHERE owner_id=? AND level=? AND target_id=? AND removed=0",
          p.ownerId,
          level,
          id,
        );
        if (!row) continue;
        const b = binding(row);
        if (!b.cardId)
          return {
            card: null,
            binding: b,
            explicitNone: true,
            instruction: "",
          };
        const t = readTone(sql, p, b.cardId);
        if (t.version !== b.cardVersion) fail("STALE_BINDING");
        if (!t.confirmed) fail("UNCONFIRMED");
        return {
          card: t,
          binding: b,
          explicitNone: false,
          instruction: `Wording only. Never alter tool parameters, permissions, or factual claims.\n${
            t.instruction
          }\n${t.guardrails.join("\n")}\n`,
        };
      }
      return {
        card: null,
        binding: null,
        explicitNone: false,
        instruction: "",
      };
    });
  }
}
