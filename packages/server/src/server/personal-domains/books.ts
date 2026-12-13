import { z } from "zod";
import {
  BookSchema,
  CreateBookSchema,
  UpdateBookSchema,
  DomainIdentity,
  DomainMutation,
  DomainEmpty,
  type Book,
  type DomainPrincipal,
} from "../../../../protocol/src/personal-domains.js";
import type { ReadSql } from "../database/index.js";
import {
  DomainService,
  access,
  parse,
  owned,
  version,
  available,
  fail,
  removeRow,
} from "./core.js";

interface BookRow {
  id: string;
  owner_id: string;
  version: number;
  title: string;
  kind: string;
  self_write: number;
}
function decode(r: BookRow): Book {
  return BookSchema.parse({
    id: r.id,
    ownerId: r.owner_id,
    version: r.version,
    title: r.title,
    kind: r.kind,
    selfWrite: !!r.self_write,
  });
}
export function readBook(
  sql: ReadSql,
  p: DomainPrincipal,
  id: string,
  kind?: Book["kind"],
  write = false,
): Book {
  const book = decode(owned(sql.get<BookRow>("SELECT * FROM pd_books WHERE id=?", id), p));
  if (kind && book.kind !== kind) fail("INVALID_INPUT", "Wrong book kind");
  if (write && p.actorId !== p.ownerId && !book.selfWrite)
    fail("FORBIDDEN", "Book self-write is disabled");
  return book;
}
export function ownerOnly(p: DomainPrincipal): void {
  if (p.actorId !== p.ownerId) fail("FORBIDDEN");
}
export class BookStore extends DomainService {
  create(p: DomainPrincipal, input: unknown): Book {
    access(p, true);
    ownerOnly(p);
    const i = parse(CreateBookSchema, input);
    return this.database.write((sql) => {
      available(sql, "pd_books", i.id);
      sql.run(
        "INSERT INTO pd_books VALUES(?,?,?,?,?,?)",
        i.id,
        p.ownerId,
        1,
        i.title,
        i.kind,
        +i.selfWrite,
      );
      return readBook(sql, p, i.id);
    });
  }
  get(p: DomainPrincipal, input: unknown): Book {
    access(p);
    const i = parse(DomainIdentity, input);
    return this.database.read((sql) => readBook(sql, p, i.id));
  }
  list(p: DomainPrincipal, input: unknown): Book[] {
    access(p);
    parse(DomainEmpty, input);
    return this.database.read((sql) =>
      sql
        .all<BookRow>("SELECT * FROM pd_books WHERE owner_id=? ORDER BY id", p.ownerId)
        .map(decode),
    );
  }
  update(p: DomainPrincipal, input: unknown): Book {
    access(p, true);
    ownerOnly(p);
    const i = parse(UpdateBookSchema, input);
    return this.database.write((sql) => {
      const b = readBook(sql, p, i.id);
      version(b.version, i.expectedVersion);
      sql.run(
        "UPDATE pd_books SET title=?,self_write=?,version=version+1 WHERE id=? AND version=?",
        i.title ?? b.title,
        +(i.selfWrite ?? b.selfWrite),
        b.id,
        b.version,
      );
      return readBook(sql, p, b.id);
    });
  }
  remove(p: DomainPrincipal, input: unknown) {
    access(p, true);
    ownerOnly(p);
    const i = parse(DomainMutation, input);
    return this.database.write((sql) => {
      const b = readBook(sql, p, i.id);
      version(b.version, i.expectedVersion);
      if (
        sql.get("SELECT id FROM pd_facts WHERE book_id=?", b.id) ||
        sql.get("SELECT id FROM pd_rules WHERE book_id=?", b.id)
      )
        fail("IN_USE");
      removeRow(sql, "pd_books", b.id, b.version);
      return { id: b.id, version: b.version + 1, removed: true };
    });
  }
}
export const BookEntriesInput = z.strictObject({
  bookId: DomainIdentity.shape.id,
  history: z.boolean().default(false),
});
