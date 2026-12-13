import { z } from "zod";
import {
  DomainPrincipalSchema,
  type DomainPrincipal,
  DomainErrorCode,
} from "../../../../protocol/src/personal-domains.js";
import type { DaemonDatabase, ReadSql, WriteSql } from "../database/index.js";

export class PersonalDomainError extends Error {
  constructor(
    readonly code: z.infer<typeof DomainErrorCode>,
    message: string = code,
  ) {
    super(`${code}: ${message}`);
    this.name = "PersonalDomainError";
  }
}
export function fail(code: z.infer<typeof DomainErrorCode>, message?: string): never {
  throw new PersonalDomainError(code, message);
}
export function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) fail("INVALID_INPUT", result.error.message);
  return result.data;
}
export function access(principal: DomainPrincipal, write = false): void {
  const p = parse(DomainPrincipalSchema, principal);
  if (p.scope !== "personal" || !p.permissions.includes(write ? "domains.write" : "domains.read"))
    fail("FORBIDDEN");
}
export function owned<T extends { owner_id: string }>(row: T | undefined, p: DomainPrincipal): T {
  if (!row) fail("NOT_FOUND");
  if (row.owner_id !== p.ownerId) fail("FORBIDDEN");
  return row;
}
export function version(actual: number, expected: number): void {
  if (actual !== expected) fail("CONFLICT");
}
export function available(sql: ReadSql, table: DomainTable, id: string): void {
  if (sql.get(`SELECT id FROM ${table} WHERE id = ?`, id)) fail("CONFLICT", "ID already exists");
}
export type DomainTable =
  | "pd_directions"
  | "pd_goals"
  | "pd_books"
  | "pd_facts"
  | "pd_rules"
  | "pd_tones"
  | "pd_pages"
  | "ph_grants"
  | "ph_intakes"
  | "ph_workouts"
  | "ph_profiles";
export function removeRow(sql: WriteSql, table: DomainTable, id: string, expected: number): void {
  if (sql.run(`DELETE FROM ${table} WHERE id = ? AND version = ?`, id, expected).changes !== 1)
    fail("CONFLICT");
}
export interface DomainOptions {
  now?: () => string;
}
export class DomainService {
  readonly now: () => string;
  constructor(
    readonly database: DaemonDatabase,
    options: DomainOptions = {},
  ) {
    this.now = options.now ?? (() => new Date().toISOString());
  }
}
