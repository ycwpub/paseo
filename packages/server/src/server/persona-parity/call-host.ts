import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import {
  NativeCallRegistrationSchema,
  NativeCallResponseSchema,
  NativeCallSignalSchema,
} from "@getpaseo/protocol/persona-rpc";
import type { DaemonDatabase, SchemaModule } from "../database/index.js";
import type { NativeAdmission } from "./native-admission.js";
import type { PersonaAuthority } from "./runtime.js";
import type { UrgentCallPorts, UrgentCallService } from "../personal-media/urgent-calls.js";
import type { UrgentCall } from "@getpaseo/protocol/personal-media";

export const callHostSchema: SchemaModule = {
  name: "persona_native_calls",
  migrations: [
    {
      up(sql) {
        sql.exec(`
CREATE TABLE persona_call_devices(owner TEXT NOT NULL,device TEXT NOT NULL,registration TEXT NOT NULL,PRIMARY KEY(owner,device));
CREATE TABLE persona_call_bindings(owner TEXT NOT NULL,call_id TEXT NOT NULL,conversation TEXT NOT NULL,PRIMARY KEY(owner,call_id));
CREATE TABLE persona_call_attempts(owner TEXT NOT NULL,call_id TEXT NOT NULL,attempt INTEGER NOT NULL,id TEXT NOT NULL UNIQUE,state TEXT NOT NULL,winner TEXT,expires INTEGER NOT NULL,PRIMARY KEY(owner,call_id,attempt));
CREATE TABLE persona_call_signals(id TEXT PRIMARY KEY,owner TEXT NOT NULL,device TEXT NOT NULL,external_id TEXT NOT NULL,payload TEXT NOT NULL,ack INTEGER NOT NULL DEFAULT 0);
CREATE TABLE persona_call_callbacks(owner TEXT NOT NULL,device TEXT NOT NULL,event_id TEXT NOT NULL,fingerprint TEXT NOT NULL,PRIMARY KEY(owner,device,event_id));`);
      },
    },
    {
      up(sql) {
        sql.exec(
          "ALTER TABLE persona_call_callbacks ADD COLUMN state TEXT NOT NULL DEFAULT 'completed'",
        );
      },
    },
  ],
};
interface Attempt {
  owner: string;
  call_id: string;
  attempt: number;
  id: string;
  state: string;
  winner: string | null;
  expires: number;
}
type Signal = z.infer<typeof NativeCallSignalSchema>;
function fail(message: string): never {
  throw Object.assign(new Error(message), { code: "CONFLICT" });
}

