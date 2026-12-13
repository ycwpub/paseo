import { afterEach, expect, it } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { generateKeyPairSync, sign } from "node:crypto";
import pino from "pino";
import { openDaemonDatabase } from "../database/index.js";
import { BrowserCompatibilityService, BrowserSchemaModule } from "./browser.js";

const cleanup: Array<() => void> = [];
afterEach(() =>
  cleanup
    .splice(0)
    .toReversed()
    .forEach((close) => close()),
);
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-browser-test-"));
  const db = openDaemonDatabase({
    path: path.join(root, "browser.sqlite"),
    modules: [BrowserSchemaModule],
    logger: pino({ level: "silent" }),
  });
  cleanup.push(() => db.close());
  let now = 1000;
  const service = new BrowserCompatibilityService({
    database: db,
    now: () => now,
  });
  const pair = () => {
    const keys = generateKeyPairSync("ed25519");
    const offer = service.offer("alice", "https://paseo.example", `sha256:${"a".repeat(64)}`);
    const publicKey = keys.publicKey.export({ type: "spki", format: "der" }).toString("base64");
    const token = service.pair({
      offerId: offer.id,
      secret: offer.secret,
      publicKey,
      signature: sign(null, Buffer.from(offer.challenge), keys.privateKey).toString("base64"),
    });
    return { token, offer, keys, publicKey };
  };
  return {
    root,
    db,
    service,
    pair,
    advance: () => {
      now += 300001;
    },
  };
}
it("consumes Ed25519 pairing offers once, expires them, and persists revocation", async () => {
  const { service, pair, advance, db } = await fixture();
  const { token, offer, keys, publicKey } = pair();
  expect(() =>
    service.pair({
      offerId: offer.id,
      secret: offer.secret,
      publicKey,
      signature: sign(null, Buffer.from(offer.challenge), keys.privateKey).toString("base64"),
    }),
  ).toThrow();
  service.grantSite(token, "alice", "https://example.com");
  expect(() => service.grantSite(token, "bob", "https://example.com")).toThrow();
  const expired = service.offer("alice", "https://paseo.example", `sha256:${"a".repeat(64)}`);
  advance();
  expect(() =>
    service.pair({
      offerId: expired.id,
      secret: expired.secret,
      publicKey,
      signature: sign(null, Buffer.from(expired.challenge), keys.privateKey).toString("base64"),
    }),
  ).toThrow(/expired/i);
  service.revoke(token, "alice");
  expect(() => new BrowserCompatibilityService({ database: db }).drafts(token)).toThrow(
    /revoked|denied/i,
  );
});
it("durably captures bounded selections/annotations/screenshots with site gates and dedupe", async () => {
  const { service, pair, db } = await fixture();
  const { token } = pair();
  const draft = {
    id: "draft-1",
    url: "https://example.com/page",
    title: "Page",
    selection: "<not HTML>",
    annotation: "note",
    screenshot: "data:image/png;base64,iVBORw0KGgo=",
    at: 1000,
  };
  expect(() => service.capture(token, draft)).toThrow(/site/i);
  service.grantSite(token, "alice", "https://example.com");
  service.capture(token, draft);
  service.capture(token, draft);
  expect(
    new BrowserCompatibilityService({ database: db, now: () => 1000 }).drafts(token),
  ).toHaveLength(1);
  expect(() => service.capture(token, { ...draft, annotation: "changed" })).toThrow(/identity/i);
  expect(() =>
    service.capture(token, { ...draft, id: "other", url: "file:///etc/passwd" }),
  ).toThrow();
  expect(() =>
    service.capture(token, {
      ...draft,
      id: "other",
      screenshot: "data:image/svg+xml;base64,AAAA",
    }),
  ).toThrow();
  service.revokeSite(token, "alice", "https://example.com");
  expect(() => service.capture(token, { ...draft, id: "other" })).toThrow(/site/i);
});
it("keeps unknown sends durable, never blindly retries, and binds receipts to principal", async () => {
  const { service, pair, db } = await fixture();
  const { token } = pair();
  service.grantSite(token, "alice", "https://example.com");
  service.capture(token, {
    id: "one",
    url: "https://example.com/",
    title: "",
    selection: "text",
    annotation: "",
    at: 1000,
  });
  let calls = 0;
  const input = { id: "send-1", draftIds: ["one"], destination: "session-one" };
  const first = await service.send(token, input, async () => {
    calls++;
    throw new Error("lost reply");
  });
  expect(first.state).toBe("unknown");
  const restarted = new BrowserCompatibilityService({
    database: db,
    now: () => 1000,
  });
  expect(
    (
      await restarted.send(token, input, async () => {
        calls++;
        return null;
      })
    ).state,
  ).toBe("unknown");
  expect(calls).toBe(1);
  restarted.reconcile(token, "alice", input.id, "completed", {
    receipt: "native-1",
  });
  expect(restarted.receipt(token, input.id)?.state).toBe("completed");
});
