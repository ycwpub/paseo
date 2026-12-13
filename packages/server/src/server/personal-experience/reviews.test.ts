import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { expect, test } from "vitest";
import { openDaemonDatabase } from "../database/index.js";
import { personalExperienceSchema } from "./schema.js";
import { PersonalExperienceService } from "./service.js";
import { createReviewHandler } from "./portal.js";

test("public/internal threads, quote anchors, supersession, resolution/history stay durable and private", async () => {
  const root = mkdtempSync(join(tmpdir(), "review-lifecycle-"));
  const open = () =>
    openDaemonDatabase({
      path: join(root, "db.sqlite"),
      modules: [personalExperienceSchema],
      logger: pino({ level: "silent" }),
    });
  let db = open();
  let now = 1000;
  const owner = {
    ownerId: "alice",
    scopes: ["experience:write", "experience:read", "experience:review"],
  };
  let service = new PersonalExperienceService(db, { mode: "live", now: () => now });
  try {
    const card = service.createCard(owner, {
      conversationId: "private-chat",
      kind: "live",
      title: "Plan",
      values: { text: "hello world" },
    });
    const review = await service.createReview(owner, {
      title: "First",
      cardIds: [card.id],
      expiresAt: 5000,
    });
    const sectionId = review.sections[0].id;
    const invite = await service.createInvite(owner, {
      reviewId: review.id,
      label: "Reviewer",
      permission: "comment",
      expiresAt: 4000,
    });
    const session = await service.unlockInvite({ token: invite.token });
    const input = {
      sectionId,
      clientSubmitId: "first",
      body: "Fix world",
      quote: { text: "world", prefix: "hello ", start: 6, end: 11 },
    };
    const comment = service.comment(session.token, input);
    expect(service.comment(session.token, input)).toEqual(comment);
    expect(() =>
      service.comment(session.token, {
        ...input,
        quote: { ...input.quote, start: 0 },
        clientSubmitId: "bad",
      }),
    ).toThrow(/INVALID_ANCHOR/);
    const internal = service.ownerComment(owner, {
      reviewId: review.id,
      sectionId,
      clientSubmitId: "private",
      body: "OWNER SECRET",
      visibility: "internal",
    });
    const internalReply = service.ownerComment(owner, {
      reviewId: review.id,
      sectionId,
      clientSubmitId: "reply",
      body: "SECOND SECRET",
      visibility: "internal",
      parentId: internal.id,
    });
    expect(() =>
      service.comment(session.token, {
        sectionId,
        body: "guess",
        clientSubmitId: "guess",
        parentId: internal.id,
      }),
    ).toThrow(/NOT_FOUND/);
    expect(() =>
      service.ownerComment(owner, {
        reviewId: review.id,
        sectionId,
        clientSubmitId: "leak",
        body: "public child",
        visibility: "public",
        parentId: internal.id,
      }),
    ).toThrow(/INVALID_THREAD/);
    const publicReply = service.comment(session.token, {
      sectionId,
      body: "reply",
      clientSubmitId: "public-reply",
      parentId: comment.id,
    });
    expect(publicReply.parentId).toBe(comment.id);
    const next = await service.createReview(owner, {
      title: "Second",
      cardIds: [card.id],
      expiresAt: 5000,
      supersedesSnapshotId: review.id,
    });
    expect(next.supersedesSnapshotId).toBe(review.id);
    expect(() =>
      service.resolveComment(owner, {
        reviewId: review.id,
        commentId: comment.id,
        expectedRevision: 1,
        status: "resolved",
        resolvedInSnapshotId: "not-owned",
      }),
    ).toThrow(/NOT_FOUND/);
    service.resolveComment(owner, {
      reviewId: review.id,
      commentId: comment.id,
      expectedRevision: 1,
      status: "resolved",
      resolutionNote: "Fixed in next",
      resolvedInSnapshotId: next.id,
    });
    expect(() =>
      service.resolveComment(owner, {
        reviewId: review.id,
        commentId: comment.id,
        expectedRevision: 1,
        status: "open",
      }),
    ).toThrow(/REVISION_CONFLICT/);
    service.resolveComment(owner, {
      reviewId: review.id,
      commentId: internalReply.id,
      expectedRevision: 1,
      status: "resolved",
      resolutionNote: "PRIVATE HISTORY",
      resolvedInSnapshotId: next.id,
    });
    const view = service.readReview(session.token);
    expect(view.comments).toHaveLength(2);
    expect(JSON.stringify(view)).not.toMatch(
      /OWNER SECRET|SECOND SECRET|PRIVATE HISTORY|private-chat|alice/,
    );
    // A private successor is never reachable or identifiable from the old invite.
    expect(view.comments[0].resolvedInSnapshotId).toBeUndefined();
    expect(view.supersedesSnapshotId).toBeUndefined();
    const response = await createReviewHandler(service, { origin: "https://review.test" })(
      new Request("https://review.test/persona-review/snapshot", {
        headers: { authorization: `Bearer ${session.token}` },
      }),
    );
    expect(response?.status).toBe(200);
    expect(await response?.text()).not.toMatch(/SECRET|PRIVATE HISTORY/);
    db.close();
    db = open();
    service = new PersonalExperienceService(db, { mode: "live", now: () => now });
    expect(service.getReview(owner, review.id).comments).toHaveLength(4);
    expect(
      service.reviewEvents(owner, review.id).some((event) => event.refSnapshotId === next.id),
    ).toBe(true);
    expect(
      service.ownerComment(owner, {
        reviewId: review.id,
        sectionId,
        clientSubmitId: "private",
        body: "OWNER SECRET",
        visibility: "internal",
      }),
    ).toEqual(internal);
    expect(() => service.reviewEvents({ ...owner, ownerId: "bob" }, review.id)).toThrow(
      /NOT_FOUND/,
    );
    expect(service.getReview(owner, review.id).sections).toEqual(review.sections);
    now = 5000;
    expect(() => service.readReview(session.token)).toThrow(/EXPIRED/);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
