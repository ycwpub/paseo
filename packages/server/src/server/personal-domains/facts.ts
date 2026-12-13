import {
  FactSchema,
  WriteFactSchema,
  DomainIdentity,
  DomainMutation,
  type Fact,
  type DomainPrincipal,
} from "../../../../protocol/src/personal-domains.js";
import type { ReadSql } from "../database/index.js";
import { BookStore, BookEntriesInput, readBook } from "./books.js";
import { access, parse, owned, version, available, fail } from "./core.js";

interface FactRow {
  id: string;
  owner_id: string;
  version: number;
  book_id: string;
  slot: string;
  value: string;
  valid_from: string;
  expires_at: string | null;
  publisher_id: string;
  supersedes_id: string | null;
  superseded_by: string | null;
  withdrawn: number;
}
function decode(r: FactRow): Fact {
  return FactSchema.parse({
    id: r.id,
    ownerId: r.owner_id,
    version: r.version,
    bookId: r.book_id,
    slot: r.slot,
    value: JSON.parse(r.value),
    validFrom: r.valid_from,
    expiresAt: r.expires_at,
    publisherId: r.publisher_id,
    supersedesId: r.supersedes_id,
    supersededBy: r.superseded_by,
    withdrawn: !!r.withdrawn,
  });
}
function readFact(sql: ReadSql, p: DomainPrincipal, id: string): Fact {
  return decode(owned(sql.get<FactRow>("SELECT * FROM pd_facts WHERE id=?", id), p));
}
export function activeFact(f: Fact, at: string): boolean {
  return (
    !f.withdrawn &&
    !f.supersededBy &&
    Date.parse(f.validFrom) <= Date.parse(at) &&
    (!f.expiresAt || Date.parse(f.expiresAt) > Date.parse(at))
  );
}

export class FactService extends BookStore {
  writeFact(p: DomainPrincipal, input: unknown): Fact {
    access(p, true);
    const i = parse(WriteFactSchema, input);
    if (i.expiresAt && Date.parse(i.expiresAt) <= Date.parse(i.validFrom))
      fail("INVALID_INPUT", "Expiry must follow validity");
    if (!!i.supersedesId !== (i.supersedesVersion !== undefined))
      fail("INVALID_INPUT", "Supersession needs the previous version");
    return this.database.write((sql) => {
      readBook(sql, p, i.bookId, "factbook", true);
      const existing = sql.get<FactRow>("SELECT * FROM pd_facts WHERE id=?", i.id);
      if (existing) {
        const f = decode(owned(existing, p));
        if (
          f.bookId === i.bookId &&
          f.slot === i.slot &&
          JSON.stringify(f.value) === JSON.stringify(i.value) &&
          f.validFrom === i.validFrom &&
          f.expiresAt === i.expiresAt &&
          f.supersedesId === i.supersedesId &&
          f.publisherId === p.actorId
        )
          return f;
        fail("CONFLICT", "Idempotency ID reused with different content");
      }
      available(sql, "pd_facts", i.id);
      if (i.supersedesId) {
        const previous = readFact(sql, p, i.supersedesId);
        if (previous.bookId !== i.bookId) fail("CROSS_BOOK");
        if (previous.slot !== i.slot || previous.withdrawn || previous.supersededBy)
          fail("SLOT_CONFLICT");
        version(previous.version, i.supersedesVersion!);
        sql.run(
          "UPDATE pd_facts SET superseded_by=?,version=version+1 WHERE id=? AND version=?",
          i.id,
          previous.id,
          previous.version,
        );
      } else if (
        sql.get(
          "SELECT id FROM pd_facts WHERE book_id=? AND slot=? AND withdrawn=0 AND superseded_by IS NULL",
          i.bookId,
          i.slot,
        )
      )
        fail("SLOT_CONFLICT");
      sql.run(
        "INSERT INTO pd_facts VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
        i.id,
        p.ownerId,
        1,
        i.bookId,
        i.slot,
        JSON.stringify(i.value),
        i.validFrom,
        i.expiresAt,
        p.actorId,
        i.supersedesId,
        null,
        0,
      );
      return readFact(sql, p, i.id);
    });
  }
  getFact(p: DomainPrincipal, input: unknown): Fact {
    access(p);
    const i = parse(DomainIdentity, input);
    return this.database.read((sql) => readFact(sql, p, i.id));
  }
  facts(p: DomainPrincipal, input: unknown): Fact[] {
    access(p);
    const i = parse(BookEntriesInput, input);
    return this.database.read((sql) => {
      readBook(sql, p, i.bookId, "factbook");
      const all = sql
        .all<FactRow>("SELECT * FROM pd_facts WHERE book_id=? ORDER BY slot,id", i.bookId)
        .map(decode);
      return i.history ? all : all.filter((f) => activeFact(f, this.now()));
    });
  }
  withdrawFact(p: DomainPrincipal, input: unknown): Fact {
    access(p, true);
    const i = parse(DomainMutation, input);
    return this.database.write((sql) => {
      const f = readFact(sql, p, i.id);
      readBook(sql, p, f.bookId, "factbook", true);
      version(f.version, i.expectedVersion);
      if (f.withdrawn || f.supersededBy) fail("CONFLICT");
      sql.run(
        "UPDATE pd_facts SET withdrawn=1,version=version+1 WHERE id=? AND version=?",
        f.id,
        f.version,
      );
      return readFact(sql, p, f.id);
    });
  }
  renderFacts(p: DomainPrincipal, input: unknown): string {
    const i = parse(DomainIdentity, input);
    return this.facts(p, { bookId: i.id })
      .map((f) => `${JSON.stringify(f.slot).slice(1, -1)}: ${renderValue(f.value)}\n`)
      .join("");
  }
}
function renderValue(value: Fact["value"]): string {
  if (value.type === "list") return JSON.stringify(value.value);
  if (value.type === "text" || value.type === "date")
    return JSON.stringify(value.value).slice(1, -1);
  return String(value.value);
}
