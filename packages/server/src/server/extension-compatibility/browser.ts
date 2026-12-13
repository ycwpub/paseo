import { createHash, createPublicKey, randomBytes, randomUUID, verify } from "node:crypto";
import type { DaemonDatabase, SchemaModule, ReadSql } from "../database/index.js";
import {
  BrowserCaptureSchema,
  BrowserSendSchema,
  ExtensionDigestSchema,
  assertBoundedJson,
  type BrowserCapture,
} from "../../../../protocol/src/extension-compatibility.js";
import { deadline } from "../execution-mesh/service.js";

export const BrowserSchemaModule: SchemaModule = {
  name: "extension_browser",
  migrations: [
    {
      up(sql) {
        sql.exec(`
  CREATE TABLE extension_browser_offers (id TEXT PRIMARY KEY, principal TEXT NOT NULL, secret TEXT NOT NULL, challenge TEXT NOT NULL, expires INTEGER NOT NULL, consumed INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE extension_browser_sessions (token TEXT PRIMARY KEY, principal TEXT NOT NULL, pin TEXT NOT NULL, expires INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE extension_browser_sites (token TEXT NOT NULL, origin TEXT NOT NULL, PRIMARY KEY(token,origin));
  CREATE TABLE extension_browser_drafts (token TEXT NOT NULL, id TEXT NOT NULL, document TEXT NOT NULL, PRIMARY KEY(token,id));
  CREATE TABLE extension_browser_receipts (token TEXT NOT NULL, id TEXT NOT NULL, fingerprint TEXT NOT NULL, state TEXT NOT NULL, result TEXT, PRIMARY KEY(token,id));
`);
      },
    },
  ],
};
const hash = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
interface Session {
  token: string;
  principal: string;
  pin: string;
  expires: number;
  revoked: number;
}
interface Receipt {
  state: "running" | "unknown" | "completed" | "rejected";
  result: string | null;
  fingerprint: string;
}
function origin(value: string): string {
  const u = new URL(value);
  if (!["https:", "http:"].includes(u.protocol) || u.origin !== value || u.username || u.password)
    throw new Error("Browser site origin denied");
  return u.origin;
}

