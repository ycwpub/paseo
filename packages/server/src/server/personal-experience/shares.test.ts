import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { expect, test } from "vitest";
import { openDaemonDatabase } from "../database/index.js";
import { personalExperienceSchema } from "./schema.js";
import { AssistantShareService, createAssistantShareHandler } from "./shares.js";
import { assistantShareUrl, createAssistantSharePageHandler } from "./share-page.js";
import { renderAssistantShareSvg } from "./share-image.js";

function sourceOf(
  replies: { id: string; role: "user" | "assistant"; text: string; protected: boolean }[],
) {
  return {
    ownerId: "alice",
    conversationId: "private-id",
    version: "v1",
    trusted: true,
    protected: false,
    title: "Chat",
    replies,
  };
}

test("real SQLite shares omit protected data/IDs, revoke on changed sources, and persist expiry/revocation", async () => {
  const root = mkdtempSync(join(tmpdir(), "assistant-shares-"));
  const open = () =>
    openDaemonDatabase({
      path: join(root, "db.sqlite"),
      modules: [personalExperienceSchema],
      logger: pino({ level: "silent" }),
    });
  let db = open();
  let now = 1000;
  const owner = { ownerId: "alice", scopes: ["experience:share"] };
  let source = sourceOf([
    { id: "one", role: "assistant" as const, text: "visible", protected: false },
    { id: "secret", role: "assistant" as const, text: "DO NOT SHARE", protected: true },
  ]);
  const ports = { source: () => source };
  try {
    let service = new AssistantShareService(db, ports, { now: () => now });
    const input = {
      conversationId: "private-id",
      expectedSourceVersion: "v1",
      expiresAt: 2000,
      kind: "conversation" as const,
    };
    const share = await service.create(owner, input);
    const replyShare = await service.create(owner, { ...input, kind: "reply", replyId: "one" });
    expect(service.read(replyShare.token).replies.map((reply) => reply.text)).toEqual(["visible"]);
    expect(service.read(replyShare.token).title).toBe("Assistant reply");
    await expect(
      service.create(owner, { ...input, expectedSourceVersion: "stale" }),
    ).rejects.toThrow(/SOURCE_CHANGED/);
    const view = service.read(share.token);
    expect(view.replies.map((reply) => reply.text)).toEqual(["visible"]);
    expect(JSON.stringify(view)).not.toMatch(/private-id|DO NOT SHARE|secret|alice|v1/);
    expect(view.replies[0].id).not.toBe("one");
    await expect(service.create({ ...owner, ownerId: "bob" }, input)).rejects.toThrow(/NOT_FOUND/);
    await expect(
      service.create(owner, { ...input, kind: "reply", replyId: "secret" }),
    ).rejects.toThrow(/PROTECTED/);
    const response = await createAssistantShareHandler(service, { origin: "https://share.test" })(
      new Request("https://share.test/persona-shares/view", {
        headers: { authorization: `Bearer ${share.token}` },
      }),
    );
    expect(response?.status).toBe(200);
    expect(await response?.text()).not.toContain("DO NOT SHARE");
    db.close();
    db = open();
    service = new AssistantShareService(db, ports, { now: () => now });
    expect(service.read(share.token)).toEqual(view);
    source = {
      ...source,
      replies: source.replies.map((reply) => ({ ...reply, text: "changed without version" })),
    };
    expect(() => service.read(share.token)).toThrow(/SOURCE_CHANGED/);
    const fresh = await service.create(owner, input);
    source = { ...source, trusted: false };
    expect(() => service.read(fresh.token)).toThrow(/UNTRUSTED_SOURCE/);
    source = { ...source, trusted: true };
    service.revoke(owner, fresh.id);
    expect(() => service.read(fresh.token)).toThrow(/REVOKED/);
    const expiry = await service.create(owner, input);
    now = 2000;
    expect(() => service.read(expiry.token)).toThrow(/EXPIRED/);
    await expect(service.create(owner, input)).rejects.toThrow(/INVALID_EXPIRY/);
    now = 1000;
    source = { ...source, protected: true };
    await expect(service.create(owner, input)).rejects.toThrow(/PROTECTED/);
    expect(() => service.revoke({ ...owner, ownerId: "bob" }, share.id)).toThrow(/NOT_FOUND/);
    await expect(service.create({ ...owner, scopes: [] }, input)).rejects.toThrow(/FORBIDDEN/);
    expect(() => service.read("invalid")).toThrow(/UNAUTHORIZED/);
    const failed = new AssistantShareService(
      db,
      {
        source: () => {
          throw new Error("database unavailable");
        },
      },
      { now: () => now },
    );
    expect(() => failed.read(replyShare.token)).toThrow(/UNTRUSTED_SOURCE/);
    const before = db.read((sql) =>
      sql.get<{ count: number }>("SELECT COUNT(*) AS count FROM experience_shares"),
    )!.count;
    await expect(
      new AssistantShareService(db, { source: () => undefined }, { now: () => now }).create(
        owner,
        input,
      ),
    ).rejects.toThrow(/NOT_FOUND/);
    expect(
      db.read((sql) =>
        sql.get<{ count: number }>("SELECT COUNT(*) AS count FROM experience_shares"),
      )!.count,
    ).toBe(before);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("public share page, password unlock, image export and immutable snapshot fail closed", async () => {
  const root = mkdtempSync(join(tmpdir(), "assistant-share-page-"));
  let now = 1000;
  const owner = { ownerId: "alice", scopes: ["experience:share"] };
  const source = sourceOf([
    { id: "one", role: "user" as const, text: "Please review", protected: false },
    {
      id: "two",
      role: "assistant" as const,
      text: "<img src=x onerror=alert(1)> Done",
      protected: false,
    },
    { id: "secret", role: "assistant" as const, text: "internal", protected: true },
  ]);
  const db = openDaemonDatabase({
    path: join(root, "db.sqlite"),
    modules: [personalExperienceSchema],
    logger: pino({ level: "silent" }),
  });
  try {
    const service = new AssistantShareService(db, { source: () => source }, { now: () => now });
    const share = await service.create(owner, {
      conversationId: "private-id",
      expectedSourceVersion: "v1",
      kind: "conversation",
      expiresAt: 2000,
      password: "share-password",
    });
    // Bearer JSON read cannot bypass the page password.
    expect(() => service.read(share.token)).toThrow(/PASSWORD_REQUIRED/);
    const url = assistantShareUrl("https://share.test", share.token);
    expect(url).toBe("https://share.test/persona-shares#token=" + share.token);

    const handler = createAssistantSharePageHandler(service, { origin: "https://share.test" });
    const page = await handler(new Request("https://share.test/persona-shares"));
    expect(page?.status).toBe(200);
    expect(page?.headers.get("content-type")).toContain("text/html");
    const html = await page!.text();
    expect(html).toContain("Open snapshot");

    const wrong = await handler(
      new Request("https://share.test/persona-shares/unlock", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://share.test" },
        body: JSON.stringify({ token: share.token, password: "wrong" }),
      }),
    );
    expect(wrong?.status).toBe(401);

    const unlock = await handler(
      new Request("https://share.test/persona-shares/unlock", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://share.test" },
        body: JSON.stringify({ token: share.token, password: "share-password" }),
      }),
    );
    expect(unlock?.status).toBe(200);
    const session = ((await unlock!.json()) as { token: string }).token;

    const snapshot = await handler(
      new Request("https://share.test/persona-shares/snapshot", {
        headers: { authorization: `Bearer ${session}` },
      }),
    );
    expect(snapshot?.status).toBe(200);
    const view = (await snapshot!.json()) as {
      title: string;
      replies: { role: string; text: string }[];
    };
    expect(view.title).toBe("Chat");
    expect(view.replies.map((reply) => reply.text)).toEqual([
      "Please review",
      "<img src=x onerror=alert(1)> Done",
    ]);
    expect(JSON.stringify(view)).not.toContain("internal");

    const image = await handler(
      new Request("https://share.test/persona-shares/image", {
        headers: { authorization: `Bearer ${session}` },
      }),
    );
    expect(image?.status).toBe(200);
    expect(image?.headers.get("content-type")).toContain("image/svg+xml");
    const svg = await image!.text();
    expect(svg).toContain("<svg");
    expect(svg).toContain("Please review");
    expect(svg).not.toContain("<img"); // raw reply HTML is escaped, never an element
    expect(svg).not.toContain("internal");
    expect(renderAssistantShareSvg(view as never)).toContain("Immutable share snapshot");

    // Immutability: a changed authoritative source without a version bump fails closed.
    const changed = new AssistantShareService(
      db,
      {
        source: () => ({
          ...source,
          replies: [{ id: "one", role: "user" as const, text: "edited", protected: false }],
        }),
      },
      { now: () => now },
    );
    expect(() => changed.readSession(session)).toThrow(/SOURCE_CHANGED/);

    // Revocation and expiry stop the unlocked session too.
    service.revoke(owner, share.id);
    expect(() => service.readSession(session)).toThrow(/REVOKED/);
    const expiry = await service.create(owner, {
      conversationId: "private-id",
      expectedSourceVersion: "v1",
      kind: "conversation",
      expiresAt: 1500,
    });
    now = 1500;
    expect(() => service.read(expiry.token)).toThrow(/EXPIRED/);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
