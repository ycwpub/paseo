import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  NativeEnrollmentSchema,
  NativePairApprovalSchema,
  NativePairSchema,
  NativeHostCallSchema,
  NativeHostClaimSchema,
  NativeHostRegistrationSchema,
  nativeHostWrites,
  type NativeHostClaim,
  type NativeHostTool,
} from "@getpaseo/protocol/persona-rpc";
import {
  DeviceToolConfirmationSchema,
  DeviceToolReceiptSchema,
  deviceToolCanonicalJson,
  type DeviceToolReceipt,
} from "@getpaseo/protocol/device-tools";
import type { DaemonDatabase, SchemaModule } from "../database/index.js";
import type { PersonaAuthority } from "./runtime.js";

export const nativeAdmissionSchema: SchemaModule = {
  name: "persona_native_admission",
  migrations: [
    {
      up(sql) {
        sql.exec(`CREATE TABLE persona_native_pairs (
      pair_id TEXT PRIMARY KEY, owner TEXT NOT NULL, device_id TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL CHECK(role='device'), nonce_hash TEXT NOT NULL, expires INTEGER NOT NULL,
      state TEXT NOT NULL, token_hash TEXT UNIQUE, registration TEXT, revision INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE persona_native_requests (owner TEXT NOT NULL, id TEXT NOT NULL,
        fingerprint TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(owner,id));`);
      },
    },
    {
      up(sql) {
        sql.exec("ALTER TABLE persona_native_pairs ADD COLUMN advertised TEXT");
      },
    },
  ],
};
interface Pair {
  pair_id: string;
  owner: string;
  device_id: string;
  role: "device";
  nonce_hash: string;
  expires: number;
  state: string;
  token_hash: string | null;
  registration: string | null;
  advertised: string | null;
  revision: number;
}
interface Request {
  claim: NativeHostClaim;
  state: string;
  confirmationId: string | null;
  receipt: DeviceToolReceipt | null;
}
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
function fail(message: string): never {
  throw Object.assign(new Error(message), { code: "FORBIDDEN" });
}
const enqueueSchema = z.strictObject({
  requestId: z.string().min(1).max(200),
  agentId: z.string().min(1).max(200),
  permissionId: z.string().min(1).max(200),
  deviceId: z.string().min(1).max(200),
  deadline: z.number().int().positive(),
  call: NativeHostCallSchema,
});