/** Authenticated parent exposes these operations; pairing alone grants no site or destination authority. */
export class BrowserCompatibilityService {
  private readonly now: () => number;
  constructor(private readonly options: { database: DaemonDatabase; now?: () => number }) {
    this.now = options.now ?? Date.now;
  }
  offer(principal: string, endpoint: string, tlsPin: string) {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(principal) || !endpoint.startsWith("https:"))
      throw new Error("Pairing principal/HTTPS denied");
    origin(endpoint);
    ExtensionDigestSchema.parse(tlsPin);
    const id = randomUUID();
    const secret = randomBytes(32).toString("base64url");
    const expires = this.now() + 300000;
    const challenge = JSON.stringify({
      protocol: 1,
      id,
      principal,
      endpoint,
      tlsPin,
      expires,
      nonce: randomBytes(32).toString("base64url"),
    });
    this.options.database.write((sql) => {
      sql.run("DELETE FROM extension_browser_offers WHERE expires<=?", this.now());
      if (sql.get<{ n: number }>("SELECT count(*) n FROM extension_browser_offers")!.n >= 256)
        throw new Error("Browser offer capacity");
      sql.run(
        "INSERT INTO extension_browser_offers(id,principal,secret,challenge,expires) VALUES (?,?,?,?,?)",
        id,
        principal,
        hash(secret),
        challenge,
        expires,
      );
    });
    return { id, secret, challenge, endpoint, tlsPin, expires };
  }
  pair(input: { offerId: string; secret: string; publicKey: string; signature: string }): string {
    if (input.secret.length > 128 || input.publicKey.length > 256 || input.signature.length > 128)
      throw new Error("Pairing bounds");
    const key = createPublicKey({
      key: Buffer.from(input.publicKey, "base64"),
      type: "spki",
      format: "der",
    });
    if (key.asymmetricKeyType !== "ed25519") throw new Error("Pairing key denied");
    const token = randomBytes(32).toString("base64url");
    this.options.database.write((sql) => {
      const offer = sql.get<{
        principal: string;
        secret: string;
        challenge: string;
        expires: number;
        consumed: number;
      }>("SELECT * FROM extension_browser_offers WHERE id=?", input.offerId);
      if (!offer || offer.expires <= this.now()) throw new Error("Pairing expired or unknown");
      const signature = Buffer.from(input.signature, "base64");
      if (
        offer.consumed ||
        offer.secret !== hash(input.secret) ||
        signature.length !== 64 ||
        !verify(null, Buffer.from(offer.challenge), key, signature)
      )
        throw new Error("Pairing denied");
      if (sql.get<{ n: number }>("SELECT count(*) n FROM extension_browser_sessions")!.n >= 256)
        throw new Error("Browser session capacity");
      sql.run("UPDATE extension_browser_offers SET consumed=1 WHERE id=?", input.offerId);
      sql.run(
        "INSERT INTO extension_browser_sessions(token,principal,pin,expires) VALUES (?,?,?,?)",
        hash(token),
        offer.principal,
        hash(Buffer.from(input.publicKey, "base64")),
        this.now() + 30 * 86400000,
      );
    });
    return token;
  }
  private session(sql: ReadSql, token: string, principal?: string): Session {
    if (token.length > 128) throw new Error("Browser token denied");
    const s = sql.get<Session>(
      "SELECT * FROM extension_browser_sessions WHERE token=?",
      hash(token),
    );
    if (
      !s ||
      s.revoked ||
      s.expires <= this.now() ||
      (principal !== undefined && s.principal !== principal)
    )
      throw new Error("Browser session expired, revoked or denied");
    return s;
  }
  grantSite(token: string, principal: string, site: string): void {
    origin(site);
    this.options.database.write((sql) => {
      const s = this.session(sql, token, principal);
      if (
        sql.get<{ n: number }>(
          "SELECT count(*) n FROM extension_browser_sites WHERE token=?",
          s.token,
        )!.n >= 64
      )
        throw new Error("Browser site capacity");
      sql.run(
        "INSERT OR IGNORE INTO extension_browser_sites(token,origin) VALUES (?,?)",
        s.token,
        site,
      );
    });
  }
  revokeSite(token: string, principal: string, site: string): void {
    this.options.database.write((sql) => {
      const s = this.session(sql, token, principal);
      sql.run("DELETE FROM extension_browser_sites WHERE token=? AND origin=?", s.token, site);
    });
  }
  revoke(token: string, principal: string): void {
    this.options.database.write((sql) => {
      const s = this.session(sql, token, principal);
      sql.run("UPDATE extension_browser_sessions SET revoked=1 WHERE token=?", s.token);
      sql.run("DELETE FROM extension_browser_sites WHERE token=?", s.token);
    });
  }
  capture(token: string, input: BrowserCapture): void {
    assertBoundedJson(input, 2200000);
    const draft = BrowserCaptureSchema.parse(input);
    if (draft.screenshot) {
      const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]*={0,2})$/.exec(draft.screenshot);
      if (!match) throw new Error("Browser screenshot format denied");
      const bytes = Buffer.from(match[2]!, "base64");
      if (
        bytes.length > 1500000 ||
        (match[1] === "png"
          ? bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a"
          : bytes.subarray(0, 3).toString("hex") !== "ffd8ff")
      )
        throw new Error("Browser screenshot bytes denied");
    }
    this.options.database.write((sql) => {
      const s = this.session(sql, token);
      if (
        !sql.get(
          "SELECT 1 FROM extension_browser_sites WHERE token=? AND origin=?",
          s.token,
          new URL(draft.url).origin,
        )
      )
        throw new Error("Browser site not granted");
      const document = JSON.stringify(draft);
      const old = sql.get<{ document: string }>(
        "SELECT document FROM extension_browser_drafts WHERE token=? AND id=?",
        s.token,
        draft.id,
      );
      if (old) {
        if (old.document !== document) throw new Error("Draft identity conflict");
        return;
      }
      if (
        sql.get<{ n: number }>(
          "SELECT count(*) n FROM extension_browser_drafts WHERE token=?",
          s.token,
        )!.n >= 100
      )
        throw new Error("Browser draft capacity");
      sql.run(
        "INSERT INTO extension_browser_drafts(token,id,document) VALUES (?,?,?)",
        s.token,
        draft.id,
        document,
      );
    });
  }
  drafts(token: string): BrowserCapture[] {
    return this.options.database.read((sql) => {
      const s = this.session(sql, token);
      return sql
        .all<{ document: string }>(
          "SELECT document FROM extension_browser_drafts WHERE token=? ORDER BY id LIMIT 100",
          s.token,
        )
        .map((r) => BrowserCaptureSchema.parse(JSON.parse(r.document)));
    });
  }
  remove(token: string, id: string): void {
    this.options.database.write((sql) => {
      const s = this.session(sql, token);
      if (
        sql.get(
          "SELECT 1 FROM extension_browser_receipts WHERE token=? AND state IN ('running','unknown')",
          s.token,
        )
      )
        throw new Error("Pending browser receipt prevents draft removal");
      sql.run("DELETE FROM extension_browser_drafts WHERE token=? AND id=?", s.token, id);
    });
  }
  async send(
    token: string,
    input: { id: string; draftIds: string[]; destination: string },
    deliver: (
      principal: string,
      destination: string,
      drafts: BrowserCapture[],
      operationId: string,
    ) => Promise<unknown>,
  ) {
    const command = BrowserSendSchema.parse(input);
    const fingerprint = hash(JSON.stringify(command));
    const prepared = this.options.database.write((sql) => {
      const s = this.session(sql, token);
      const old = sql.get<Receipt>(
        "SELECT * FROM extension_browser_receipts WHERE token=? AND id=?",
        s.token,
        command.id,
      );
      if (old) {
        if (old.fingerprint !== fingerprint) throw new Error("Receipt identity conflict");
        return { s, old, drafts: [] };
      }
      if (
        sql.get<{ n: number }>(
          "SELECT count(*) n FROM extension_browser_receipts WHERE token=?",
          s.token,
        )!.n >= 256
      )
        throw new Error("Browser receipt capacity");
      if (
        sql.get(
          "SELECT 1 FROM extension_browser_receipts WHERE token=? AND state IN ('running','unknown')",
          s.token,
        )
      )
        throw new Error("Browser send already pending");
      const drafts = command.draftIds.map((id) => {
        const row = sql.get<{ document: string }>(
          "SELECT document FROM extension_browser_drafts WHERE token=? AND id=?",
          s.token,
          id,
        );
        if (!row) throw new Error("Browser draft unavailable");
        const d = BrowserCaptureSchema.parse(JSON.parse(row.document));
        if (
          !sql.get(
            "SELECT 1 FROM extension_browser_sites WHERE token=? AND origin=?",
            s.token,
            new URL(d.url).origin,
          )
        )
          throw new Error("Browser site revoked");
        return d;
      });
      assertBoundedJson(drafts, 4 * 1024 * 1024);
      sql.run(
        "INSERT INTO extension_browser_receipts(token,id,fingerprint,state) VALUES (?,?,?,'running')",
        s.token,
        command.id,
        fingerprint,
      );
      return { s, drafts, old: undefined };
    });
    if (prepared.old) return this.outcome(command.id, prepared.old);
    let state: Receipt["state"] = "completed";
    let result: unknown = null;
    try {
      result = await deadline(
        deliver(prepared.s.principal, command.destination, prepared.drafts, command.id),
        10000,
      );
      assertBoundedJson(result, 128000);
      this.options.database.read((sql) => this.session(sql, token));
    } catch {
      state = "unknown";
      result = null;
    }
    this.options.database.write((sql) =>
      sql.run(
        "UPDATE extension_browser_receipts SET state=?,result=? WHERE token=? AND id=? AND state='running'",
        state,
        JSON.stringify(result),
        prepared.s.token,
        command.id,
      ),
    );
    return { id: command.id, state, result };
  }
  receipt(token: string, id: string) {
    return this.options.database.read((sql) => {
      const s = this.session(sql, token);
      const r = sql.get<Receipt>(
        "SELECT * FROM extension_browser_receipts WHERE token=? AND id=?",
        s.token,
        id,
      );
      return r ? this.outcome(id, r) : undefined;
    });
  }
  reconcile(
    token: string,
    principal: string,
    id: string,
    state: "completed" | "rejected",
    result: unknown,
  ): void {
    assertBoundedJson(result, 128000);
    this.options.database.write((sql) => {
      const s = this.session(sql, token, principal);
      if (
        !sql.run(
          "UPDATE extension_browser_receipts SET state=?,result=? WHERE token=? AND id=? AND state='unknown'",
          state,
          JSON.stringify(result),
          s.token,
          id,
        ).changes
      )
        throw new Error("Browser receipt not uncertain");
    });
  }
  recoverUncertain(): void {
    this.options.database.write((sql) =>
      sql.run("UPDATE extension_browser_receipts SET state='unknown' WHERE state='running'"),
    );
  }
  private outcome(id: string, r: Receipt) {
    return {
      id,
      state: r.state,
      result: r.result === null ? null : (JSON.parse(r.result) as unknown),
    };
  }
}
