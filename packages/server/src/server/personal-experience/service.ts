import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  AddReviewCommentSchema,
  AddOwnerReviewCommentSchema,
  CreateExperienceCardSchema,
  CreateReviewInviteSchema,
  CreateReviewSchema,
  ResolveReviewCommentSchema,
  SubmitExperienceCardSchema,
  UnlockReviewInviteSchema,
  UpdateExperienceCardSchema,
  type CreateExperienceCard,
  type ExperienceApi,
  type ExperienceReviewLifecycleApi,
  type ExperienceCard,
  type ExperiencePrincipal,
  type ExperienceSubmission,
  type ExperienceValues,
  type OwnerReview,
  type PublicReview,
  type ReviewComment,
  type ReviewCommentEvent,
  type ReviewInvite,
  type ReviewSnapshot,
} from "../../../../protocol/src/personal-experience.js";
import type { DaemonDatabase, ReadSql, WriteSql } from "../database/index.js";

interface Payload {
  payload: string;
}
type InviteRow = Payload & {
  id: string;
  review_id: string;
  password_salt: string | null;
  password_hash: string | null;
};
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const token = () => randomBytes(32).toString("base64url");
const canonical = (values: ExperienceValues) =>
  JSON.stringify(Object.entries(values).sort(([a], [b]) => a.localeCompare(b)));
function fail(code: string): never {
  throw new Error(code);
}
function decode<T>(row: Payload | undefined): T {
  if (!row) fail("NOT_FOUND");
  return JSON.parse(row.payload) as T;
}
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
function validateValues(card: CreateExperienceCard, values: ExperienceValues, submitting: boolean) {
  if (Object.keys(values).length > 50) fail("INVALID_VALUES");
  if (card.kind !== "form") return;
  const fields = card.fields ?? [];
  if (Object.keys(values).some((id) => !fields.some((field) => field.id === id)))
    fail("INVALID_VALUES");
  for (const field of fields) {
    const value = values[field.id];
    if (value === undefined || value === "") {
      if (submitting && field.required) fail("INVALID_VALUES");
      continue;
    }
    if (
      (field.kind === "text" && typeof value !== "string") ||
      (field.kind === "toggle" && typeof value !== "boolean") ||
      (field.kind === "choice" && (typeof value !== "string" || !field.options?.includes(value)))
    )
      fail("INVALID_VALUES");
  }
}

