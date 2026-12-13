import { z } from "zod";
import { MediaIdSchema, EffectHealthSchema } from "@getpaseo/protocol/personal-media";
import { MediaError, PersonalMediaStore, digest, encode } from "./store.js";

// Claims are committed before awaiting existing services. Unknown outcomes require reconciliation.
export async function effect<T>(
  store: PersonalMediaStore,
  ownerId: string,
  kind: string,
  key: string,
  request: unknown,
  execute: () => Promise<T>,
  check: () => void = () => {},
): Promise<T> {
  const signature = digest(request);
  const prior = store.database.write((sql) => {
    const row = sql.get<{ request: string; payload: string }>(
      "SELECT request,payload FROM personal_media_receipts WHERE owner_id=? AND kind=? AND key=?",
      ownerId,
      kind,
      key,
    );
    if (row) {
      if (row.request !== signature) throw new MediaError("KEY_CONFLICT");
      const saved = JSON.parse(row.payload);
      if (saved.status !== "done")
        throw new MediaError(saved.status === "unknown" ? "EFFECT_UNKNOWN" : "EFFECT_IN_PROGRESS");
      check();
      return { result: saved.result as T };
    }
    check();
    sql.run(
      "INSERT INTO personal_media_receipts VALUES(?,?,?,?,?)",
      ownerId,
      kind,
      key,
      signature,
      encode({ status: "claiming" }),
    );
    return undefined;
  });
  if (prior) return prior.result;
  let result: T | undefined;
  try {
    result = await execute();
    store.database.write((sql) => {
      check();
      sql.run(
        "UPDATE personal_media_receipts SET payload=? WHERE owner_id=? AND kind=? AND key=?",
        encode({ status: "done", result }),
        ownerId,
        kind,
        key,
      );
    });
    return result;
  } catch (error) {
    store.database.write((sql) => {
      sql.run(
        "UPDATE personal_media_receipts SET payload=? WHERE owner_id=? AND kind=? AND key=?",
        encode({
          status: "unknown",
          ...(result === undefined ? {} : { result }),
        }),
        ownerId,
        kind,
        key,
      );
    });
    throw error;
  }
}

export interface EffectReconciliationPort {
  // Query the existing provider by its idempotency key. This must not send a new effect.
  probe(input: {
    ownerId: string;
    kind: string;
    key: string;
    requestHash: string;
    result?: unknown;
  }): Promise<{ status: "done"; result: unknown } | { status: "unknown" }>;
}
export function completedEffect<T extends z.ZodType>(
  store: PersonalMediaStore,
  ownerId: string,
  kind: string,
  key: string,
  request: unknown,
  schema: T,
): z.output<T> | undefined {
  return store.database.read((sql) => {
    const row = sql.get<{ request: string; payload: string }>(
      "SELECT request,payload FROM personal_media_receipts WHERE owner_id=? AND kind=? AND key=?",
      ownerId,
      kind,
      key,
    );
    if (!row) return undefined;
    if (row.request !== digest(request)) throw new MediaError("KEY_CONFLICT");
    const saved = JSON.parse(row.payload);
    return saved.status === "done" ? schema.parse(saved.result) : undefined;
  });
}
export async function reconcileEffect(
  store: PersonalMediaStore,
  raw: { ownerId: string; kind: string; key: string },
  port: EffectReconciliationPort,
) {
  const input = z
    .object({ ownerId: MediaIdSchema, kind: MediaIdSchema, key: MediaIdSchema })
    .parse(raw);
  const read = () =>
    store.database.read((sql) =>
      sql.get<{ request: string; payload: string }>(
        "SELECT request,payload FROM personal_media_receipts WHERE owner_id=? AND kind=? AND key=?",
        input.ownerId,
        input.kind,
        input.key,
      ),
    );
  const row = read();
  if (!row) throw new MediaError("NOT_FOUND");
  const saved = JSON.parse(row.payload);
  const health = (status: unknown) =>
    EffectHealthSchema.parse({
      kind: input.kind,
      key: input.key,
      requestHash: row.request,
      status,
    });
  if (saved.status === "done") return health("done");
  if (!["claiming", "unknown"].includes(saved.status)) throw new MediaError("NOT_AN_EFFECT");
  const result = await port.probe({
    ...input,
    requestHash: row.request,
    result: saved.result,
  });
  const status = z.enum(["done", "unknown"]).parse(result.status);
  const payload =
    status === "done"
      ? {
          status,
          result: (input.kind === "call.dial"
            ? z.object({ externalId: MediaIdSchema })
            : z.object({ receiptId: MediaIdSchema })
          ).parse("result" in result ? result.result : undefined),
        }
      : { ...saved, status };
  return store.database.write((sql) => {
    const current = read();
    if (!current || current.request !== row.request || current.payload !== row.payload)
      throw new MediaError("REVISION_CONFLICT");
    sql.run(
      "UPDATE personal_media_receipts SET payload=? WHERE owner_id=? AND kind=? AND key=?",
      encode(payload),
      input.ownerId,
      input.kind,
      input.key,
    );
    return health(status);
  });
}