/** Device credentials are usable only inside an authenticated, live session of the approving owner. */
export class NativeAdmission {
  private sources = new Map<string, PersonaAuthority>();
  constructor(
    private database: DaemonDatabase,
    private allowsAgent: (input: {
      ownerId: string;
      agentId: string;
      permissionId: string;
      tool: NativeHostTool;
    }) => boolean,
    private now = Date.now,
  ) {}
  private account(source: PersonaAuthority) {
    if (
      !source.principalId ||
      source.principalId.startsWith("device:") ||
      !source.allows("daemon.read") ||
      !source.allows("daemon.manage")
    )
      fail("Active authenticated owner approval required");
    return source.principalId;
  }
  enroll(source: PersonaAuthority, input: unknown) {
    const owner = this.account(source);
    NativeEnrollmentSchema.parse(input);
    const pairId = randomUUID(),
      nonce = randomBytes(32).toString("hex");
    this.database.write((sql) =>
      sql.run(
        "INSERT INTO persona_native_pairs(pair_id,owner,device_id,role,nonce_hash,expires,state) VALUES (?,?,?,'device',?,?,'pending')",
        pairId,
        owner,
        randomUUID(),
        digest(nonce),
        this.now() + 300000,
      ),
    );
    return { pairId, nonce };
  }
  private pending(source: PersonaAuthority, input: unknown) {
    const owner = this.account(source),
      pair = NativePairSchema.parse(input);
    const row = this.database.read((sql) =>
      sql.get<Pair>(
        "SELECT * FROM persona_native_pairs WHERE pair_id=? AND owner=?",
        pair.pairId,
        owner,
      ),
    );
    if (!row || row.nonce_hash !== digest(pair.nonce) || row.expires <= this.now())
      fail("Invalid, expired or wrong-owner pairing nonce");
    return row;
  }
  approve(source: PersonaAuthority, input: unknown) {
    const approval = NativePairApprovalSchema.parse(input);
    const row = this.pending(source, { pairId: approval.pairId, nonce: approval.nonce });
    const result = this.database.write((sql) =>
      sql.run(
        "UPDATE persona_native_pairs SET state=? WHERE pair_id=? AND state='pending'",
        approval.allow ? "approved" : "denied",
        row.pair_id,
      ),
    );
    if (!result.changes) fail("Pair approval already decided");
    return { approved: approval.allow };
  }
  redeem(source: PersonaAuthority, input: unknown) {
    const row = this.pending(source, input);
    const nativeToken = randomBytes(32).toString("hex");
    const result = this.database.write((sql) =>
      sql.run(
        "UPDATE persona_native_pairs SET state='enrolled',nonce_hash='',token_hash=? WHERE pair_id=? AND state='approved'",
        digest(nativeToken),
        row.pair_id,
      ),
    );
    if (!result.changes) fail("Pair must be approved and nonce unused");
    return {
      nativeToken,
      ownerId: row.owner,
      deviceId: row.device_id,
      principalId: `device:${row.device_id}`,
    };
  }
  bind(source: PersonaAuthority, token: unknown): string {
    const owner = this.account(source);
    const row = this.database.read((sql) =>
      sql.get<Pair>(
        "SELECT * FROM persona_native_pairs WHERE owner=? AND token_hash=? AND state='enrolled'",
        owner,
        digest(z.string().min(32).max(128).parse(token)),
      ),
    );
    if (!row) fail("Native device token unavailable or revoked");
    const principal = `device:${row.device_id}`;
    const old = this.sources.get(principal);
    if (old && !old.allows("daemon.read")) this.disconnect(principal);
    this.sources.set(principal, source);
    return principal;
  }
  resolve(principal: string) {
    if (
      !this.sources.get(principal)?.allows("daemon.read") ||
      !this.sources.get(principal)?.allows("daemon.manage")
    )
      return null;
    const row = this.row(principal);
    return row?.state === "enrolled" ? { ownerId: row.owner, deviceId: row.device_id } : null;
  }
  private row(principal: string) {
    return this.database.read((sql) =>
      sql.get<Pair>("SELECT * FROM persona_native_pairs WHERE device_id=?", principal.slice(7)),
    );
  }
  private device(principal: string) {
    if (!this.resolve(principal)) fail("Native device connection ended");
    return this.row(principal)!;
  }
  pairs(source: PersonaAuthority) {
    return this.database.read((sql) =>
      sql.all<{ pair_id: string; device_id: string; role: string; state: string }>(
        "SELECT pair_id,device_id,role,state FROM persona_native_pairs WHERE owner=?",
        this.account(source),
      ),
    );
  }
  devices(source: PersonaAuthority) {
    return this.database
      .read((sql) =>
        sql.all<Pair>("SELECT * FROM persona_native_pairs WHERE owner=?", this.account(source)),
      )
      .map((r) => ({
        deviceId: r.device_id,
        revision: r.revision,
        registration: r.registration ? JSON.parse(r.registration) : null,
        advertisedCapabilities: r.advertised ? JSON.parse(r.advertised) : [],
        revoked: r.state === "revoked",
        online: Boolean(this.resolve(`device:${r.device_id}`)),
      }));
  }
  register(principal: string, input: unknown) {
    const row = this.device(principal),
      registration = NativeHostRegistrationSchema.parse(input);
    const old = row.registration
      ? NativeHostRegistrationSchema.parse(JSON.parse(row.registration))
      : null;
    const advertised = deviceToolCanonicalJson(registration.capabilities);
    // Re-advertising cannot silently re-enable capabilities or the separate Health grant.
    registration.healthOptIn = old
      ? old.healthOptIn && registration.healthOptIn
      : registration.healthOptIn;
    registration.capabilities = registration.capabilities.filter(
      (t) =>
        (!t.startsWith("health.") || registration.healthOptIn) &&
        (!old || old.capabilities.includes(t)),
    );
    this.invalidate(principal);
    this.database.write((sql) =>
      sql.run(
        "UPDATE persona_native_pairs SET registration=?,advertised=?,revision=revision+1 WHERE pair_id=?",
        deviceToolCanonicalJson(registration),
        advertised,
        row.pair_id,
      ),
    );
    return {
      ownerId: row.owner,
      deviceId: row.device_id,
      revision: row.revision + 1,
      ...registration,
    };
  }
  setCapabilities(source: PersonaAuthority, input: unknown) {
    const value = z
      .strictObject({
        deviceId: z.string(),
        revision: z.number().int().positive(),
        capabilities: NativeHostRegistrationSchema.shape.capabilities,
        healthOptIn: z.boolean(),
      })
      .parse(input);
    const row = this.row(`device:${value.deviceId}`);
    if (
      !row ||
      row.owner !== this.account(source) ||
      row.revision !== value.revision ||
      row.state !== "enrolled"
    )
      fail("Device owner or revision mismatch");
    if (!row.registration) fail("Native host must register first");
    const old = NativeHostRegistrationSchema.parse(JSON.parse(row.registration));
    const advertised = row.advertised
      ? NativeHostRegistrationSchema.shape.capabilities.parse(JSON.parse(row.advertised))
      : old.capabilities;
    if (value.capabilities.some((t) => !advertised.includes(t)))
      fail("Capability must first be advertised by the native host");
    this.invalidate(`device:${row.device_id}`);
    this.database.write((sql) =>
      sql.run(
        "UPDATE persona_native_pairs SET registration=?,revision=revision+1 WHERE pair_id=?",
        deviceToolCanonicalJson({
          ...old,
          capabilities: value.capabilities.filter(
            (t) => !t.startsWith("health.") || value.healthOptIn,
          ),
          healthOptIn: value.healthOptIn,
        }),
        row.pair_id,
      ),
    );
    return { revision: row.revision + 1 };
  }
  connect(principal: string) {
    return { revision: this.device(principal).revision };
  }
  disconnect(principal: string) {
    this.invalidate(principal);
    this.sources.delete(principal);
    return { disconnected: true };
  }
  close() {
    for (const p of this.sources.keys()) this.disconnect(p);
  }
  revoke(source: PersonaAuthority, deviceId: string) {
    const p = `device:${deviceId}`,
      row = this.row(p);
    if (!row || row.owner !== this.account(source)) fail("Wrong device owner");
    this.disconnect(p);
    this.database.write((sql) =>
      sql.run(
        "UPDATE persona_native_pairs SET state='revoked',token_hash=NULL WHERE pair_id=?",
        row.pair_id,
      ),
    );
    return { revoked: true };
  }
  private requests(owner?: string): Request[] {
    return this.database
      .read((sql) =>
        owner
          ? sql.all<{ value: string }>(
              "SELECT value FROM persona_native_requests WHERE owner=? ORDER BY rowid",
              owner,
            )
          : sql.all<{ value: string }>("SELECT value FROM persona_native_requests ORDER BY rowid"),
      )
      .map((r) => JSON.parse(r.value));
  }
  private save(r: Request) {
    this.database.write((sql) =>
      sql.run(
        "UPDATE persona_native_requests SET value=? WHERE owner=? AND id=?",
        deviceToolCanonicalJson(r),
        r.claim.ownerId,
        r.claim.requestId,
      ),
    );
  }
  private valid(r: Request) {
    const c = r.claim,
      row = this.row(`device:${c.deviceId}`);
    return (
      row?.state === "enrolled" &&
      row.revision === c.registrationRevision &&
      c.deadline > this.now() &&
      this.resolve(`device:${c.deviceId}`) &&
      NativeHostRegistrationSchema.parse(JSON.parse(row.registration!)).capabilities.includes(
        c.call.tool,
      ) &&
      this.allowsAgent({
        ownerId: c.ownerId,
        agentId: c.agentId,
        permissionId: c.permissionId,
        tool: c.call.tool,
      })
    );
  }
  private invalidate(principal: string) {
    for (const r of this.requests())
      if (
        `device:${r.claim.deviceId}` === principal &&
        ["pending", "confirmed", "executing"].includes(r.state)
      ) {
        r.state =
          r.state === "executing" && nativeHostWrites(r.claim.call.tool) ? "unknown" : "failed";
        r.confirmationId = null;
        this.save(r);
      }
  }
  sweep() {
    const ended = [...this.sources.keys()].filter((p) => !this.resolve(p));
    for (const p of ended) this.disconnect(p);
    for (const r of this.requests())
      if (["pending", "confirmed", "executing"].includes(r.state) && !this.valid(r)) {
        r.state =
          r.state === "executing" && nativeHostWrites(r.claim.call.tool) ? "unknown" : "failed";
        r.confirmationId = null;
        this.save(r);
      }
    return ended;
  }
  recoverOnStartup() {
    this.sources.clear();
    for (const r of this.requests())
      if (["pending", "confirmed", "executing"].includes(r.state)) {
        r.state =
          r.state === "executing" && nativeHostWrites(r.claim.call.tool) ? "unknown" : "failed";
        r.confirmationId = null;
        this.save(r);
      }
  }
  enqueue(source: PersonaAuthority, input: unknown) {
    const owner = this.account(source),
      i = enqueueSchema.parse(input),
      row = this.row(`device:${i.deviceId}`);
    if (
      !row ||
      row.owner !== owner ||
      row.state !== "enrolled" ||
      !row.registration ||
      !this.resolve(`device:${i.deviceId}`)
    )
      fail("Owner native device must be connected");
    if (
      !NativeHostRegistrationSchema.parse(JSON.parse(row.registration)).capabilities.includes(
        i.call.tool,
      )
    )
      fail("Native capability or separate Health grant unavailable");
    if (
      i.deadline <= this.now() ||
      i.deadline > this.now() + 300000 ||
      !this.allowsAgent({
        ownerId: owner,
        agentId: i.agentId,
        permissionId: i.permissionId,
        tool: i.call.tool,
      })
    )
      fail("Original Agent permission required and deadline bounded");
    const fingerprint = deviceToolCanonicalJson(i);
    return this.database.write((sql) => {
      const old = sql.get<{ fingerprint: string; value: string }>(
        "SELECT * FROM persona_native_requests WHERE owner=? AND id=?",
        owner,
        i.requestId,
      );
      if (old) {
        if (old.fingerprint !== fingerprint) fail("Native request conflict");
        return JSON.parse(old.value) as Request;
      }
      const r: Request = {
        claim: NativeHostClaimSchema.parse({
          ...i,
          ownerId: owner,
          deviceId: row.device_id,
          registrationRevision: row.revision,
          revision: 1,
          claimId: randomUUID(),
          confirmed: nativeHostWrites(i.call.tool),
        }),
        state: nativeHostWrites(i.call.tool) ? "pending" : "confirmed",
        confirmationId: null,
        receipt: null,
      };
      sql.run(
        "INSERT INTO persona_native_requests VALUES (?,?,?,?)",
        owner,
        i.requestId,
        fingerprint,
        deviceToolCanonicalJson(r),
      );
      return r;
    });
  }
  private find(owner: string, id: string) {
    const r = this.requests(owner).find((candidate) => candidate.claim.requestId === id);
    if (!r) fail("Native request not found");
    return r;
  }
  get(source: PersonaAuthority, id: string) {
    this.sweep();
    return this.find(this.account(source), id);
  }
  getDevice(principal: string, id: string) {
    this.sweep();
    const row = this.device(principal),
      r = this.find(row.owner, id);
    if (r.claim.deviceId !== row.device_id) fail("Wrong native device");
    return r;
  }
  nextConfirmation(principal: string) {
    this.sweep();
    const row = this.device(principal),
      r = this.requests(row.owner).find(
        (candidate) => candidate.claim.deviceId === row.device_id && candidate.state === "pending",
      );
    if (!r) return null;
    r.confirmationId ??= randomUUID();
    this.save(r);
    return {
      requestId: r.claim.requestId,
      revision: r.claim.revision,
      confirmationId: r.confirmationId,
    };
  }
  confirm(principal: string, input: unknown) {
    const i = DeviceToolConfirmationSchema.extend({ foreground: z.literal(true) }).parse(input),
      r = this.getDevice(principal, i.requestId);
    if (
      !this.valid(r) ||
      r.state !== "pending" ||
      r.claim.revision !== i.revision ||
      r.confirmationId !== i.confirmationId
    )
      fail("Stale native confirmation");
    r.state = i.allow ? "confirmed" : "failed";
    r.confirmationId = null;
    this.save(r);
    return { confirmed: i.allow };
  }
  claim(principal: string) {
    this.sweep();
    const row = this.device(principal),
      r = this.requests(row.owner).find(
        (candidate) =>
          candidate.claim.deviceId === row.device_id && candidate.state === "confirmed",
      );
    if (!r || !this.valid(r)) return null;
    r.state = "executing";
    this.save(r);
    return NativeHostClaimSchema.parse(r.claim);
  }
  receipt(principal: string, input: unknown) {
    this.sweep();
    const receipt = DeviceToolReceiptSchema.parse(input),
      r = this.getDevice(principal, receipt.requestId),
      c = r.claim;
    if (c.claimId !== receipt.claimId || c.revision !== receipt.revision)
      fail("Native receipt fence mismatch");
    if (r.receipt) {
      if (deviceToolCanonicalJson(r.receipt) !== deviceToolCanonicalJson(receipt))
        fail("Conflicting native receipt");
    } else {
      const live = r.state === "executing" && this.valid(r);
      // A fenced failure/uncertainty receipt closes the local journal, not a revoked authorization.
      if (!live && (!["failed", "unknown"].includes(r.state) || receipt.status === "succeeded"))
        fail("Native lease ended before receipt");
      r.receipt = receipt;
      if (live) r.state = receipt.status;
      this.save(r);
    }
    return {
      ack: {
        ownerId: c.ownerId,
        deviceId: c.deviceId,
        requestId: c.requestId,
        revision: c.revision,
        claimId: c.claimId,
        resultId: receipt.resultId,
      },
    };
  }
  cancel(source: PersonaAuthority, id: string) {
    const r = this.find(this.account(source), id);
    if (["pending", "confirmed", "executing"].includes(r.state)) {
      r.state =
        r.state === "executing" && nativeHostWrites(r.claim.call.tool) ? "unknown" : "failed";
      r.confirmationId = null;
      this.save(r);
    }
    return { state: r.state };
  }
}