export class PersonalExperienceService {
  private readonly now: () => number;
  private readonly mode: "live" | "demo";
  private hashesInFlight = 0;
  private readonly attempts = new Map<string, { count: number; until: number }>();
  constructor(
    private readonly database: DaemonDatabase,
    options: { now?: () => number; mode: "live" | "demo" },
  ) {
    this.now = options.now ?? Date.now;
    this.mode = options.mode;
  }
  info(): ReturnType<ExperienceApi["info"]> {
    return {
      mode: this.mode,
      canSend: false,
      label:
        this.mode === "demo"
          ? "ISOLATED DEMO - local only, cannot send"
          : "Local cards - sending not connected",
    };
  }
  private authorize(principal: ExperiencePrincipal, scope: string) {
    if (!principal.ownerId || !principal.scopes.includes(scope)) fail("FORBIDDEN");
  }
  private live() {
    if (this.mode === "demo") fail("DEMO_READ_ONLY");
  }
  private card(sql: ReadSql, principal: ExperiencePrincipal, id: string) {
    return decode<ExperienceCard>(
      sql.get<Payload>(
        "SELECT payload FROM experience_cards WHERE id = ? AND owner_id = ? AND mode = ?",
        id,
        principal.ownerId,
        this.mode,
      ),
    );
  }
  private review(sql: ReadSql, principal: ExperiencePrincipal, id: string) {
    return decode<ReviewSnapshot>(
      sql.get<Payload>(
        "SELECT payload FROM experience_reviews WHERE id = ? AND owner_id = ? AND mode = ?",
        id,
        principal.ownerId,
        this.mode,
      ),
    );
  }
  private active(value: { revoked: boolean; expiresAt: number }) {
    if (value.revoked) fail("REVOKED");
    if (value.expiresAt <= this.now()) fail("EXPIRED");
  }
  private expiry(expiresAt: number, maximum = this.now() + 30 * 86400000) {
    if (expiresAt <= this.now() || expiresAt > maximum) fail("INVALID_EXPIRY");
  }
  createCard(
    principal: ExperiencePrincipal,
    raw: z.input<typeof CreateExperienceCardSchema>,
  ): ExperienceCard {
    this.authorize(principal, "experience:write");
    const input = CreateExperienceCardSchema.parse(raw);
    validateValues(input, input.values, false);
    const card: ExperienceCard = {
      ...input,
      id: randomUUID(),
      revision: 1,
      createdAt: this.now(),
      updatedAt: this.now(),
    };
    this.database.write((sql) =>
      sql.run(
        "INSERT INTO experience_cards(id, owner_id, mode, conversation_id, payload) VALUES(?,?,?,?,?)",
        card.id,
        principal.ownerId,
        this.mode,
        card.conversationId,
        JSON.stringify(card),
      ),
    );
    return card;
  }
  listCards(principal: ExperiencePrincipal, conversationId: string): ExperienceCard[] {
    this.authorize(principal, "experience:read");
    return this.database.read((sql) =>
      sql
        .all<Payload>(
          "SELECT payload FROM experience_cards WHERE owner_id = ? AND mode = ? AND conversation_id = ? ORDER BY rowid LIMIT 200",
          principal.ownerId,
          this.mode,
          conversationId,
        )
        .map((row) => decode<ExperienceCard>(row)),
    );
  }
  updateCard(
    principal: ExperiencePrincipal,
    raw: z.input<typeof UpdateExperienceCardSchema>,
  ): ExperienceCard {
    this.authorize(principal, "experience:write");
    const input = UpdateExperienceCardSchema.parse(raw);
    return this.database.write((sql) => {
      const card = this.card(sql, principal, input.cardId);
      if (card.revision !== input.expectedRevision) fail("REVISION_CONFLICT");
      if (input.html !== undefined && card.kind !== "html") fail("INVALID_CARD_KIND");
      const next = {
        ...card,
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.values === undefined ? {} : { values: input.values }),
        ...(input.html === undefined ? {} : { html: input.html }),
        revision: card.revision + 1,
        updatedAt: this.now(),
      };
      validateValues(next, next.values, false);
      sql.run(
        "UPDATE experience_cards SET payload = ? WHERE id = ?",
        JSON.stringify(next),
        card.id,
      );
      return next;
    });
  }
  submitCard(
    principal: ExperiencePrincipal,
    raw: z.input<typeof SubmitExperienceCardSchema>,
  ): ExperienceSubmission {
    this.authorize(principal, "experience:write");
    const input = SubmitExperienceCardSchema.parse(raw);
    return this.database.write((sql) => {
      const card = this.card(sql, principal, input.cardId);
      const existing = sql.get<Payload>(
        "SELECT payload FROM experience_submissions WHERE card_id = ? AND client_id = ?",
        card.id,
        input.clientSubmitId,
      );
      if (existing) {
        const receipt = decode<ExperienceSubmission>(existing);
        if (
          receipt.expectedRevision !== input.expectedRevision ||
          canonical(receipt.values) !== canonical(input.values)
        )
          fail("IDEMPOTENCY_CONFLICT");
        return receipt;
      }
      if (card.kind !== "form") fail("INVALID_CARD_KIND");
      if (card.revision !== input.expectedRevision) fail("REVISION_CONFLICT");
      validateValues(card, input.values, true);
      const receipt: ExperienceSubmission = {
        ...input,
        id: randomUUID(),
        createdAt: this.now(),
        delivery: "local_only",
      };
      sql.run(
        "INSERT INTO experience_submissions(id,card_id,owner_id,mode,client_id,payload) VALUES(?,?,?,?,?,?)",
        receipt.id,
        card.id,
        principal.ownerId,
        this.mode,
        input.clientSubmitId,
        JSON.stringify(receipt),
      );
      sql.run(
        "UPDATE experience_cards SET payload = ? WHERE id = ?",
        JSON.stringify({
          ...card,
          values: input.values,
          submission: receipt,
          revision: card.revision + 1,
          updatedAt: this.now(),
        }),
        card.id,
      );
      return receipt;
    });
  }
  listSubmissions(principal: ExperiencePrincipal, cardId: string): ExperienceSubmission[] {
    this.authorize(principal, "experience:read");
    return this.database.read((sql) => {
      this.card(sql, principal, cardId);
      return sql
        .all<Payload>(
          "SELECT payload FROM experience_submissions WHERE card_id = ? ORDER BY rowid",
          cardId,
        )
        .map((row) => decode<ExperienceSubmission>(row));
    });
  }
  // Idempotent Agent-output card writer. The stable cardKey lets the parent upsert
  // form/live/HTML cards as Agent responses stream, without reusing a card id or revision.
  putCard(
    principal: ExperiencePrincipal,
    raw: z.input<typeof CreateExperienceCardSchema> & { cardKey: string },
  ): ExperienceCard {
    this.authorize(principal, "experience:write");
    const input = CreateExperienceCardSchema.parse(raw);
    const cardKey = input.cardKey;
    if (!cardKey) fail("INVALID_CARD_KEY");
    validateValues(input, input.values, false);
    return this.database.write((sql) => {
      const existing = sql.get<Payload>(
        "SELECT payload FROM experience_cards WHERE owner_id = ? AND mode = ? AND conversation_id = ? AND json_extract(payload, '$.cardKey') = ?",
        principal.ownerId,
        this.mode,
        input.conversationId,
        cardKey,
      );
      if (existing) {
        const card = decode<ExperienceCard>(existing);
        const next = {
          ...card,
          title: input.title,
          kind: input.kind,
          fields: input.fields,
          values: input.values,
          html: input.html,
          htmlTier: input.htmlTier,
          revision: card.revision + 1,
          updatedAt: this.now(),
        };
        validateValues(next, next.values, false);
        sql.run(
          "UPDATE experience_cards SET payload = ? WHERE id = ?",
          JSON.stringify(next),
          card.id,
        );
        return next;
      }
      const card: ExperienceCard = {
        ...input,
        id: randomUUID(),
        revision: 1,
        createdAt: this.now(),
        updatedAt: this.now(),
      };
      sql.run(
        "INSERT INTO experience_cards(id, owner_id, mode, conversation_id, payload) VALUES(?,?,?,?,?)",
        card.id,
        principal.ownerId,
        this.mode,
        card.conversationId,
        JSON.stringify(card),
      );
      return card;
    });
  }
  submitAgentValues(
    principal: ExperiencePrincipal,
    input: {
      conversationId: string;
      cardKey: string;
      clientSubmitId: string;
      values: ExperienceValues;
    },
  ): ExperienceSubmission {
    this.authorize(principal, "experience:write");
    const card = this.database.read((sql) => {
      const row = sql.get<Payload>(
        "SELECT payload FROM experience_cards WHERE owner_id = ? AND mode = ? AND conversation_id = ? AND json_extract(payload, '$.cardKey') = ?",
        principal.ownerId,
        this.mode,
        input.conversationId,
        input.cardKey,
      );
      if (!row) fail("NOT_FOUND");
      return decode<ExperienceCard>(row);
    });
    return this.submitCard(principal, {
      cardId: card.id,
      expectedRevision: card.revision,
      clientSubmitId: input.clientSubmitId,
      values: input.values,
    });
  }
  seedDemo(principal: ExperiencePrincipal): ExperienceCard[] {
    if (this.mode !== "demo") fail("DEMO_ONLY");
    this.authorize(principal, "experience:write");
    const existing = this.listCards(principal, "demo-main");
    if (existing.length) return existing;
    return [
      this.createCard(principal, {
        conversationId: "demo-main",
        title: "Plan a quiet afternoon",
        kind: "form",
        fields: [
          {
            id: "activity",
            label: "Activity",
            kind: "choice",
            options: ["Read", "Walk"],
            required: true,
          },
        ],
        values: {},
      }),
      this.createCard(principal, {
        conversationId: "demo-main",
        title: "Local progress preview",
        kind: "live",
        values: { state: "ready", progress: 75 },
      }),
      this.createCard(principal, {
        conversationId: "demo-main",
        title: "HTML preview",
        kind: "html",
        htmlTier: "static",
        html: "<h2>Afternoon plan</h2><p>This preview cannot run scripts or send messages.</p>",
        values: {},
      }),
    ];
  }
  async send(principal: ExperiencePrincipal, _text: string): Promise<never> {
    this.live();
    this.authorize(principal, "experience:write");
    return fail("TRANSPORT_NOT_CONFIGURED");
  }
  async createReview(
    principal: ExperiencePrincipal,
    raw: z.input<typeof CreateReviewSchema>,
  ): Promise<ReviewSnapshot> {
    this.live();
    this.authorize(principal, "experience:review");
    const input = CreateReviewSchema.parse(raw);
    this.expiry(input.expiresAt);
    return this.database.write((sql) => {
      if (input.supersedesSnapshotId)
        this.active(this.review(sql, principal, input.supersedesSnapshotId));
      const sections = [...new Set(input.cardIds)].map((id) => {
        const card = this.card(sql, principal, id);
        return {
          id: randomUUID(),
          title: card.title,
          kind: card.kind,
          fields: card.fields,
          values: card.values,
          html: card.html,
          htmlTier: card.htmlTier,
        };
      });
      const snapshot: ReviewSnapshot = {
        id: randomUUID(),
        title: input.title,
        sections,
        createdAt: this.now(),
        expiresAt: input.expiresAt,
        revoked: false,
        ...(input.supersedesSnapshotId ? { supersedesSnapshotId: input.supersedesSnapshotId } : {}),
      };
      const payload = JSON.stringify(snapshot);
      if (Buffer.byteLength(payload, "utf8") > 512 * 1024) fail("PAYLOAD_TOO_LARGE");
      sql.run(
        "INSERT INTO experience_reviews(id, owner_id, mode, payload) VALUES(?,?,?,?)",
        snapshot.id,
        principal.ownerId,
        this.mode,
        payload,
      );
      return snapshot;
    });
  }
  listReviews(principal: ExperiencePrincipal): ReviewSnapshot[] {
    this.authorize(principal, "experience:review");
    return this.database.read((sql) =>
      sql
        .all<Payload>(
          "SELECT payload FROM experience_reviews WHERE owner_id = ? AND mode = ? ORDER BY rowid DESC LIMIT 200",
          principal.ownerId,
          this.mode,
        )
        .map((row) => decode<ReviewSnapshot>(row)),
    );
  }
  getReview(principal: ExperiencePrincipal, id: string): OwnerReview {
    this.authorize(principal, "experience:review");
    return this.database.read((sql) => ({
      ...this.review(sql, principal, id),
      comments: this.comments(sql, id),
      invites: sql
        .all<Payload>(
          "SELECT payload FROM experience_invites WHERE review_id = ? ORDER BY rowid",
          id,
        )
        .map((row) => decode<ReviewInvite>(row)),
    }));
  }
  revokeReview(principal: ExperiencePrincipal, id: string) {
    this.authorize(principal, "experience:review");
    this.database.write((sql) => {
      const review = this.review(sql, principal, id);
      sql.run(
        "UPDATE experience_reviews SET payload = ? WHERE id = ?",
        JSON.stringify({ ...review, revoked: true }),
        id,
      );
    });
  }
  private async derive(password: string, salt: string) {
    if (this.hashesInFlight >= 8) fail("RATE_LIMITED");
    this.hashesInFlight++;
    try {
      return await passwordHash(password, salt);
    } finally {
      this.hashesInFlight--;
    }
  }
  async createInvite(
    principal: ExperiencePrincipal,
    raw: z.input<typeof CreateReviewInviteSchema>,
  ): Promise<ReviewInvite & { token: string }> {
    this.live();
    this.authorize(principal, "experience:review");
    const input = CreateReviewInviteSchema.parse(raw);
    const salt = input.password ? randomBytes(16).toString("hex") : null;
    const password =
      input.password && salt ? (await this.derive(input.password, salt)).toString("hex") : null;
    const secret = token();
    return this.database.write((sql) => {
      const review = this.review(sql, principal, input.reviewId);
      this.active(review);
      this.expiry(input.expiresAt, review.expiresAt);
      const invite: ReviewInvite = {
        id: randomUUID(),
        reviewId: input.reviewId,
        label: input.label,
        permission: input.permission,
        expiresAt: input.expiresAt,
        revoked: false,
        passwordProtected: password !== null,
      };
      sql.run(
        "INSERT INTO experience_invites(id, review_id, token_hash, password_salt, password_hash, payload) VALUES(?,?,?,?,?,?)",
        invite.id,
        review.id,
        hash(secret),
        salt,
        password,
        JSON.stringify(invite),
      );
      return { ...invite, token: secret };
    });
  }
  revokeInvite(principal: ExperiencePrincipal, input: { reviewId: string; inviteId: string }) {
    this.authorize(principal, "experience:review");
    this.database.write((sql) => {
      this.review(sql, principal, input.reviewId);
      const invite = decode<ReviewInvite>(
        sql.get<Payload>(
          "SELECT payload FROM experience_invites WHERE id = ? AND review_id = ?",
          input.inviteId,
          input.reviewId,
        ),
      );
      sql.run(
        "UPDATE experience_invites SET payload = ? WHERE id = ?",
        JSON.stringify({ ...invite, revoked: true }),
        invite.id,
      );
    });
  }
  private checkInvite(sql: ReadSql, row: InviteRow | undefined) {
    if (!row) fail("UNAUTHORIZED");
    const invite = decode<ReviewInvite>(row);
    this.active(invite);
    const review = decode<ReviewSnapshot>(
      sql.get<Payload>(
        "SELECT payload FROM experience_reviews WHERE id = ? AND mode = 'live'",
        row.review_id,
      ),
    );
    this.active(review);
    return { invite, review };
  }
  async unlockInvite(
    raw: z.input<typeof UnlockReviewInviteSchema>,
  ): Promise<{ token: string; expiresAt: number }> {
    this.live();
    const input = UnlockReviewInviteSchema.parse(raw);
    const key = hash(input.token);
    for (const [id, attempt] of this.attempts)
      if (attempt.until <= this.now()) this.attempts.delete(id);
    const attempt = this.attempts.get(key);
    if ((attempt?.count ?? 0) >= 5 || this.attempts.size >= 1000) fail("RATE_LIMITED");
    this.attempts.set(key, {
      count: (attempt?.count ?? 0) + 1,
      until: attempt?.until ?? this.now() + 60000,
    });
    const row = this.database.read((sql) => {
      const found = sql.get<InviteRow>(
        "SELECT * FROM experience_invites WHERE token_hash = ?",
        key,
      );
      this.checkInvite(sql, found);
      return found!;
    });
    if (row.password_hash && row.password_salt) {
      const derived = await this.derive(input.password ?? "", row.password_salt);
      if (!timingSafeEqual(derived, Buffer.from(row.password_hash, "hex"))) fail("UNAUTHORIZED");
    }
    const secret = token();
    const expiresAt = this.database.write((sql) => {
      // Recheck after asynchronous password work, including revocations during hashing.
      const current = sql.get<InviteRow>(
        "SELECT * FROM experience_invites WHERE token_hash = ?",
        key,
      );
      const { invite, review } = this.checkInvite(sql, current);
      const expiry = Math.min(invite.expiresAt, review.expiresAt, this.now() + 3600000);
      sql.run("DELETE FROM experience_sessions WHERE expires_at <= ?", this.now());
      const count = sql.get<{ count: number }>(
        "SELECT COUNT(*) AS count FROM experience_sessions WHERE invite_id = ?",
        invite.id,
      );
      if ((count?.count ?? 0) >= 100) fail("RATE_LIMITED");
      sql.run(
        "INSERT INTO experience_sessions(token_hash, invite_id, expires_at) VALUES(?,?,?)",
        hash(secret),
        invite.id,
        expiry,
      );
      return expiry;
    });
    return { token: secret, expiresAt };
  }
  private session(sql: ReadSql, secret: string) {
    this.live();
    if (secret.length > 100) fail("UNAUTHORIZED");
    const session = sql.get<{ invite_id: string; expires_at: number }>(
      "SELECT invite_id, expires_at FROM experience_sessions WHERE token_hash = ?",
      hash(secret),
    );
    if (!session) fail("UNAUTHORIZED");
    const result = this.checkInvite(
      sql,
      sql.get<InviteRow>("SELECT * FROM experience_invites WHERE id = ?", session.invite_id),
    );
    if (session.expires_at <= this.now()) fail("EXPIRED");
    return result;
  }
  private comments(sql: ReadSql, reviewId: string, publicOnly = false) {
    return sql
      .all<Payload>(
        "SELECT payload FROM experience_comments WHERE review_id = ? AND (? = 0 OR COALESCE(json_extract(payload, '$.visibility'), 'public') = 'public') ORDER BY rowid LIMIT 1000",
        reviewId,
        publicOnly ? 1 : 0,
      )
      .map((row) => decode<ReviewComment>(row));
  }
  readReview(secret: string): PublicReview {
    return this.database.read((sql) => {
      const { invite, review } = this.session(sql, secret);
      const { supersedesSnapshotId: _privateLink, ...snapshot } = review;
      const comments = this.comments(sql, review.id, true).map(
        ({ resolvedInSnapshotId: _privateResolution, ...comment }) => comment,
      );
      return { ...snapshot, permission: invite.permission, comments };
    });
  }
  private validateComment(
    sql: ReadSql,
    review: ReviewSnapshot,
    input: z.infer<typeof AddReviewCommentSchema>,
    visibility: "public" | "internal",
  ) {
    const section = review.sections.find((value) => value.id === input.sectionId);
    if (!section) fail("NOT_FOUND");
    if (input.parentId) {
      const parent = decode<ReviewComment>(
        sql.get<Payload>(
          "SELECT payload FROM experience_comments WHERE id = ? AND review_id = ?",
          input.parentId,
          review.id,
        ),
      );
      if (visibility === "public" && parent.visibility === "internal") fail("INVALID_THREAD");
      if (parent.sectionId !== input.sectionId) fail("INVALID_THREAD");
    }
    if (input.quote) {
      // Offsets are UTF-16 indices into this immutable, plain-text section projection.
      const text = Object.values(section.values).map(String).join("\n");
      const { text: quote, prefix = "", suffix = "", start, end } = input.quote;
      if ((start === undefined) !== (end === undefined)) fail("INVALID_ANCHOR");
      if (start !== undefined && end !== undefined) {
        if (
          end <= start ||
          text.slice(start, end) !== quote ||
          !text.slice(0, start).endsWith(prefix) ||
          !text.slice(end).startsWith(suffix)
        )
          fail("INVALID_ANCHOR");
      } else if (!text.includes(`${prefix}${quote}${suffix}`)) fail("INVALID_ANCHOR");
    }
  }
  private event(
    sql: WriteSql,
    reviewId: string,
    comment: ReviewComment,
    details: Omit<ReviewCommentEvent, "id" | "reviewId" | "commentId" | "createdAt">,
  ) {
    const event: ReviewCommentEvent = {
      ...details,
      id: randomUUID(),
      reviewId,
      commentId: comment.id,
      createdAt: this.now(),
    };
    sql.run(
      "INSERT INTO experience_comment_events(id, review_id, comment_id, payload) VALUES(?,?,?,?)",
      event.id,
      reviewId,
      comment.id,
      JSON.stringify(event),
    );
  }
  ownerComment(
    principal: ExperiencePrincipal,
    raw: z.input<typeof AddOwnerReviewCommentSchema>,
  ): ReviewComment {
    this.live();
    this.authorize(principal, "experience:review");
    const input = AddOwnerReviewCommentSchema.parse(raw);
    return this.database.write((sql) => {
      const review = this.review(sql, principal, input.reviewId);
      this.active(review);
      const visibility = input.visibility ?? "public";
      const request = JSON.stringify([
        input.sectionId,
        input.body,
        visibility,
        input.parentId ?? null,
        input.quote ?? null,
      ]);
      const existing = sql.get<Payload & { request: string }>(
        "SELECT payload, request FROM experience_comments WHERE review_id = ? AND actor_key = ? AND client_id = ?",
        review.id,
        `owner:${principal.ownerId}`,
        input.clientSubmitId,
      );
      if (existing) {
        if (existing.request !== request) fail("IDEMPOTENCY_CONFLICT");
        return decode<ReviewComment>(existing);
      }
      this.validateComment(sql, review, input, visibility);
      const count = sql.get<{ count: number }>(
        "SELECT COUNT(*) AS count FROM experience_comments WHERE review_id = ?",
        review.id,
      );
      if ((count?.count ?? 0) >= 1000) fail("RATE_LIMITED");
      const comment: ReviewComment = {
        id: randomUUID(),
        sectionId: input.sectionId,
        body: input.body,
        author: "Owner",
        authorRole: "owner",
        visibility,
        parentId: input.parentId,
        quote: input.quote,
        status: "open",
        revision: 1,
        createdAt: this.now(),
      };
      sql.run(
        "INSERT INTO experience_comments(id, review_id, invite_id, actor_key, client_id, request, payload) VALUES(?,?,NULL,?,?,?,?)",
        comment.id,
        review.id,
        `owner:${principal.ownerId}`,
        input.clientSubmitId,
        request,
        JSON.stringify(comment),
      );
      this.event(sql, review.id, comment, {
        actorRole: "owner",
        kind: input.parentId ? "reply" : "created",
      });
      return comment;
    });
  }
  reviewEvents(principal: ExperiencePrincipal, reviewId: string): ReviewCommentEvent[] {
    this.authorize(principal, "experience:review");
    return this.database.read((sql) => {
      this.review(sql, principal, reviewId);
      return sql
        .all<Payload>(
          "SELECT payload FROM experience_comment_events WHERE review_id = ? ORDER BY rowid",
          reviewId,
        )
        .map((row) => decode<ReviewCommentEvent>(row));
    });
  }
  comment(secret: string, raw: z.input<typeof AddReviewCommentSchema>): ReviewComment {
    const input = AddReviewCommentSchema.parse(raw);
    return this.database.write((sql) => {
      const { invite, review } = this.session(sql, secret);
      if (invite.permission !== "comment") fail("FORBIDDEN");
      if (!review.sections.some((section) => section.id === input.sectionId)) fail("NOT_FOUND");
      const request = JSON.stringify(
        input.parentId || input.quote
          ? [input.sectionId, input.body, input.parentId ?? null, input.quote ?? null]
          : [input.sectionId, input.body],
      );
      const existing = sql.get<Payload & { request: string }>(
        "SELECT request, payload FROM experience_comments WHERE invite_id = ? AND client_id = ?",
        invite.id,
        input.clientSubmitId,
      );
      if (existing) {
        if (existing.request !== request) fail("IDEMPOTENCY_CONFLICT");
        return decode<ReviewComment>(existing);
      }
      if (input.parentId) {
        const parent = sql.get<Payload>(
          "SELECT payload FROM experience_comments WHERE id = ? AND review_id = ? AND COALESCE(json_extract(payload, '$.visibility'), 'public') = 'public'",
          input.parentId,
          review.id,
        );
        if (!parent) fail("NOT_FOUND");
      }
      this.validateComment(sql, review, input, "public");
      const count = sql.get<{ count: number }>(
        "SELECT COUNT(*) AS count FROM experience_comments WHERE review_id = ?",
        review.id,
      );
      if ((count?.count ?? 0) >= 1000) fail("RATE_LIMITED");
      const comment: ReviewComment = {
        id: randomUUID(),
        sectionId: input.sectionId,
        body: input.body,
        author: invite.label,
        status: "open",
        revision: 1,
        createdAt: this.now(),
        visibility: "public",
        authorRole: "reviewer",
        parentId: input.parentId,
        quote: input.quote,
      };
      sql.run(
        "INSERT INTO experience_comments(id, review_id, invite_id, actor_key, client_id, request, payload) VALUES(?,?,?,?,?,?,?)",
        comment.id,
        review.id,
        invite.id,
        `invite:${invite.id}`,
        input.clientSubmitId,
        request,
        JSON.stringify(comment),
      );
      this.event(sql, review.id, comment, {
        actorRole: "reviewer",
        kind: input.parentId ? "reply" : "created",
      });
      return comment;
    });
  }
  resolveComment(principal: ExperiencePrincipal, raw: z.input<typeof ResolveReviewCommentSchema>) {
    this.live();
    this.authorize(principal, "experience:review");
    const input = ResolveReviewCommentSchema.parse(raw);
    this.database.write((sql) => {
      const review = this.review(sql, principal, input.reviewId);
      this.active(review);
      const comment = decode<ReviewComment>(
        sql.get<Payload>(
          "SELECT payload FROM experience_comments WHERE id = ? AND review_id = ?",
          input.commentId,
          review.id,
        ),
      );
      if (comment.revision !== input.expectedRevision) fail("REVISION_CONFLICT");
      if (input.resolvedInSnapshotId) {
        let linked = this.review(sql, principal, input.resolvedInSnapshotId);
        this.active(linked);
        let found = false;
        for (let depth = 0; depth < 200 && linked.supersedesSnapshotId; depth++) {
          if (linked.supersedesSnapshotId === review.id) {
            found = true;
            break;
          }
          linked = this.review(sql, principal, linked.supersedesSnapshotId);
        }
        if (!found) fail("INVALID_SNAPSHOT_LINK");
      }
      const resolved = input.status === "resolved" || input.status === "wontfix";
      const updated: ReviewComment = {
        ...comment,
        status: input.status,
        revision: comment.revision + 1,
        updatedAt: this.now(),
        resolutionNote: input.resolutionNote ?? comment.resolutionNote,
        resolvedInSnapshotId: resolved
          ? (input.resolvedInSnapshotId ?? comment.resolvedInSnapshotId)
          : undefined,
        resolvedAt: resolved ? this.now() : undefined,
      };
      sql.run(
        "UPDATE experience_comments SET payload = ? WHERE id = ?",
        JSON.stringify(updated),
        comment.id,
      );
      this.event(sql, review.id, comment, {
        actorRole: "owner",
        kind: "resolution",
        fromStatus: comment.status,
        toStatus: input.status,
        note: input.resolutionNote,
        refSnapshotId: input.resolvedInSnapshotId,
      });
    });
  }
}

export function bindExperienceReviewLifecycleApi(
  service: PersonalExperienceService,
  principal: ExperiencePrincipal,
): ExperienceReviewLifecycleApi {
  return {
    ownerComment: async (input) => service.ownerComment(principal, input),
    events: async (reviewId) => service.reviewEvents(principal, reviewId),
  };
}

export function bindExperienceApi(
  service: PersonalExperienceService,
  principal: ExperiencePrincipal,
): ExperienceApi {
  return {
    info: () => service.info(),
    listCards: async (id) => service.listCards(principal, id),
    submitCard: async (input) => service.submitCard(principal, input),
    send: (text) => service.send(principal, text),
    listReviews: async () => service.listReviews(principal),
    getReview: async (id) => service.getReview(principal, id),
    createReview: (input) => service.createReview(principal, input),
    createInvite: (input) => service.createInvite(principal, input),
    revokeReview: async (id) => service.revokeReview(principal, id),
    revokeInvite: async (input) => service.revokeInvite(principal, input),
    resolveComment: async (input) => service.resolveComment(principal, input),
  };
}
