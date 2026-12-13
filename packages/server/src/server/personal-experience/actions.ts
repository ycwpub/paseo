import { randomUUID } from "node:crypto";
import {
  RegisterExperienceActionSchema,
  type ExperienceAction,
  type ExperienceActionApi,
  type ExperiencePrincipal,
  type ExperienceSubmission,
} from "../../../../protocol/src/personal-experience.js";
import type { DaemonDatabase, ReadSql, WriteSql } from "../database/index.js";

export interface ExperienceActionSource {
  cardId: string;
  conversationId: string;
  version: string;
  trusted: boolean;
  expiresAt: number;
}
export interface ExperienceActionPorts {
  // Parent-owned registry lookup. Never construct this authority from wire fields.
  source(
    principal: ExperiencePrincipal,
    submission: ExperienceSubmission,
  ): ExperienceActionSource | undefined;
  authorize(principal: ExperiencePrincipal, action: ExperienceAction): Promise<boolean>;
  // not_sent is a definite no-side-effect result; exceptions and ambiguity mean unknown.
  deliver(
    principal: ExperiencePrincipal,
    input: { action: ExperienceAction; submission: ExperienceSubmission; idempotencyKey: string },
  ): Promise<{ outcome: "sent" | "not_sent" | "unknown" }>;
}
interface Row {
  payload: string;
}
function fail(code: string): never {
  throw new Error(code);
}
function read<T>(row?: Row): T {
  if (!row) fail("NOT_FOUND");
  return JSON.parse(row.payload) as T;
}
export class ExperienceActionService {
  constructor(
    private readonly database: DaemonDatabase,
    private readonly ports: ExperienceActionPorts,
    private readonly now = Date.now,
  ) {}
  private auth(principal: ExperiencePrincipal) {
    if (!principal.ownerId || !principal.scopes.includes("experience:send")) fail("FORBIDDEN");
  }
  private action(sql: ReadSql, principal: ExperiencePrincipal, id: string) {
    return read<ExperienceAction>(
      sql.get<Row>(
        "SELECT payload FROM experience_actions WHERE id = ? AND owner_id = ?",
        id,
        principal.ownerId,
      ),
    );
  }
  private submission(sql: ReadSql, principal: ExperiencePrincipal, id: string) {
    return read<ExperienceSubmission>(
      sql.get<Row>(
        "SELECT payload FROM experience_submissions WHERE id = ? AND owner_id = ? AND mode = 'live'",
        id,
        principal.ownerId,
      ),
    );
  }
  private source(principal: ExperiencePrincipal, submission: ExperienceSubmission) {
    const source = this.ports.source(principal, structuredClone(submission));
    if (source?.trusted !== true) fail("UNTRUSTED_SOURCE");
    if (!source.version || source.cardId !== submission.cardId || !source.conversationId)
      fail("SOURCE_CHANGED");
    if (!Number.isFinite(source.expiresAt) || source.expiresAt <= this.now()) fail("EXPIRED");
    return source;
  }
  private save(sql: WriteSql, action: ExperienceAction) {
    sql.run(
      "UPDATE experience_actions SET payload = ? WHERE id = ?",
      JSON.stringify(action),
      action.id,
    );
    return action;
  }
  register(
    principal: ExperiencePrincipal,
    raw: Parameters<ExperienceActionApi["register"]>[0],
  ): ExperienceAction {
    this.auth(principal);
    const input = RegisterExperienceActionSchema.parse(raw);
    return this.database.write((sql) => {
      const submission = this.submission(sql, principal, input.submissionId);
      const existing = sql.get<Row>(
        "SELECT payload FROM experience_actions WHERE owner_id = ? AND client_id = ?",
        principal.ownerId,
        input.clientActionId,
      );
      if (existing) {
        const action = read<ExperienceAction>(existing);
        if (action.submissionId !== input.submissionId) fail("IDEMPOTENCY_CONFLICT");
        return action;
      }
      const source = this.source(principal, submission);
      const card = read<{ conversationId: string }>(
        sql.get<Row>(
          "SELECT payload FROM experience_cards WHERE id = ? AND owner_id = ? AND mode = 'live'",
          submission.cardId,
          principal.ownerId,
        ),
      );
      if (card.conversationId !== source.conversationId) fail("SOURCE_CHANGED");
      const action: ExperienceAction = {
        id: randomUUID(),
        submissionId: submission.id,
        conversationId: source.conversationId,
        sourceVersion: source.version,
        state: "pending",
        attempts: 0,
        createdAt: this.now(),
        updatedAt: this.now(),
      };
      sql.run(
        "INSERT INTO experience_actions(id,owner_id,submission_id,client_id,payload) VALUES(?,?,?,?,?)",
        action.id,
        principal.ownerId,
        submission.id,
        input.clientActionId,
        JSON.stringify(action),
      );
      return action;
    });
  }
  get(principal: ExperiencePrincipal, id: string) {
    this.auth(principal);
    return this.database.read((sql) => this.action(sql, principal, id));
  }
  cancel(principal: ExperiencePrincipal, id: string) {
    this.auth(principal);
    return this.database.write((sql) => {
      const action = this.action(sql, principal, id);
      if (action.state === "unknown" || action.state === "in_flight") fail("ACTION_UNCERTAIN");
      if (action.state === "sent" || action.state === "cancelled") return action;
      return this.save(sql, { ...action, state: "cancelled", updatedAt: this.now() });
    });
  }
  // Call only after the parent has established exclusive ownership of the previous worker.
  recoverInterrupted(principal: ExperiencePrincipal) {
    this.auth(principal);
    return this.database.write((sql) => {
      let count = 0;
      for (const row of sql.all<Row>(
        "SELECT payload FROM experience_actions WHERE owner_id = ?",
        principal.ownerId,
      )) {
        const action = read<ExperienceAction>(row);
        if (action.state === "in_flight") {
          this.save(sql, { ...action, state: "unknown", updatedAt: this.now() });
          count++;
        }
      }
      return count;
    });
  }
  async deliver(principal: ExperiencePrincipal, id: string): Promise<ExperienceAction> {
    this.auth(principal);
    const initial = this.get(principal, id);
    if (!["pending", "retryable"].includes(initial.state)) return initial;
    if (!(await this.ports.authorize(principal, structuredClone(initial)))) fail("FORBIDDEN");
    this.auth(principal);
    const prepared = this.database.write((sql) => {
      const action = this.action(sql, principal, id);
      if (!["pending", "retryable"].includes(action.state)) return { action };
      const submission = this.submission(sql, principal, action.submissionId);
      const source = this.source(principal, submission);
      if (
        source.version !== action.sourceVersion ||
        source.conversationId !== action.conversationId
      )
        fail("SOURCE_CHANGED");
      const card = read<{ conversationId: string }>(
        sql.get<Row>(
          "SELECT payload FROM experience_cards WHERE id = ? AND owner_id = ? AND mode = 'live'",
          submission.cardId,
          principal.ownerId,
        ),
      );
      if (card.conversationId !== action.conversationId) fail("SOURCE_CHANGED");
      return {
        action: this.save(sql, {
          ...action,
          state: "in_flight",
          attempts: action.attempts + 1,
          updatedAt: this.now(),
        }),
        submission,
      };
    });
    if (!prepared.submission) return prepared.action;
    let state: ExperienceAction["state"] = "unknown";
    try {
      const result = await this.ports.deliver(principal, {
        action: structuredClone(prepared.action),
        submission: structuredClone(prepared.submission),
        idempotencyKey: id,
      });
      if (result.outcome === "sent") state = "sent";
      else if (result.outcome === "not_sent") state = "retryable";
    } catch {
      /* A thrown transport cannot prove that nothing was delivered. */
    }
    return this.database.write((sql) => {
      const current = this.action(sql, principal, id);
      if (current.state !== "in_flight" || current.attempts !== prepared.action.attempts)
        return current;
      return this.save(sql, { ...current, state, updatedAt: this.now() });
    });
  }
}
export function bindExperienceActionApi(
  service: ExperienceActionService,
  principal: ExperiencePrincipal,
): ExperienceActionApi {
  return {
    register: async (input) => service.register(principal, input),
    get: async (id) => service.get(principal, id),
    deliver: (id) => service.deliver(principal, id),
    cancel: async (id) => service.cancel(principal, id),
  };
}
