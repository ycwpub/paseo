import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { expect, test } from "vitest";
import { openDaemonDatabase, type SchemaModule } from "../database/index.js";
import { personalExperienceSchema } from "./schema.js";
import { PersonalExperienceService } from "./service.js";

test("v1 SQLite upgrades retain old receipts/comments/session and block older writers", async () => {
  const root = mkdtempSync(join(tmpdir(), "experience-upgrade-"));
  const old = {
    ...personalExperienceSchema,
    migrations: personalExperienceSchema.migrations.slice(0, 1),
  };
  const open = (module: SchemaModule) =>
    openDaemonDatabase({
      path: join(root, "db.sqlite"),
      modules: [module],
      logger: pino({ level: "silent" }),
    });
  let db = open(old);
  const owner = {
    ownerId: "alice",
    scopes: ["experience:read", "experience:write", "experience:review"],
  };
  try {
    let service = new PersonalExperienceService(db, { mode: "live" });
    const card = service.createCard(owner, {
      conversationId: "chat",
      kind: "form",
      title: "Form",
      fields: [{ id: "text", label: "Text", kind: "text" }],
      values: {},
    });
    const input = {
      cardId: card.id,
      expectedRevision: 1,
      clientSubmitId: "old-submit",
      values: { text: "kept" },
    };
    const receipt = { ...input, id: "old-receipt", createdAt: Date.now(), delivery: "local_only" };
    db.write((sql) =>
      sql.run(
        "UPDATE experience_cards SET payload = ? WHERE id = ?",
        JSON.stringify({ ...card, values: input.values, submission: receipt }),
        card.id,
      ),
    );
    const review = await service.createReview(owner, {
      title: "Old",
      cardIds: [card.id],
      expiresAt: Date.now() + 60000,
    });
    const invite = await service.createInvite(owner, {
      reviewId: review.id,
      label: "Review",
      permission: "comment",
      expiresAt: Date.now() + 50000,
    });
    const session = await service.unlockInvite({ token: invite.token });
    const commentInput = {
      sectionId: review.sections[0].id,
      clientSubmitId: "old-comment",
      body: "kept",
    };
    const comment = {
      id: "legacy",
      sectionId: commentInput.sectionId,
      body: "kept",
      author: "Review",
      status: "open",
      revision: 1,
      createdAt: Date.now(),
    };
    db.write((sql) =>
      sql.run(
        "INSERT INTO experience_comments(id,review_id,invite_id,client_id,request,payload) VALUES(?,?,?,?,?,?)",
        comment.id,
        review.id,
        invite.id,
        commentInput.clientSubmitId,
        JSON.stringify([commentInput.sectionId, commentInput.body]),
        JSON.stringify(comment),
      ),
    );
    db.close();
    db = open(personalExperienceSchema);
    service = new PersonalExperienceService(db, { mode: "live" });
    expect(service.submitCard(owner, input)).toEqual(receipt);
    expect(service.listCards(owner, "chat")[0].revision).toBe(2);
    expect(() => service.submitCard(owner, { ...input, clientSubmitId: "stale-revision" })).toThrow(
      /REVISION_CONFLICT/,
    );
    expect(service.comment(session.token, commentInput)).toEqual(comment);
    expect(service.readReview(session.token).comments).toEqual([comment]);
    service.ownerComment(owner, {
      ...commentInput,
      reviewId: review.id,
      clientSubmitId: "new",
      visibility: "internal",
      body: "private",
    });
    expect(service.readReview(session.token).comments).toEqual([comment]);
    expect(db.read((sql) => sql.all("PRAGMA foreign_key_check"))).toEqual([]);
    db.close();
    expect(() => open(old)).toThrow();
    db = open(personalExperienceSchema);
    expect(
      db.read((sql) =>
        sql.get<{ version: number; min_reader_version: number }>(
          "SELECT version, min_reader_version FROM schema_versions WHERE module = ?",
          personalExperienceSchema.name,
        ),
      ),
    ).toEqual({ version: 4, min_reader_version: 3 });
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("comment and resolution audit failures roll back every row atomically", async () => {
  const root = mkdtempSync(join(tmpdir(), "experience-rollback-"));
  const db = openDaemonDatabase({
    path: join(root, "db.sqlite"),
    modules: [personalExperienceSchema],
    logger: pino({ level: "silent" }),
  });
  const owner = {
    ownerId: "alice",
    scopes: ["experience:read", "experience:write", "experience:review"],
  };
  try {
    const service = new PersonalExperienceService(db, { mode: "live" });
    const card = service.createCard(owner, {
      conversationId: "chat",
      title: "Plan",
      kind: "live",
      values: {},
    });
    const review = await service.createReview(owner, {
      title: "Review",
      cardIds: [card.id],
      expiresAt: Date.now() + 60000,
    });
    const input = {
      reviewId: review.id,
      sectionId: review.sections[0].id,
      clientSubmitId: "one",
      body: "note",
    };
    db.write((sql) =>
      sql.exec(
        "CREATE TRIGGER fail_audit BEFORE INSERT ON experience_comment_events BEGIN SELECT RAISE(ABORT, 'audit failed'); END",
      ),
    );
    expect(() => service.ownerComment(owner, input)).toThrow(/audit failed/);
    expect(service.getReview(owner, review.id).comments).toEqual([]);
    db.write((sql) => sql.exec("DROP TRIGGER fail_audit"));
    const comment = service.ownerComment(owner, input);
    db.write((sql) =>
      sql.exec(
        "CREATE TRIGGER fail_audit BEFORE INSERT ON experience_comment_events BEGIN SELECT RAISE(ABORT, 'audit failed'); END",
      ),
    );
    expect(() =>
      service.resolveComment(owner, {
        reviewId: review.id,
        commentId: comment.id,
        expectedRevision: 1,
        status: "resolved",
      }),
    ).toThrow(/audit failed/);
    expect(service.getReview(owner, review.id).comments[0]).toEqual(comment);
    expect(service.reviewEvents(owner, review.id)).toHaveLength(1);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
