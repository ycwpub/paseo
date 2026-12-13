import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, expect, test } from "vitest";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import { personalExperienceSchema } from "./schema.js";
import { PersonalExperienceService } from "./service.js";
import { createReviewHandler } from "./portal.js";

let directory: string;
let database: DaemonDatabase;
let service: PersonalExperienceService;
let now: number;
const owner = {
  ownerId: "alice",
  scopes: ["experience:read", "experience:write", "experience:review"],
};
const form = {
  conversationId: "main",
  title: "Lunch",
  kind: "form" as const,
  fields: [
    {
      id: "meal",
      label: "Meal",
      required: true,
      kind: "choice" as const,
      options: ["Soup", "Rice"],
    },
  ],
  values: {},
};
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "paseo-experience-"));
  now = Date.parse("2026-12-12T12:00:00Z");
  database = openDaemonDatabase({
    path: join(directory, "experience.sqlite"),
    modules: [personalExperienceSchema],
    logger: pino({ level: "silent" }),
  });
  service = new PersonalExperienceService(database, { now: () => now, mode: "live" });
});
afterEach(() => {
  database.close();
  rmSync(directory, { recursive: true, force: true });
});

test("version-bound form submit is durable and idempotent, not a send", () => {
  const card = service.createCard(owner, form);
  const input = {
    cardId: card.id,
    expectedRevision: 1,
    clientSubmitId: "retry-one",
    values: { meal: "Soup" },
  };
  const receipt = service.submitCard(owner, input);
  expect(receipt.delivery).toBe("local_only");
  database.close();
  expect(statSync(join(directory, "experience.sqlite")).mode & 0o777).toBe(0o600);
  database = openDaemonDatabase({
    path: join(directory, "experience.sqlite"),
    modules: [personalExperienceSchema],
    logger: pino({ level: "silent" }),
  });
  service = new PersonalExperienceService(database, { now: () => now, mode: "live" });
  expect(service.submitCard(owner, input)).toEqual(receipt);
  expect(() => service.submitCard(owner, { ...input, values: { meal: "Rice" } })).toThrow(
    /IDEMPOTENCY_CONFLICT/,
  );
  expect(() => service.submitCard(owner, { ...input, clientSubmitId: "another" })).toThrow(
    /REVISION_CONFLICT/,
  );
  expect(service.listCards(owner, "main")[0].submission).toEqual(receipt);
});

test("permissions, ownership, field validation and stale revisions are enforced in SQLite transactions", () => {
  expect(() => service.createCard({ ...owner, scopes: ["experience:read"] }, form)).toThrow(
    /FORBIDDEN/,
  );
  const card = service.createCard(owner, form);
  const input = {
    cardId: card.id,
    expectedRevision: 1,
    clientSubmitId: "one",
    values: { meal: "Soup" },
  };
  expect(() => service.submitCard({ ...owner, ownerId: "bob" }, input)).toThrow(/NOT_FOUND/);
  expect(service.listCards({ ...owner, ownerId: "bob" }, "main")).toEqual([]);
  expect(() => service.submitCard(owner, { ...input, values: { meal: "Pizza" } })).toThrow(
    /INVALID_VALUES/,
  );
  expect(() => service.submitCard(owner, { ...input, values: { secret: "x" } })).toThrow(
    /INVALID_VALUES/,
  );
  service.updateCard(owner, { cardId: card.id, expectedRevision: 1, title: "Dinner", values: {} });
  expect(() => service.submitCard(owner, input)).toThrow(/REVISION_CONFLICT/);
});

test("live cards retain stable identity and latest revision; old updates cannot roll them back", () => {
  const card = service.createCard(owner, {
    conversationId: "main",
    title: "Run",
    kind: "live",
    values: { state: "running" },
  });
  expect(
    service.updateCard(owner, {
      cardId: card.id,
      expectedRevision: 1,
      values: { state: "complete" },
    }),
  ).toMatchObject({ id: card.id, revision: 2 });
  expect(() =>
    service.updateCard(owner, {
      cardId: card.id,
      expectedRevision: 1,
      values: { state: "running" },
    }),
  ).toThrow(/REVISION_CONFLICT/);
  expect(service.listCards(owner, "main")[0].values.state).toBe("complete");
});

