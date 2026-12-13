export type PersonalTaskErrorCode =
  | "NOT_FOUND"
  | "FORBIDDEN"
  | "REVISION_CONFLICT"
  | "INVALID_INPUT"
  | "INVALID_STATE"
  | "DEPENDENCY_CYCLE"
  | "DEPENDENCY_BLOCKED"
  | "IDEMPOTENCY_CONFLICT"
  | "EVIDENCE_REQUIRED"
  | "STALE_RUN";

export class PersonalTaskError extends Error {
  constructor(
    readonly code: PersonalTaskErrorCode,
    readonly entityId: string,
    message: string,
    readonly expectedRevision?: number,
    readonly actualRevision?: number,
  ) {
    super(message);
    this.name = "PersonalTaskError";
  }
}
