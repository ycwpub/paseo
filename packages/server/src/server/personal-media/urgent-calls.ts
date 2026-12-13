import { z } from "zod";
import {
  UrgentRuleSchema,
  CreateUrgentCallSchema,
  UrgentCallSchema,
  UrgentCallEventSchema,
  MediaMutationSchema,
  MediaIdSchema,
  type UrgentCall,
  type UrgentRule,
} from "@getpaseo/protocol/personal-media";
import {
  MediaError,
  PersonalMediaStore,
  readEntity,
  digest,
  encode,
  type MediaEntity,
  type PayloadRow,
} from "./store.js";
import { dateInZone } from "./time.js";
import { effect, completedEffect } from "./effects.js";

export type RuleEntity = UrgentRule & MediaEntity;
export interface UrgentCallPorts {
  availability?(input: { ownerId: string }): Promise<"available" | "unavailable">;
  dial(input: {
    ownerId: string;
    callId: string;
    attempt: number;
    title: string;
    key: string;
  }): Promise<{ externalId: string }>;
  stop(input: {
    ownerId: string;
    externalId: string;
    key: string;
    mode?: "ringing" | "all";
  }): Promise<void>;
  fallback(input: {
    ownerId: string;
    callId: string;
    title: string;
    key: string;
  }): Promise<{ receiptId: string }>;
}
const terminal = new Set(["picked_up", "completed", "canceled", "suppressed", "unknown"]);
const outcomeStates = {
  answered: "picked_up",
  declined: "fallback",
  missed: "pending",
  ring_timeout: "pending",
  failed: "pending",
} as const;
export class UrgentCallService {
  constructor(
    readonly store: PersonalMediaStore,
    readonly ports: UrgentCallPorts,
  ) {}
  private allowed(rule: RuleEntity, severity: number) {
    dateInZone(this.store.now(), rule.timezone);
    if (!rule.enabled || severity < rule.minSeverity) return false;
    if (rule.quietStartHour !== undefined && rule.quietEndHour !== undefined) {
      const hour = Number(
        new Intl.DateTimeFormat("en-US", {
          timeZone: rule.timezone,
          hour: "2-digit",
          hourCycle: "h23",
        }).format(Date.parse(this.store.now())),
      );
      const a = rule.quietStartHour,
        b = rule.quietEndHour;
      if (a === b || (a < b ? hour >= a && hour < b : hour >= a || hour < b)) return false;
    }
    return true;
  }
  createRule(raw: z.input<typeof UrgentRuleSchema>): RuleEntity {
    const input = UrgentRuleSchema.parse(raw);
    dateInZone(this.store.now(), input.timezone);
    return this.store.create("rule", {
      ...input,
      revision: 1,
      deleted: false,
      updatedAt: this.store.now(),
    });
  }
  updateRule(raw: z.input<typeof UrgentRuleSchema> & { expectedRevision: number }): RuleEntity {
    const input = UrgentRuleSchema.parse(raw);
    dateInZone(this.store.now(), input.timezone);
    return this.store.mutate<RuleEntity>("rule", raw, (old) => ({
      ...old,
      ...input,
    }));
  }
  getRule(ownerId: string, id: string): RuleEntity {
    return this.store.get("rule", ownerId, id);
  }
  listRules(input: { ownerId: string; limit?: number; offset?: number }): RuleEntity[] {
    return this.store.list("rule", input);
  }
  deleteRule(raw: z.input<typeof MediaMutationSchema>) {
    return this.store.mutate<RuleEntity>("rule", raw, (r) => ({
      ...r,
      deleted: true,
      enabled: false,
    }));
  }
  create(raw: z.input<typeof CreateUrgentCallSchema>): UrgentCall {
    const input = CreateUrgentCallSchema.parse(raw);
    return this.store.database.write((sql) => {
      const old = sql.get<PayloadRow>(
        "SELECT payload FROM personal_media_entities WHERE owner_id=? AND kind='call' AND json_extract(payload,'$.key')=?",
        input.ownerId,
        input.key,
      );
      if (old) {
        const call = JSON.parse(old.payload) as UrgentCall;
        if (call.deleted) throw new MediaError("DELETED");
        if (
          call.id !== input.id ||
          call.ruleId !== input.ruleId ||
          call.title !== input.title ||
          call.severity !== input.severity
        )
          throw new MediaError("KEY_CONFLICT");
        return call;
      }
      const rule = readEntity<RuleEntity>(sql, "rule", input.ownerId, input.ruleId);
      const now = this.store.now();
      return this.store.create(
        "call",
        UrgentCallSchema.parse({
          ...input,
          state: this.allowed(rule, input.severity) ? "pending" : "suppressed",
          attempts: 0,
          nextAt: now,
          dayKey: dateInZone(now, rule.timezone),
          fallbackState: "none",
          revision: 1,
          deleted: false,
          updatedAt: now,
        }),
      );
    });
  }
  get(ownerId: string, id: string): UrgentCall {
    return this.store.get("call", ownerId, id);
  }
  list(input: { ownerId: string; limit?: number; offset?: number }): UrgentCall[] {
    return this.store.list("call", input);
  }
  private update(call: UrgentCall, change: Partial<UrgentCall>): UrgentCall {
    return this.store.mutate<UrgentCall>(
      "call",
      { ownerId: call.ownerId, id: call.id, expectedRevision: call.revision },
      (old) => UrgentCallSchema.parse({ ...old, ...change }),
    );
  }
  event(raw: z.input<typeof UrgentCallEventSchema>): UrgentCall {
    const input = UrgentCallEventSchema.parse(raw);
    return this.store.database.write((sql) => {
      const call = readEntity<UrgentCall>(sql, "call", input.ownerId, input.id);
      const prior = sql.get<{ request: string }>(
        "SELECT request FROM personal_media_call_events WHERE owner_id=? AND call_id=? AND event_id=?",
        input.ownerId,
        input.id,
        input.eventId,
      );
      const signature = digest(input);
      if (prior) {
        if (prior.request !== signature) throw new MediaError("KEY_CONFLICT");
        return call;
      }
      const attempt = sql.get<{ external_id: string | null; outcome: string | null }>(
        "SELECT external_id,outcome FROM personal_media_call_attempts WHERE owner_id=? AND call_id=? AND attempt=?",
        input.ownerId,
        input.id,
        input.attempt,
      );
      if (!attempt || attempt.external_id !== input.externalId)
        throw new MediaError("CALL_EVENT_MISMATCH");
      let result = call;
      if (!terminal.has(call.state) && call.attempts === input.attempt) {
        if (attempt.outcome && attempt.outcome !== input.outcome)
          throw new MediaError("CALL_EVENT_CONFLICT");
        if (!attempt.outcome) {
          sql.run(
            "UPDATE personal_media_call_attempts SET outcome=? WHERE owner_id=? AND call_id=? AND attempt=?",
            input.outcome,
            input.ownerId,
            input.id,
            input.attempt,
          );
          result = this.update(call, {
            lastOutcome: input.outcome,
            state: outcomeStates[input.outcome],
            nextAt: new Date(
              Date.parse(this.store.now()) +
                readEntity<RuleEntity>(sql, "rule", input.ownerId, call.ruleId, true).spacingMs,
            ).toISOString(),
          });
        }
      }
      sql.run(
        "INSERT INTO personal_media_call_events VALUES(?,?,?,?,?)",
        input.ownerId,
        input.id,
        input.eventId,
        signature,
        encode({ attempt: input.attempt, outcome: input.outcome }),
      );
      return result;
    });
  }
  private waiting(call: UrgentCall) {
    return (
      terminal.has(call.state) ||
      call.state === "dispatching" ||
      call.fallbackState !== "none" ||
      (!["ringing", "fallback"].includes(call.state) &&
        Date.parse(call.nextAt) > Date.parse(this.store.now()))
    );
  }
  async dispatch(ownerId: string, id: string): Promise<UrgentCall> {
    const initial = this.get(ownerId, id);
    let unavailable = false;
    if (initial.state === "pending" && this.ports.availability) {
      try {
        unavailable = (await this.ports.availability({ ownerId })) === "unavailable";
      } catch (error) {
        const current = this.get(ownerId, id);
        return current.revision === initial.revision
          ? this.update(current, { state: "unknown", error: String(error).slice(0, 2000) })
          : current;
      }
    }
    const claim = this.store.database.write((sql) => {
      const call = readEntity<UrgentCall>(sql, "call", ownerId, id);
      if (this.waiting(call)) return { call, claimed: false };
      let rule: RuleEntity;
      try {
        rule = readEntity<RuleEntity>(sql, "rule", ownerId, call.ruleId);
      } catch (error) {
        if (error instanceof MediaError && error.code === "DELETED")
          return {
            call: this.update(call, { state: "suppressed" }),
            claimed: false,
          };
        throw error;
      }
      if (!this.allowed(rule, call.severity))
        return {
          call: this.update(call, { state: "suppressed" }),
          claimed: false,
        };
      if (call.state === "ringing") {
        if (
          !call.lastAttemptAt ||
          Date.parse(this.store.now()) <
            Date.parse(call.lastAttemptAt) + (rule.ringTimeoutMs ?? 45000)
        )
          return { call, claimed: false };
        return {
          call: this.event({
            ownerId,
            id,
            eventId: `timeout:${call.attempts}`,
            attempt: call.attempts,
            externalId: call.externalId!,
            outcome: "ring_timeout",
          }),
          claimed: false,
        };
      }
      if (call.state === "fallback" || unavailable)
        return {
          call: this.update(call, {
            state: "fallback",
            fallbackState: "claiming",
            ...(unavailable ? { lastOutcome: "unavailable" as const } : {}),
          }),
          claimed: true,
        };
      const now = this.store.now(),
        dayKey = dateInZone(now, rule.timezone);
      const total =
        sql.get<{ count: number }>(
          "SELECT COUNT(*) AS count FROM personal_media_call_attempts WHERE owner_id=? AND rule_id=? AND day_key=?",
          ownerId,
          rule.id,
          dayKey,
        )?.count ?? 0;
      if (call.attempts >= rule.maxAttempts || total >= rule.dailyLimit)
        return {
          call: this.update(call, {
            state: "fallback",
            fallbackState: "claiming",
          }),
          claimed: true,
        };
      const recent = sql.get<{ time: string | null }>(
        "SELECT MAX(attempted_at) AS time FROM personal_media_call_attempts WHERE owner_id=? AND rule_id=?",
        ownerId,
        rule.id,
      )?.time;
      if (recent && Date.parse(now) < Date.parse(recent) + rule.spacingMs)
        return {
          call: this.update(call, {
            nextAt: new Date(Date.parse(recent) + rule.spacingMs).toISOString(),
          }),
          claimed: false,
        };
      sql.run(
        "INSERT INTO personal_media_call_attempts(owner_id,call_id,attempt,rule_id,day_key,attempted_at) VALUES(?,?,?,?,?,?)",
        ownerId,
        id,
        call.attempts + 1,
        rule.id,
        dayKey,
        now,
      );
      return {
        call: this.update(call, {
          state: "dispatching",
          attempts: call.attempts + 1,
          dayKey,
          lastAttemptAt: now,
          nextAt: new Date(Date.parse(now) + rule.spacingMs).toISOString(),
        }),
        claimed: true,
      };
    });
    const claimed = claim.call;
    if (initial.state === "ringing" && claimed.state !== "ringing" && initial.externalId)
      await this.stop({ ...claimed, externalId: initial.externalId });
    if (!claim.claimed) return claimed;
    if (claimed.state === "fallback" && claimed.fallbackState === "claiming")
      return this.deliverFallback(claimed);
    if (claimed.state !== "dispatching") return claimed;
    const key = `urgent-dial:${digest([ownerId, id, claimed.attempts])}`;
    // Only the revision which made the claim can initiate the side effect.
    if (
      this.store.database.read((sql) =>
        sql.get(
          "SELECT key FROM personal_media_receipts WHERE owner_id=? AND kind='call.dial' AND key=?",
          ownerId,
          key,
        ),
      )
    )
      return this.get(ownerId, id);
    try {
      const dialResult = await effect(
        this.store,
        ownerId,
        "call.dial",
        key,
        { attempt: claimed.attempts },
        async () => {
          if (claimed.externalId)
            await this.ports.stop({
              ownerId,
              externalId: claimed.externalId,
              key: `${key}:previous`,
            });
          const response = await this.ports.dial({
            ownerId,
            callId: id,
            attempt: claimed.attempts,
            title: claimed.title,
            key,
          });
          MediaIdSchema.parse(response.externalId);
          this.store.database.write((sql) =>
            sql.run(
              "UPDATE personal_media_call_attempts SET external_id=? WHERE owner_id=? AND call_id=? AND attempt=?",
              response.externalId,
              ownerId,
              id,
              claimed.attempts,
            ),
          );
          const current = this.store.database.read((sql) =>
            readEntity<UrgentCall>(sql, "call", ownerId, id, true),
          );
          if (current.revision !== claimed.revision) {
            try {
              await this.ports.stop({
                ownerId,
                externalId: response.externalId,
                key: `${key}:late`,
              });
            } catch (error) {
              this.store.database.write((sql) => {
                const latest = readEntity<UrgentCall>(sql, "call", ownerId, id, true);
                this.store.put(sql, "call", {
                  ...latest,
                  externalId: response.externalId,
                  error: `Stop uncertain: ${String(
                    error instanceof Error ? error.message : error,
                  ).slice(0, 1900)}`,
                  revision: latest.revision + 1,
                  updatedAt: this.store.now(),
                });
              });
            }
          }
          return response;
        },
        () => {
          if (this.get(ownerId, id).revision !== claimed.revision)
            throw new MediaError("CALL_CHANGED");
        },
      );
      return this.store.database.write((sql) => {
        sql.run(
          "UPDATE personal_media_call_attempts SET external_id=? WHERE owner_id=? AND call_id=? AND attempt=?",
          dialResult.externalId,
          ownerId,
          id,
          claimed.attempts,
        );
        const current = readEntity<UrgentCall>(sql, "call", ownerId, id, true);
        if (current.revision !== claimed.revision) return current;
        return this.update(current, { state: "ringing", externalId: dialResult.externalId });
      });
    } catch (error) {
      const current = this.store.database.read((sql) =>
        readEntity<UrgentCall>(sql, "call", ownerId, id, true),
      );
      if (current.revision === claimed.revision)
        return this.update(current, {
          state: "unknown",
          error: String(error instanceof Error ? error.message : error).slice(0, 2000),
        });
      // A completed provider response after pickup/cancel must be stopped, not resurrected.
      return current;
    }
  }
  private async deliverFallback(call: UrgentCall): Promise<UrgentCall> {
    const key = `urgent-fallback:${digest([call.ownerId, call.id])}`;
    try {
      if (call.externalId)
        await this.ports.stop({
          ownerId: call.ownerId,
          externalId: call.externalId,
          key: `${key}:stop`,
        });
      await effect(
        this.store,
        call.ownerId,
        "call.fallback",
        key,
        { title: call.title },
        () =>
          this.ports.fallback({
            ownerId: call.ownerId,
            callId: call.id,
            title: call.title,
            key,
          }),
        () => {
          if (this.get(call.ownerId, call.id).revision !== call.revision)
            throw new MediaError("CALL_CHANGED");
        },
      );
      return this.update(this.get(call.ownerId, call.id), {
        state: "completed",
        fallbackState: "sent",
      });
    } catch (error) {
      const current = this.get(call.ownerId, call.id);
      return current.revision === call.revision
        ? this.update(current, {
            state: "unknown",
            fallbackState: "unknown",
            error: String(error instanceof Error ? error.message : error).slice(0, 2000),
          })
        : current;
    }
  }
  async pickup(
    raw: z.input<typeof MediaMutationSchema> & { deviceId: string },
  ): Promise<UrgentCall> {
    const input = MediaMutationSchema.extend({
      deviceId: z.string().min(1).max(200),
    }).parse(raw);
    const call = this.get(input.ownerId, input.id);
    if (call.pickupDeviceId) {
      if (call.pickupDeviceId === input.deviceId) return call;
      throw new MediaError("PICKUP_CLAIMED");
    }
    if (!["dispatching", "ringing"].includes(call.state)) throw new MediaError("INVALID_STATE");
    const claimed = this.store.mutate<UrgentCall>("call", input, (c) => ({
      ...c,
      state: "picked_up",
      pickupDeviceId: input.deviceId,
    }));
    await this.stop(claimed);
    return this.get(input.ownerId, input.id);
  }
  async reconcile(raw: z.input<typeof MediaMutationSchema>): Promise<UrgentCall> {
    const input = MediaMutationSchema.parse(raw);
    const call = this.store.database.read((sql) =>
      readEntity<UrgentCall>(sql, "call", input.ownerId, input.id, true),
    );
    if (call.revision !== input.expectedRevision) throw new MediaError("REVISION_CONFLICT");
    const fallback = call.fallbackState !== "none";
    const key = fallback
      ? `urgent-fallback:${digest([input.ownerId, input.id])}`
      : `urgent-dial:${digest([input.ownerId, input.id, call.attempts])}`;
    const result = completedEffect(
      this.store,
      input.ownerId,
      fallback ? "call.fallback" : "call.dial",
      key,
      fallback ? { title: call.title } : { attempt: call.attempts },
      fallback ? z.object({ receiptId: MediaIdSchema }) : z.object({ externalId: MediaIdSchema }),
    );
    if (!result) throw new MediaError("EFFECT_UNKNOWN");
    if ("externalId" in result)
      this.store.database.write((sql) =>
        sql.run(
          "UPDATE personal_media_call_attempts SET external_id=? WHERE owner_id=? AND call_id=? AND attempt=?",
          result.externalId,
          input.ownerId,
          input.id,
          call.attempts,
        ),
      );
    if (call.deleted || ["picked_up", "canceled", "suppressed"].includes(call.state)) {
      if ("externalId" in result)
        await this.ports.stop({
          ownerId: input.ownerId,
          externalId: result.externalId,
          key: `${key}:reconcile-stop`,
        });
      return this.store.database.read((sql) =>
        readEntity<UrgentCall>(sql, "call", input.ownerId, input.id, true),
      );
    }
    if (["ringing", "completed"].includes(call.state)) return call;
    return this.update(
      call,
      "externalId" in result
        ? { state: "ringing", externalId: result.externalId, error: undefined }
        : { state: "completed", fallbackState: "sent", error: undefined },
    );
  }
  async complete(
    raw: z.input<typeof MediaMutationSchema> & { deviceId: string },
  ): Promise<UrgentCall> {
    const input = MediaMutationSchema.extend({ deviceId: z.string().min(1).max(200) }).parse(raw);
    const call = this.get(input.ownerId, input.id);
    if (call.state !== "picked_up" || call.pickupDeviceId !== input.deviceId)
      throw new MediaError("PICKUP_CLAIMED");
    return this.store.mutate<UrgentCall>("call", input, (c) => ({ ...c, state: "completed" }));
  }
  async cancel(raw: z.input<typeof MediaMutationSchema>): Promise<UrgentCall> {
    const input = MediaMutationSchema.parse(raw),
      call = this.get(input.ownerId, input.id);
    if (call.state === "canceled") {
      await this.stop(call);
      return this.get(input.ownerId, input.id);
    }
    const canceled = this.store.mutate<UrgentCall>("call", input, (c) => ({
      ...c,
      state: "canceled",
    }));
    await this.stop(canceled);
    return this.get(input.ownerId, input.id);
  }
  private async stop(call: UrgentCall) {
    if (!call.externalId) return;
    try {
      await this.ports.stop({
        ownerId: call.ownerId,
        externalId: call.externalId,
        mode: call.state === "picked_up" ? "ringing" : "all",
        key: `stop:${digest([call.ownerId, call.id, call.externalId])}`,
      });
    } catch (error) {
      this.update(this.get(call.ownerId, call.id), {
        error: `Stop uncertain: ${String(error instanceof Error ? error.message : error).slice(
          0,
          1900,
        )}`,
      });
    }
  }
  async delete(raw: z.input<typeof MediaMutationSchema>) {
    const call = await this.cancel(raw);
    return this.update(call, { deleted: true, title: "Deleted call" });
  }
}