test("demo is isolated, explicitly labeled and cannot create invites or send", async () => {
  const demo = new PersonalExperienceService(database, { now: () => now, mode: "demo" });
  expect(demo.info()).toMatchObject({
    mode: "demo",
    canSend: false,
    label: expect.stringMatching(/DEMO/),
  });
  const cards = demo.seedDemo(owner);
  expect(demo.seedDemo(owner).map((c) => c.id)).toEqual(cards.map((c) => c.id));
  expect(service.listCards(owner, "demo-main")).toEqual([]);
  expect(demo.listCards(owner, "main")).toEqual([]);
  await expect(demo.send(owner, "hello")).rejects.toThrow(/DEMO_READ_ONLY/);
  await expect(
    demo.createReview(owner, { title: "Demo", cardIds: [cards[0].id], expiresAt: now + 1000 }),
  ).rejects.toThrow(/DEMO_READ_ONLY/);
  expect(service.listReviews(owner)).toEqual([]);
});

async function reviewFixture(permission: "read" | "comment" = "comment") {
  const card = service.createCard(owner, form);
  const review = await service.createReview(owner, {
    title: "Review",
    cardIds: [card.id],
    expiresAt: now + 10000,
  });
  const invite = await service.createInvite(owner, {
    reviewId: review.id,
    label: "Reviewer",
    permission,
    password: "strong-secret",
    expiresAt: now + 5000,
  });
  return { card, review, invite };
}

test("review snapshots are immutable and never expose live conversation or other owner data", async () => {
  const { card, review, invite } = await reviewFixture();
  service.updateCard(owner, {
    cardId: card.id,
    expectedRevision: 1,
    title: "Secret new title",
    values: {},
  });
  await expect(service.unlockInvite({ token: invite.token, password: "wrong" })).rejects.toThrow(
    /UNAUTHORIZED/,
  );
  const session = await service.unlockInvite({ token: invite.token, password: "strong-secret" });
  const publicReview = service.readReview(session.token);
  expect(publicReview.sections[0].title).toBe("Lunch");
  expect(JSON.stringify(publicReview)).not.toMatch(/alice|conversationId|strong-secret|Secret new/);
  expect(() => service.getReview({ ...owner, ownerId: "bob" }, review.id)).toThrow(/NOT_FOUND/);
  expect(() => service.createCard({ ...owner, scopes: [] }, form)).toThrow(/FORBIDDEN/);
  expect(JSON.stringify(service.getReview(owner, review.id))).not.toContain(invite.token);
});

test("comments are bound to sections; read-only invites cannot write and statuses belong to owner", async () => {
  const { review, invite } = await reviewFixture("read");
  const session = await service.unlockInvite({ token: invite.token, password: "strong-secret" });
  const sectionId = service.readReview(session.token).sections[0].id;
  const input = { sectionId, clientSubmitId: "note-1", body: "Please revise" };
  expect(() => service.comment(session.token, input)).toThrow(/FORBIDDEN/);
  const write = await service.createInvite(owner, {
    reviewId: review.id,
    label: "Editor",
    permission: "comment",
    password: "another-secret",
    expiresAt: now + 5000,
  });
  const editor = await service.unlockInvite({ token: write.token, password: "another-secret" });
  expect(() => service.comment(editor.token, { ...input, sectionId: "other" })).toThrow(
    /NOT_FOUND/,
  );
  const comment = service.comment(editor.token, input);
  expect(service.comment(editor.token, input)).toEqual(comment);
  expect(() => service.comment(editor.token, { ...input, body: "changed" })).toThrow(
    /IDEMPOTENCY_CONFLICT/,
  );
  service.resolveComment(owner, {
    reviewId: review.id,
    commentId: comment.id,
    expectedRevision: 1,
    status: "resolved",
  });
  expect(service.readReview(editor.token).comments[0]).toMatchObject({
    status: "resolved",
    revision: 2,
  });
  expect(() =>
    service.resolveComment(owner, {
      reviewId: review.id,
      commentId: comment.id,
      expectedRevision: 1,
      status: "open",
    }),
  ).toThrow(/REVISION_CONFLICT/);
});