/** Native clients deliver these signals through their existing notification and session voice APIs. */
export class NativeSessionCalls implements UrgentCallPorts {
  private sweepJob?: Promise<void>;
  private readonly callbacks = new Set<string>();
  constructor(
    readonly options: {
      database: DaemonDatabase;
      admission: () => NativeAdmission;
      calls: () => UrgentCallService;
      assertOwner(owner: string): void;
      assertConversation(owner: string, conversation: string): void;
      now?: () => number;
      receiptTimeoutMs?: number;
    },
  ) {}
  private now() {
    return (this.options.now ?? Date.now)();
  }
  private device(principal: string) {
    const identity = this.options.admission().resolve(principal);
    if (!identity) fail("Enrolled live native device required");
    this.options.assertOwner(identity.ownerId);
    return identity;
  }
  register(principal: string, raw: unknown) {
    const identity = this.device(principal),
      registration = NativeCallRegistrationSchema.parse(raw);
    this.options.database.write((sql) =>
      sql.run(
        "INSERT INTO persona_call_devices VALUES(?,?,?) ON CONFLICT(owner,device) DO UPDATE SET registration=excluded.registration",
        identity.ownerId,
        identity.deviceId,
        JSON.stringify(registration),
      ),
    );
    return registration;
  }
  private conversation(owner: string, call: string) {
    this.options.assertOwner(owner);
    const row = this.options.database.read((sql) =>
      sql.get<{ conversation: string }>(
        "SELECT conversation FROM persona_call_bindings WHERE owner=? AND call_id=?",
        owner,
        call,
      ),
    );
    if (!row) fail("Call must bind its original Assistant conversation before dispatch");
    this.options.assertConversation(owner, row.conversation);
    return row.conversation;
  }
  bind(authority: PersonaAuthority, raw: unknown) {
    if (
      authority.principalId !== "owner" ||
      !authority.allows("daemon.manage") ||
      !authority.allows("workspace.write")
    )
      fail("Original owner call authority required");
    const input = z
      .strictObject({ id: z.string().min(1).max(128), conversationId: z.string().min(1).max(128) })
      .parse(raw);
    this.options.assertOwner(authority.principalId);
    this.options.assertConversation(authority.principalId, input.conversationId);
    const call = this.options.calls().get(authority.principalId, input.id);
    this.options.database.write((sql) => {
      const prior = sql.get<{ conversation: string }>(
        "SELECT conversation FROM persona_call_bindings WHERE owner=? AND call_id=?",
        authority.principalId,
        call.id,
      );
      if (prior && prior.conversation !== input.conversationId)
        fail("Original call target is immutable");
      sql.run(
        "INSERT OR IGNORE INTO persona_call_bindings VALUES(?,?,?)",
        authority.principalId,
        call.id,
        input.conversationId,
      );
    });
    return { id: call.id, conversationId: input.conversationId };
  }
  private devices(owner: string, capability: "ringing" | "notifications") {
    this.options.assertOwner(owner);
    return this.options.database
      .read((sql) =>
        sql.all<{ device: string; registration: string }>(
          "SELECT device,registration FROM persona_call_devices WHERE owner=?",
          owner,
        ),
      )
      .filter((row) => {
        const registration = NativeCallRegistrationSchema.parse(JSON.parse(row.registration));
        return (
          registration[capability] &&
          (capability !== "ringing" || registration.voice) &&
          this.options.admission().resolve(`device:${row.device}`)?.ownerId === owner
        );
      })
      .map((row) => row.device);
  }
  async availability({ ownerId }: { ownerId: string }) {
    return this.devices(ownerId, "ringing").length
      ? ("available" as const)
      : ("unavailable" as const);
  }
  private signal(
    attempt: Attempt,
    device: string,
    kind: Signal["kind"],
    title: string,
    expiresAt = attempt.expires,
  ) {
    const conversationId = this.conversation(attempt.owner, attempt.call_id);
    const id = createHash("sha256")
      .update(JSON.stringify([attempt.id, device, kind]))
      .digest("hex");
    const signal = NativeCallSignalSchema.parse({
      id,
      callId: attempt.call_id,
      conversationId,
      attempt: attempt.attempt,
      kind,
      title,
      mode: "call",
      expiresAt,
    });
    this.options.database.write((sql) =>
      sql.run(
        "INSERT OR IGNORE INTO persona_call_signals(id,owner,device,external_id,payload) VALUES(?,?,?,?,?)",
        id,
        attempt.owner,
        device,
        attempt.id,
        JSON.stringify(signal),
      ),
    );
    return signal;
  }
  private attempt(owner: string, id: string) {
    const attempt = this.options.database.read((sql) =>
      sql.get<Attempt>("SELECT * FROM persona_call_attempts WHERE owner=? AND id=?", owner, id),
    );
    if (!attempt) fail("Original call attempt unavailable");
    this.conversation(owner, attempt.call_id);
    return attempt;
  }
  async dial(input: {
    ownerId: string;
    callId: string;
    attempt: number;
    title: string;
    key: string;
  }) {
    this.conversation(input.ownerId, input.callId);
    const devices = this.devices(input.ownerId, "ringing");
    if (!devices.length) fail("No enrolled device can ring");
    const call = this.options.calls().get(input.ownerId, input.callId);
    const rule = this.options.calls().getRule(input.ownerId, call.ruleId);
    const attempt = this.options.database.write((sql) => {
      const old = sql.get<Attempt>(
        "SELECT * FROM persona_call_attempts WHERE owner=? AND call_id=? AND attempt=?",
        input.ownerId,
        input.callId,
        input.attempt,
      );
      if (old) return old;
      const value: Attempt = {
        owner: input.ownerId,
        call_id: input.callId,
        attempt: input.attempt,
        id: randomUUID(),
        state: "invited",
        winner: null,
        expires: this.now() + (rule.ringTimeoutMs ?? 45000),
      };
      sql.run(
        "INSERT INTO persona_call_attempts VALUES(?,?,?,?,?,?,?)",
        value.owner,
        value.call_id,
        value.attempt,
        value.id,
        value.state,
        value.winner,
        value.expires,
      );
      for (const device of devices) {
        this.signal(value, device, "ring", input.title);
        this.signal(value, device, "notification", input.title);
      }
      return value;
    });
    try {
      await this.wait(
        () =>
          ["ringing", "answering", "connected"].includes(
            this.attempt(input.ownerId, attempt.id).state,
          ),
        input.ownerId,
      );
      return { externalId: attempt.id };
    } catch (error) {
      await this.stop({
        ownerId: input.ownerId,
        externalId: attempt.id,
        key: `${input.key}:no-receipt`,
      });
      throw error;
    }
  }
  private async wait(ready: () => boolean, owner: string) {
    const end = this.now() + (this.options.receiptTimeoutMs ?? 10000);
    const realEnd = Date.now() + (this.options.receiptTimeoutMs ?? 10000);
    while (!ready()) {
      this.options.assertOwner(owner);
      if (this.now() >= end || Date.now() >= realEnd)
        fail("Native delivery receipt unavailable; outcome unknown");
      await delay(10);
    }
    this.options.assertOwner(owner);
  }
  async stop(input: {
    ownerId: string;
    externalId: string;
    key: string;
    mode?: "ringing" | "all";
  }) {
    const attempt = this.attempt(input.ownerId, input.externalId);
    const call = this.options.calls().get(input.ownerId, attempt.call_id);
    const rows = this.options.database.read((sql) =>
      sql.all<{ device: string }>(
        "SELECT DISTINCT device FROM persona_call_signals WHERE external_id=?",
        attempt.id,
      ),
    );
    for (const row of rows) {
      this.signal(attempt, row.device, "ring.stop", call.title, this.now() + 60000);
      this.signal(attempt, row.device, "notification.withdraw", call.title, this.now() + 60000);
      if (input.mode !== "ringing")
        this.signal(attempt, row.device, "voice.stop", call.title, this.now() + 60000);
    }
    this.options.database.write((sql) => {
      sql.run(
        "UPDATE persona_call_signals SET ack=1 WHERE external_id=? AND json_extract(payload,'$.kind') IN ('ring','notification')",
        attempt.id,
      );
      if (input.mode !== "ringing")
        sql.run("UPDATE persona_call_attempts SET state='ended' WHERE id=?", attempt.id);
    });
  }
  async fallback(input: { ownerId: string; callId: string; title: string; key: string }) {
    this.conversation(input.ownerId, input.callId);
    const devices = this.devices(input.ownerId, "notifications");
    if (!devices.length) fail("No original native notification recipient available");
    const id = createHash("sha256").update(input.key).digest("hex");
    const attempt: Attempt = {
      owner: input.ownerId,
      call_id: input.callId,
      attempt: 0,
      id,
      state: "fallback",
      winner: null,
      expires: this.now() + 60000,
    };
    this.options.database.write((sql) =>
      sql.run(
        "INSERT OR IGNORE INTO persona_call_attempts VALUES(?,?,?,?,?,?,?)",
        attempt.owner,
        attempt.call_id,
        0,
        id,
        "fallback",
        null,
        attempt.expires,
      ),
    );
    const signals = devices.map((device) =>
      this.signal(attempt, device, "notification", input.title),
    );
    await this.wait(
      () =>
        signals.some(
          (signal) =>
            this.options.database.read((sql) =>
              sql.get<{ ack: number }>(
                "SELECT ack FROM persona_call_signals WHERE id=?",
                signal.id,
              ),
            )?.ack === 1,
        ),
      input.ownerId,
    );
    return { receiptId: id };
  }
  signals(principal: string): Signal[] {
    const { ownerId, deviceId } = this.device(principal);
    return this.options.database
      .read((sql) =>
        sql.all<{ payload: string }>(
          "SELECT payload FROM persona_call_signals WHERE owner=? AND device=? AND ack=0 LIMIT 100",
          ownerId,
          deviceId,
        ),
      )
      .map((row) => NativeCallSignalSchema.parse(JSON.parse(row.payload)))
      .filter((signal) => signal.expiresAt > this.now());
  }
  state(authority: PersonaAuthority, raw: unknown) {
    const input = z.strictObject({ id: z.string() }).parse(raw);
    this.conversation(authority.principalId, input.id);
    return (
      this.options.database.read((sql) =>
        sql.get<Attempt>(
          "SELECT * FROM persona_call_attempts WHERE owner=? AND call_id=? ORDER BY attempt DESC LIMIT 1",
          authority.principalId,
          input.id,
        ),
      ) ?? { state: "pending" }
    );
  }
  sweep(): Promise<void> {
    if (this.sweepJob) return this.sweepJob;
    this.sweepJob = (async () => {
      // Only continue calls which were explicitly dispatched, never start a queued call.
      const active = this.options.database.read((sql) =>
        sql.all<{ owner_id: string; id: string }>(
          "SELECT owner_id,id FROM personal_media_entities WHERE kind='call' AND json_extract(payload,'$.deleted')=0 AND (json_extract(payload,'$.attempts')>0 OR json_extract(payload,'$.state')='fallback') AND json_extract(payload,'$.state') IN ('ringing','pending','fallback') ORDER BY json_extract(payload,'$.nextAt') LIMIT 32",
        ),
      );
      const results = await Promise.allSettled(
        active.map(async (row) => {
          this.conversation(row.owner_id, row.id);
          await this.options.calls().dispatch(row.owner_id, row.id);
        }),
      );
      const failure = results.find((r) => r.status === "rejected");
      if (failure?.status === "rejected") throw failure.reason;
    })().finally(() => {
      this.sweepJob = undefined;
    });
    return this.sweepJob;
  }
  async drain() {
    await this.sweepJob?.catch(() => {});
  }
  private requireSignal(signal: Signal, attempt: Attempt, kind: Signal["kind"], states: string[]) {
    if (signal.kind !== kind || !states.includes(attempt.state))
      fail("Native callback does not match call signal or state");
  }
  private ack(signal: Signal) {
    this.options.database.write((sql) =>
      sql.run("UPDATE persona_call_signals SET ack=1 WHERE id=?", signal.id),
    );
  }
  private async answer(attempt: Attempt, call: UrgentCall, deviceId: string) {
    if (!call.externalId) fail("Ring receipt is not yet committed");
    if (attempt.winner && attempt.winner !== deviceId) fail("Another device answered first");
    if (attempt.state === "connected") return;
    const changed = this.options.database.write((sql) =>
      sql.run(
        "UPDATE persona_call_attempts SET state='answering',winner=? WHERE id=? AND (winner IS NULL OR winner=?) AND state IN ('ringing','answering')",
        deviceId,
        attempt.id,
        deviceId,
      ),
    );
    if (!changed.changes) fail("Another device answered first");
    await this.stop({
      ownerId: attempt.owner,
      externalId: attempt.id,
      key: "answer",
      mode: "ringing",
    });
    this.signal(
      { ...attempt, winner: deviceId },
      deviceId,
      "voice.start",
      call.title,
      this.now() + 300000,
    );
  }
  private async transition(
    input: z.infer<typeof NativeCallResponseSchema>,
    signal: Signal,
    attempt: Attempt,
    call: UrgentCall,
    deviceId: string,
  ) {
    const ownerId = attempt.owner;
    const completedReplay =
      input.event === "ended" && call.state === "completed" && call.pickupDeviceId === deviceId;
    if (
      attempt.attempt !== call.attempts ||
      (["canceled", "completed", "suppressed", "unknown"].includes(call.state) && !completedReplay)
    )
      fail("Call attempt is stale or closed");
    switch (input.event) {
      case "ringing":
        this.requireSignal(signal, attempt, "ring", ["invited", "ringing"]);
        this.options.database.write((sql) =>
          sql.run(
            "UPDATE persona_call_attempts SET state='ringing' WHERE id=? AND state='invited'",
            attempt.id,
          ),
        );
        return;
      case "answered":
        this.requireSignal(signal, attempt, "ring", ["ringing", "answering", "connected"]);
        return this.answer(attempt, call, deviceId);
      case "voice.ready":
        this.requireSignal(signal, attempt, "voice.start", ["answering", "connected"]);
        if (attempt.winner !== deviceId) fail("Another device answered first");
        await this.options
          .calls()
          .pickup({ ownerId, id: call.id, expectedRevision: call.revision, deviceId });
        this.options.database.write((sql) =>
          sql.run(
            "UPDATE persona_call_attempts SET state='connected' WHERE id=? AND state='answering'",
            attempt.id,
          ),
        );
        return;
      case "ended":
        this.requireSignal(signal, attempt, "voice.start", ["connected", "ended"]);
        if (attempt.winner !== deviceId) fail("Another device answered first");
        if (!completedReplay)
          await this.options
            .calls()
            .complete({ ownerId, id: call.id, expectedRevision: call.revision, deviceId });
        await this.stop({ ownerId, externalId: attempt.id, key: "end" });
        this.ack(signal);
        return;
      case "declined":
      case "ring_timeout":
        if (
          attempt.state === "ended" &&
          call.lastOutcome === input.event &&
          call.externalId === attempt.id
        )
          return;
        this.requireSignal(signal, attempt, "ring", ["invited", "ringing"]);
        if (!call.externalId) fail("Ring receipt is not yet committed");
        await this.stop({ ownerId, externalId: attempt.id, key: input.event });
        this.options.calls().event({
          ownerId,
          id: call.id,
          attempt: call.attempts,
          eventId: input.eventId,
          externalId: attempt.id,
          outcome: input.event,
        });
        return;
      default:
        fail("Native callback does not match call signal or state");
    }
  }
  async respond(principal: string, raw: unknown) {
    const { ownerId, deviceId } = this.device(principal),
      input = NativeCallResponseSchema.parse(raw);
    const row = this.options.database.read((sql) =>
      sql.get<{ external_id: string; payload: string }>(
        "SELECT external_id,payload FROM persona_call_signals WHERE owner=? AND device=? AND id=?",
        ownerId,
        deviceId,
        input.signalId,
      ),
    );
    if (!row) fail("Signal is not addressed to this enrolled device");
    const signal = NativeCallSignalSchema.parse(JSON.parse(row.payload));
    const attempt = this.attempt(ownerId, row.external_id);
    const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    const old = this.options.database.read((sql) =>
      sql.get<{ fingerprint: string; state: string }>(
        "SELECT fingerprint FROM persona_call_callbacks WHERE owner=? AND device=? AND event_id=?",
        ownerId,
        deviceId,
        input.eventId,
      ),
    );
    if (old) {
      if (old.fingerprint !== fingerprint) fail("Callback identity changed");
      if (old.state === "completed") return { accepted: true };
    }
    const callbackKey = JSON.stringify([ownerId, deviceId, input.eventId]);
    if (this.callbacks.has(callbackKey)) fail("Callback is still being processed");
    if (signal.expiresAt <= this.now()) fail("Stale call signal");
    const call = this.options.calls().get(ownerId, attempt.call_id);
    this.options.database.write((sql) =>
      sql.run(
        "INSERT OR IGNORE INTO persona_call_callbacks(owner,device,event_id,fingerprint,state) VALUES(?,?,?,?,'pending')",
        ownerId,
        deviceId,
        input.eventId,
        fingerprint,
      ),
    );
    this.callbacks.add(callbackKey);
    try {
      if (
        input.event === "signal.ack" &&
        ["ring.stop", "voice.stop", "notification.withdraw"].includes(signal.kind)
      ) {
        this.ack(signal);
      } else if (signal.kind === "notification" && input.event === "notification.delivered") {
        this.ack(signal);
      } else {
        await this.transition(input, signal, attempt, call, deviceId);
      }
      this.options.database.write((sql) =>
        sql.run(
          "UPDATE persona_call_callbacks SET state='completed' WHERE owner=? AND device=? AND event_id=? AND fingerprint=?",
          ownerId,
          deviceId,
          input.eventId,
          fingerprint,
        ),
      );
      return { accepted: true };
    } finally {
      this.callbacks.delete(callbackKey);
    }
  }
}
