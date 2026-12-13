import { z } from "zod";
import {
  RuleSchema,
  WriteRuleSchema,
  UpdateRuleSchema,
  DomainIdentity,
  DomainMutation,
  DomainId,
  type Rule,
  type DomainPrincipal,
} from "../../../../protocol/src/personal-domains.js";
import type { ReadSql, WriteSql } from "../database/index.js";
import { FactService } from "./facts.js";
import { BookEntriesInput, readBook } from "./books.js";
import { access, parse, owned, version, available, fail } from "./core.js";

interface RuleRow {
  id: string;
  owner_id: string;
  version: number;
  book_id: string;
  text: string;
  roles: string;
  priority: number;
  review_at: string | null;
  expires_at: string | null;
  withdrawn: number;
  publisher_id: string;
}
function decode(r: RuleRow): Rule {
  return RuleSchema.parse({
    id: r.id,
    ownerId: r.owner_id,
    version: r.version,
    bookId: r.book_id,
    text: r.text,
    roles: JSON.parse(r.roles),
    priority: r.priority,
    reviewAt: r.review_at,
    expiresAt: r.expires_at,
    withdrawn: !!r.withdrawn,
    publisherId: r.publisher_id,
  });
}
function readRule(sql: ReadSql, p: DomainPrincipal, id: string): Rule {
  return decode(owned(sql.get<RuleRow>("SELECT * FROM pd_rules WHERE id=?", id), p));
}
function history(sql: WriteSql, id: string): void {
  sql.run(
    "INSERT INTO pd_rule_versions SELECT id,version,text,roles,priority,review_at,expires_at,withdrawn FROM pd_rules WHERE id=?",
    id,
  );
}
export class BookService extends FactService {
  writeRule(p: DomainPrincipal, input: unknown): Rule {
    access(p, true);
    const i = parse(WriteRuleSchema, input);
    return this.database.write((sql) => {
      readBook(sql, p, i.bookId, "rulebook", true);
      available(sql, "pd_rules", i.id);
      sql.run(
        "INSERT INTO pd_rules VALUES(?,?,?,?,?,?,?,?,?,?,?)",
        i.id,
        p.ownerId,
        1,
        i.bookId,
        i.text,
        JSON.stringify([...new Set(i.roles)].sort()),
        i.priority,
        i.reviewAt,
        i.expiresAt,
        0,
        p.actorId,
      );
      history(sql, i.id);
      return readRule(sql, p, i.id);
    });
  }
  getRule(p: DomainPrincipal, input: unknown): Rule {
    access(p);
    const i = parse(DomainIdentity, input);
    return this.database.read((sql) => readRule(sql, p, i.id));
  }
  rules(p: DomainPrincipal, input: unknown): Rule[] {
    access(p);
    const i = parse(BookEntriesInput, input);
    return this.database.read((sql) => {
      readBook(sql, p, i.bookId, "rulebook");
      const rules = sql
        .all<RuleRow>("SELECT * FROM pd_rules WHERE book_id=? ORDER BY priority DESC,id", i.bookId)
        .map(decode);
      return i.history
        ? rules
        : rules.filter(
            (r) =>
              !r.withdrawn && (!r.expiresAt || Date.parse(r.expiresAt) > Date.parse(this.now())),
          );
    });
  }
  ruleHistory(p: DomainPrincipal, input: unknown): Rule[] {
    access(p);
    const i = parse(DomainIdentity, input);
    return this.database.read((sql) => {
      const r = readRule(sql, p, i.id);
      return sql
        .all<RuleRow>(
          "SELECT v.*,r.owner_id,r.book_id,r.publisher_id FROM pd_rule_versions v JOIN pd_rules r ON r.id=v.id WHERE v.id=? ORDER BY v.version",
          r.id,
        )
        .map(decode);
    });
  }
  updateRule(p: DomainPrincipal, input: unknown): Rule {
    access(p, true);
    const i = parse(UpdateRuleSchema, input);
    return this.database.write((sql) => {
      const old = readRule(sql, p, i.id);
      readBook(sql, p, old.bookId, "rulebook", true);
      version(old.version, i.expectedVersion);
      if (old.withdrawn) fail("CONFLICT");
      const { expectedVersion: _expected, ...patch } = i;
      const r = RuleSchema.parse({
        ...old,
        ...patch,
        version: old.version + 1,
      });
      sql.run(
        "UPDATE pd_rules SET version=?,text=?,roles=?,priority=?,review_at=?,expires_at=? WHERE id=? AND version=?",
        r.version,
        r.text,
        JSON.stringify([...new Set(r.roles)].sort()),
        r.priority,
        r.reviewAt,
        r.expiresAt,
        r.id,
        old.version,
      );
      history(sql, r.id);
      return readRule(sql, p, r.id);
    });
  }
  removeRule(p: DomainPrincipal, input: unknown): Rule {
    access(p, true);
    const i = parse(DomainMutation, input);
    return this.database.write((sql) => {
      const r = readRule(sql, p, i.id);
      readBook(sql, p, r.bookId, "rulebook", true);
      version(r.version, i.expectedVersion);
      if (r.withdrawn) fail("CONFLICT");
      sql.run(
        "UPDATE pd_rules SET withdrawn=1,version=version+1 WHERE id=? AND version=?",
        r.id,
        r.version,
      );
      history(sql, r.id);
      return readRule(sql, p, r.id);
    });
  }
  renderRules(p: DomainPrincipal, input: unknown): string {
    const i = parse(DomainIdentity.extend({ role: DomainId }), input);
    return this.rules(p, { bookId: i.id })
      .filter((r) => r.roles.includes(i.role) || r.roles.includes("*"))
      .map((r) => `${r.text.replace(/\r\n?/g, "\n")}\n`)
      .join("");
  }
  reviewDue(p: DomainPrincipal, input: unknown): Rule[] {
    const i = parse(z.strictObject({ bookId: DomainId }), input);
    return this.rules(p, i).filter(
      (r) => r.reviewAt && Date.parse(r.reviewAt) <= Date.parse(this.now()),
    );
  }
}
