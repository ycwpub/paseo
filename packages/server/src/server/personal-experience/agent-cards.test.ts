import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { expect, test } from "vitest";
import { openDaemonDatabase } from "../database/index.js";
import { personalExperienceSchema } from "./schema.js";
import { PersonalExperienceService } from "./service.js";

test("agent-output cards upsert idempotently by cardKey and submit continuous values", () => {
  const root = mkdtempSync(join(tmpdir(), "agent-cards-"));
  const db = openDaemonDatabase({
    path: join(root, "db.sqlite"),
    modules: [personalExperienceSchema],
    logger: pino({ level: "silent" }),
  });
  const writer = {
    ownerId: "owner",
    scopes: ["experience:read", "experience:write", "experience:review"],
  };
  try {
    const service = new PersonalExperienceService(db, { mode: "live" });
    const spec = {
      conversationId: "agent-chat",
      cardKey: "plan-decision",
      title: "Plan",
      kind: "form" as const,
      fields: [{ id: "answer", label: "Answer", kind: "text" as const, required: true }],
      values: { answer: "draft" },
    };
    const first = service.putCard(writer, spec);
    const second = service.putCard(writer, { ...spec, values: { answer: "ready" } });
    expect(second.id).toBe(first.id);
    expect(second.revision).toBe(first.revision + 1);
    expect(service.listCards(writer, "agent-chat")).toHaveLength(1);

    const htmlCard = service.putCard(writer, {
      conversationId: "agent-chat",
      cardKey: "html-preview",
      title: "Preview",
      kind: "html",
      htmlTier: "static",
      html: "<h2>Result</h2>",
      values: {},
    });
    expect(htmlCard.kind).toBe("html");
    expect(service.listCards(writer, "agent-chat")).toHaveLength(2);

    const receipt = service.submitAgentValues(writer, {
      conversationId: "agent-chat",
      cardKey: "plan-decision",
      clientSubmitId: "continuous-1",
      values: { answer: "ready" },
    });
    expect(receipt.delivery).toBe("local_only");
    expect(receipt.values.answer).toBe("ready");
    const card = service.listCards(writer, "agent-chat").find((value) => value.id === first.id)!;
    expect(card.submission?.clientSubmitId).toBe("continuous-1");
    // Continuous submissions use fresh client IDs; each receipt remains durable.
    const next = service.submitAgentValues(writer, {
      conversationId: "agent-chat",
      cardKey: "plan-decision",
      clientSubmitId: "continuous-2",
      values: { answer: "final" },
    });
    expect(next.id).not.toBe(receipt.id);
    expect(service.listSubmissions(writer, first.id).map((value) => value.clientSubmitId)).toEqual([
      "continuous-1",
      "continuous-2",
    ]);

    expect(() =>
      service.putCard(writer, { ...spec, cardKey: undefined as unknown as string }),
    ).toThrow(/INVALID_CARD_KEY/);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("demo mode cannot create external reviews or invites", async () => {
  const root = mkdtempSync(join(tmpdir(), "agent-demo-"));
  const db = openDaemonDatabase({
    path: join(root, "db.sqlite"),
    modules: [personalExperienceSchema],
    logger: pino({ level: "silent" }),
  });
  const writer = {
    ownerId: "owner",
    scopes: ["experience:read", "experience:write", "experience:review"],
  };
  try {
    const service = new PersonalExperienceService(db, { mode: "demo" });
    const cards = service.seedDemo(writer);
    await expect(
      service.createReview(writer, {
        title: "external",
        cardIds: [cards[0].id],
        expiresAt: Date.now() + 86400000,
      }),
    ).rejects.toThrow(/DEMO_READ_ONLY/);
    await expect(
      service.createInvite(writer, {
        reviewId: "missing",
        label: "Reviewer",
        permission: "read",
        expiresAt: Date.now() + 86400000,
      }),
    ).rejects.toThrow(/DEMO_READ_ONLY/);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