test("invite expiry and revocation invalidate already unlocked sessions; snapshot revoke invalidates all", async () => {
  const { review, invite } = await reviewFixture();
  const session = await service.unlockInvite({ token: invite.token, password: "strong-secret" });
  now += 5000;
  expect(() => service.readReview(session.token)).toThrow(/EXPIRED/);
  now -= 5000;
  service.revokeInvite(owner, { reviewId: review.id, inviteId: invite.id });
  expect(() => service.readReview(session.token)).toThrow(/REVOKED/);
  await expect(
    service.unlockInvite({ token: invite.token, password: "strong-secret" }),
  ).rejects.toThrow(/REVOKED/);
  const next = await service.createInvite(owner, {
    reviewId: review.id,
    label: "Next",
    permission: "comment",
    expiresAt: now + 9000,
  });
  const second = await service.unlockInvite({ token: next.token });
  service.revokeReview(owner, review.id);
  expect(() => service.readReview(second.token)).toThrow(/REVOKED/);
});

test("snapshot expiry, invalid expiry, cross-review revoke and cross-owner snapshots fail closed", async () => {
  const { card, review, invite } = await reviewFixture();
  await expect(
    service.createReview(
      { ...owner, ownerId: "bob" },
      { title: "Leak", cardIds: [card.id], expiresAt: now + 1000 },
    ),
  ).rejects.toThrow(/NOT_FOUND/);
  await expect(
    service.createInvite(owner, {
      reviewId: review.id,
      label: "Late",
      permission: "read",
      expiresAt: now + 20000,
    }),
  ).rejects.toThrow(/INVALID_EXPIRY/);
  const other = await service.createReview(owner, {
    title: "Other",
    cardIds: [card.id],
    expiresAt: now + 1000,
  });
  expect(() => service.revokeInvite(owner, { reviewId: other.id, inviteId: invite.id })).toThrow(
    /NOT_FOUND/,
  );
  const session = await service.unlockInvite({ token: invite.token, password: "strong-secret" });
  now += 10000;
  expect(() => service.readReview(session.token)).toThrow(/EXPIRED/);
});

test("portal is independent, strictly scoped, escaped and credentialed without CORS or live RPC", async () => {
  const handler = createReviewHandler(service, { origin: "https://review.example" });
  expect(await handler(new Request("https://review.example/api/agents"))).toBeUndefined();
  const shell = await handler(new Request("https://review.example/persona-review"));
  expect(shell?.headers.get("content-security-policy")).toMatch(/default-src 'none'/);
  expect(shell?.headers.get("cache-control")).toBe("no-store");
  expect(await shell?.text()).not.toMatch(/6767|daemon|\/api\/agents/);
  const { invite } = await reviewFixture();
  const denied = await handler(
    new Request("https://review.example/persona-review/unlock", {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ token: invite.token }),
    }),
  );
  expect(denied?.status).toBe(403);
  const unlocked = await handler(
    new Request("https://review.example/persona-review/unlock", {
      method: "POST",
      headers: { origin: "https://review.example", "content-type": "application/json" },
      body: JSON.stringify({ token: invite.token, password: "strong-secret" }),
    }),
  );
  expect(unlocked?.status).toBe(200);
  const session = await unlocked!.json();
  const read = await handler(
    new Request("https://review.example/persona-review/snapshot", {
      headers: { authorization: `Bearer ${session.token}` },
    }),
  );
  expect(read?.status).toBe(200);
  expect(read?.headers.get("access-control-allow-origin")).toBeNull();
  const invalid = await handler(
    new Request("https://review.example/persona-review/../persona-review/assets/private"),
  );
  expect(invalid?.status).toBe(404);
  const tooLarge = await handler(
    new Request("https://review.example/persona-review/unlock", {
      method: "POST",
      headers: { origin: "https://review.example", "content-type": "application/json" },
      body: "x".repeat(40000),
    }),
  );
  expect(tooLarge?.status).toBe(413);
});

test("SQLite stores token digests and salted password hashes, not credentials", async () => {
  const { invite } = await reviewFixture();
  const session = await service.unlockInvite({ token: invite.token, password: "strong-secret" });
  const stored = database.read((sql) =>
    JSON.stringify({
      invites: sql.all("SELECT * FROM experience_invites"),
      sessions: sql.all("SELECT * FROM experience_sessions"),
    }),
  );
  expect(stored).not.toContain(invite.token);
  expect(stored).not.toContain(session.token);
  expect(stored).not.toContain("strong-secret");
  expect(stored).toContain("password_salt");
});

test("revocation during asynchronous password verification cannot issue a valid session", async () => {
  const { review, invite } = await reviewFixture();
  const pending = service.unlockInvite({ token: invite.token, password: "strong-secret" });
  service.revokeInvite(owner, { reviewId: review.id, inviteId: invite.id });
  await expect(pending).rejects.toThrow(/REVOKED/);
  expect(database.read((sql) => sql.all("SELECT * FROM experience_sessions"))).toEqual([]);
});

