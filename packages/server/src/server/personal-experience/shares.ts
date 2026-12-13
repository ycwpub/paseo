import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  CreateAssistantShareSchema,
  type AssistantShareApi,
  type AssistantShareView,
  type ExperiencePrincipal,
} from "../../../../protocol/src/personal-experience.js";
import type { DaemonDatabase } from "../database/index.js";

export interface AssistantShareSource {
  ownerId: string;
  conversationId: string;
  version: string;
  trusted: boolean;
  protected: boolean;
  title: string;
  replies: readonly { id: string; role: "user" | "assistant"; text: string; protected: boolean }[];
}
export interface AssistantSharePorts {
  // Synchronous authoritative snapshot; undefined/throw on unavailable or inaccessible sources.
  source(principal: ExperiencePrincipal, conversationId: string): AssistantShareSource | undefined;
}
interface StoredShare {
  request: z.infer<typeof CreateAssistantShareSchema>;
  fingerprint: string;
  revoked: boolean;
  passwordProtected: boolean;
  passwordSalt: string | null;
  passwordHash: string | null;
  view: AssistantShareView;
}
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const token = () => randomBytes(32).toString("base64url");
function passwordHash(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password, salt, 32, { N: 16384, r: 8, p: 1 }, (error, key) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(key);
    }),
  );
}
export class AssistantShareService {
  private readonly now: () => number;
  private hashesInFlight = 0;
  private readonly attempts = new Map<string, { count: number; until: number }>();
  constructor(
    private readonly database: DaemonDatabase,
    private readonly ports: AssistantSharePorts,
    options: { now?: () => number } = {},
  ) {
    this.now = options.now ?? Date.now;
  }
  private authorize(principal: ExperiencePrincipal) {
    if (!principal.ownerId || !principal.scopes.includes("experience:share"))
      throw new Error("FORBIDDEN");
  }
  private projection(
    principal: ExperiencePrincipal,
    input: z.infer<typeof CreateAssistantShareSchema>,
  ) {
    let source;
    try {
      source = this.ports.source(principal, input.conversationId);
    } catch {
      throw new Error("UNTRUSTED_SOURCE");
    }
    if (
      !source ||
      source.ownerId !== principal.ownerId ||
      source.conversationId !== input.conversationId
    )
      throw new Error("NOT_FOUND");
    if (source.trusted !== true) throw new Error("UNTRUSTED_SOURCE");
    if (source.protected !== false) throw new Error("PROTECTED");
    if (source.version !== input.expectedSourceVersion) throw new Error("SOURCE_CHANGED");
    const selected =
      input.kind === "reply"
        ? source.replies.filter((reply) => reply.id === input.replyId)
        : source.replies;
    if (input.kind === "reply" && selected.length !== 1) throw new Error("NOT_FOUND");
    if (input.kind === "reply" && selected[0].protected !== false) throw new Error("PROTECTED");
    const replies = selected
      .filter((reply) => reply.protected === false)
      .map((reply) => ({ sourceId: reply.id, role: reply.role, text: reply.text }));
    if (replies.length > 1000) throw new Error("PAYLOAD_TOO_LARGE");
    const title = input.kind === "reply" ? "Assistant reply" : source.title;
    const fingerprint = hash(JSON.stringify({ version: source.version, title, replies }));
    return { title, replies, fingerprint };
  }
  private async derive(password: string, salt: string) {
    if (this.hashesInFlight >= 8) throw new Error("RATE_LIMITED");
    this.hashesInFlight++;
    try {
      return await passwordHash(password, salt);
    } finally {
      this.hashesInFlight--;
    }
  }
  private checkAttempt(secret: string) {
    const key = hash(secret);
    for (const [id, attempt] of this.attempts)
      if (attempt.until <= this.now()) this.attempts.delete(id);
    const attempt = this.attempts.get(key);
    if ((attempt?.count ?? 0) >= 5 || this.attempts.size >= 1000) throw new Error("RATE_LIMITED");
    this.attempts.set(key, {
      count: (attempt?.count ?? 0) + 1,
      until: attempt?.until ?? this.now() + 60000,
    });
  }
  private active(stored: StoredShare) {
    if (stored.revoked) throw new Error("REVOKED");
    if (stored.view.expiresAt <= this.now()) throw new Error("EXPIRED");
  }
  async create(principal: ExperiencePrincipal, raw: z.input<typeof CreateAssistantShareSchema>) {
    this.authorize(principal);
    const input = CreateAssistantShareSchema.parse(raw);
    if (input.expiresAt <= this.now() || input.expiresAt > this.now() + 30 * 86400000)
      throw new Error("INVALID_EXPIRY");
    const salt = input.password ? randomBytes(16).toString("hex") : null;
    const password =
      input.password && salt ? (await this.derive(input.password, salt)).toString("hex") : null;
    const secret = token();
    return this.database.write((sql) => {
      const projection = this.projection(principal, input);
      const view: AssistantShareView = {
        id: randomUUID(),
        title: projection.title,
        kind: input.kind,
        replies: projection.replies.map(({ role, text }) => ({ id: randomUUID(), role, text })),
        createdAt: this.now(),
        expiresAt: input.expiresAt,
      };
      const stored: StoredShare = {
        request: input,
        fingerprint: projection.fingerprint,
        revoked: false,
        passwordProtected: password !== null,
        passwordSalt: salt,
        passwordHash: password,
        view,
      };
      const payload = JSON.stringify(stored);
      if (Buffer.byteLength(payload) > 512 * 1024) throw new Error("PAYLOAD_TOO_LARGE");
      sql.run(
        "INSERT INTO experience_shares(id, owner_id, token_hash, payload) VALUES(?,?,?,?)",
        view.id,
        principal.ownerId,
        hash(secret),
        payload,
      );
      return { id: view.id, token: secret };
    });
  }
  revoke(principal: ExperiencePrincipal, id: string) {
    this.authorize(principal);
    this.database.write((sql) => {
      const row = sql.get<{ payload: string }>(
        "SELECT payload FROM experience_shares WHERE id = ? AND owner_id = ?",
        id,
        principal.ownerId,
      );
      if (!row) throw new Error("NOT_FOUND");
      sql.run(
        "UPDATE experience_shares SET payload = ? WHERE id = ?",
        JSON.stringify({ ...JSON.parse(row.payload), revoked: true }),
        id,
      );
    });
  }
  private stored(secret: string) {
    return this.database.read((sql) => {
      const row = sql.get<{ owner_id: string; payload: string }>(
        "SELECT owner_id, payload FROM experience_shares WHERE token_hash = ?",
        hash(secret),
      );
      if (!row) throw new Error("UNAUTHORIZED");
      const stored = JSON.parse(row.payload) as StoredShare;
      this.active(stored);
      const projection = this.projection(
        { ownerId: row.owner_id, scopes: ["experience:share"] },
        stored.request,
      );
      if (projection.fingerprint !== stored.fingerprint) throw new Error("SOURCE_CHANGED");
      return stored;
    });
  }
  read(secret: string): AssistantShareView {
    if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) throw new Error("UNAUTHORIZED");
    const stored = this.stored(secret);
    if (stored.passwordProtected) throw new Error("PASSWORD_REQUIRED");
    return stored.view;
  }
  async unlock(input: {
    token: string;
    password?: string;
  }): Promise<{ token: string; expiresAt: number }> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(input.token)) throw new Error("UNAUTHORIZED");
    this.checkAttempt(input.token);
    const stored = this.stored(input.token);
    if (stored.passwordProtected) {
      if (!stored.passwordHash || !stored.passwordSalt) throw new Error("UNAUTHORIZED");
      const derived = await this.derive(input.password ?? "", stored.passwordSalt);
      if (!timingSafeEqual(derived, Buffer.from(stored.passwordHash, "hex")))
        throw new Error("UNAUTHORIZED");
    }
    const secret = token();
    const expiresAt = this.database.write((sql) => {
      // Recheck after asynchronous password work, including revocations during hashing.
      const row = sql.get<{ payload: string }>(
        "SELECT payload FROM experience_shares WHERE token_hash = ?",
        hash(input.token),
      );
      if (!row) throw new Error("UNAUTHORIZED");
      const current = JSON.parse(row.payload) as StoredShare;
      this.active(current);
      const expiry = Math.min(current.view.expiresAt, this.now() + 3600000);
      sql.run("DELETE FROM experience_share_sessions WHERE expires_at <= ?", this.now());
      sql.run(
        "INSERT INTO experience_share_sessions(token_hash, share_id, expires_at) VALUES(?,?,?)",
        hash(secret),
        current.view.id,
        expiry,
      );
      return expiry;
    });
    return { token: secret, expiresAt };
  }
  readSession(secret: string): AssistantShareView {
    if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) throw new Error("UNAUTHORIZED");
    return this.database.read((sql) => {
      const session = sql.get<{ share_id: string; expires_at: number }>(
        "SELECT share_id, expires_at FROM experience_share_sessions WHERE token_hash = ?",
        hash(secret),
      );
      if (!session) throw new Error("UNAUTHORIZED");
      if (session.expires_at <= this.now()) throw new Error("EXPIRED");
      const row = sql.get<{ owner_id: string; payload: string }>(
        "SELECT owner_id, payload FROM experience_shares WHERE id = ?",
        session.share_id,
      );
      if (!row) throw new Error("UNAUTHORIZED");
      const stored = JSON.parse(row.payload) as StoredShare;
      this.active(stored);
      const projection = this.projection(
        { ownerId: row.owner_id, scopes: ["experience:share"] },
        stored.request,
      );
      if (projection.fingerprint !== stored.fingerprint) throw new Error("SOURCE_CHANGED");
      return stored.view;
    });
  }
}
export function bindAssistantShareApi(
  service: AssistantShareService,
  principal: ExperiencePrincipal,
): AssistantShareApi {
  return {
    create: async (input) => service.create(principal, input),
    revoke: async (id) => service.revoke(principal, id),
  };
}
export function createAssistantShareHandler(
  service: AssistantShareService,
  options: { origin: string },
) {
  const origin = new URL(options.origin);
  if (
    origin.protocol !== "https:" ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  )
    throw new Error("Canonical HTTPS origin required");
  return async (request: Request): Promise<Response | undefined> => {
    const url = new URL(request.url);
    if (url.pathname !== "/persona-shares" && !url.pathname.startsWith("/persona-shares/"))
      return undefined;
    const headers = {
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
    };
    if (url.origin !== origin.origin)
      return Response.json({ error: "FORBIDDEN" }, { status: 403, headers });
    if (request.method !== "GET" || url.pathname !== "/persona-shares/view")
      return Response.json({ error: "NOT_FOUND" }, { status: 404, headers });
    try {
      return Response.json(
        service.read(
          request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1] ?? "",
        ),
        { headers },
      );
    } catch (error) {
      const codes: Record<string, number> = {
        UNAUTHORIZED: 401,
        PASSWORD_REQUIRED: 401,
        NOT_FOUND: 404,
        REVOKED: 410,
        EXPIRED: 410,
        PROTECTED: 410,
        SOURCE_CHANGED: 410,
        UNTRUSTED_SOURCE: 503,
      };
      const message = error instanceof Error ? error.message : "INTERNAL_ERROR";
      const code = codes[message] ? message : "INTERNAL_ERROR";
      return Response.json({ error: code }, { status: codes[code] ?? 500, headers });
    }
  };
}