test("password attempts are bounded and recover after the rate window", async () => {
  const card = service.createCard(owner, form);
  const review = await service.createReview(owner, {
    title: "Longer review",
    cardIds: [card.id],
    expiresAt: now + 120000,
  });
  const invite = await service.createInvite(owner, {
    reviewId: review.id,
    label: "Reviewer",
    permission: "read",
    password: "strong-secret",
    expiresAt: now + 90000,
  });
  for (let i = 0; i < 5; i++)
    await expect(service.unlockInvite({ token: invite.token, password: "wrong" })).rejects.toThrow(
      /UNAUTHORIZED/,
    );
  await expect(
    service.unlockInvite({ token: invite.token, password: "strong-secret" }),
  ).rejects.toThrow(/RATE_LIMITED/);
  now += 60000;
  const session = await service.unlockInvite({ token: invite.token, password: "strong-secret" });
  expect(service.readReview(session.token).title).toBe("Longer review");
});

test("snapshot payload limits reject oversized copies atomically", async () => {
  const cards = Array.from({ length: 9 }, (_, index) =>
    service.createCard(owner, {
      conversationId: "main",
      title: `Large ${index}`,
      kind: "html",
      html: "x".repeat(64000),
      values: {},
    }),
  );
  await expect(
    service.createReview(owner, {
      title: "Too large",
      cardIds: cards.map((card) => card.id),
      expiresAt: now + 10000,
    }),
  ).rejects.toThrow(/PAYLOAD_TOO_LARGE/);
  expect(service.listReviews(owner)).toEqual([]);
});

test("form field identifiers and choice options are unambiguous and align with value keys", () => {
  for (const fields of [
    [{ ...form.fields[0], id: "__proto__" }],
    [{ ...form.fields[0], id: "x".repeat(101) }],
    [{ ...form.fields[0], options: ["Soup", "Soup"] }],
    [{ ...form.fields[0], kind: "text" as const }],
  ])
    expect(() => service.createCard(owner, { ...form, fields })).toThrow();
});

test("snapshot creation rolls back atomically on missing cards and does not accept wire identity", async () => {
  const card = service.createCard(owner, form);
  await expect(
    service.createReview(owner, {
      title: "Partial",
      cardIds: [card.id, "missing"],
      expiresAt: now + 1000,
    }),
  ).rejects.toThrow(/NOT_FOUND/);
  expect(service.listReviews(owner)).toEqual([]);
  expect(() => service.createCard(owner, { ...form, ownerId: "bob" } as typeof form)).toThrow();
  expect(() =>
    service.createCard(owner, { ...form, fields: [form.fields[0], form.fields[0]] }),
  ).toThrow();
});

test("portal fails closed for missing origin, malformed bodies, foreign sections, forged identities and revoked sessions", async () => {
  const { review, invite } = await reviewFixture();
  const session = await service.unlockInvite({ token: invite.token, password: "strong-secret" });
  const handler = createReviewHandler(service, { origin: "https://review.example" });
  const post = (path: string, payload: unknown, origin = "https://review.example") =>
    handler(
      new Request(`https://review.example/persona-review/${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin,
          authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify(payload),
      }),
    );
  expect(
    (await post("comment", { sectionId: "foreign", clientSubmitId: "one", body: "No" }))?.status,
  ).toBe(404);
  expect(
    (
      await post("comment", {
        sectionId: review.sections[0].id,
        clientSubmitId: "one",
        body: "No",
        ownerId: "alice",
      })
    )?.status,
  ).toBe(400);
  expect((await post("unlock", { token: invite.token }, ""))?.status).toBe(403);
  expect(
    (
      await handler(
        new Request("https://review.example/persona-review/unlock", {
          method: "POST",
          headers: { origin: "https://review.example", "content-type": "application/json" },
          body: "{",
        }),
      )
    )?.status,
  ).toBe(400);
  expect(
    (await handler(new Request("https://review.example/persona-review", { method: "OPTIONS" })))
      ?.status,
  ).toBe(404);
  service.revokeReview(owner, review.id);
  expect(
    (
      await handler(
        new Request("https://review.example/persona-review/snapshot", {
          headers: { authorization: `Bearer ${session.token}` },
        }),
      )
    )?.status,
  ).toBe(410);
});
