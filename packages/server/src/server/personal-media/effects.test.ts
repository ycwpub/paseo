import { afterEach, beforeEach, expect, test } from "vitest";
import { fixture } from "./test-fixture.js";
import { effect, reconcileEffect } from "./effects.js";

let f: Awaited<ReturnType<typeof fixture>>;
beforeEach(async () => {
  f = await fixture();
});
afterEach(async () => {
  await f.close();
});

test("uncertain effects retain known provider receipts and reconcile without repeating the side effect", async () => {
  let invoked = 0;
  await expect(
    effect(
      f.store,
      "owner",
      "review.voice",
      "voice",
      {},
      async () => {
        invoked++;
        return { receiptId: "known" };
      },
      () => {
        if (invoked) throw new Error("deleted during send");
      },
    ),
  ).rejects.toThrow();
  const row = f.db.read((sql) =>
    sql.get<{ payload: string }>("SELECT payload FROM personal_media_receipts WHERE key='voice'"),
  );
  expect(JSON.parse(row!.payload)).toMatchObject({
    status: "unknown",
    result: { receiptId: "known" },
  });
  const health = await reconcileEffect(
    f.store,
    { ownerId: "owner", kind: "review.voice", key: "voice" },
    {
      probe: async (i) => {
        expect(i.result).toEqual({ receiptId: "known" });
        return { status: "done", result: { receiptId: "known" } };
      },
    },
  );
  expect(health.status).toBe("done");
  expect(
    await effect(f.store, "owner", "review.voice", "voice", {}, async () => {
      invoked++;
      return { receiptId: "duplicate" };
    }),
  ).toEqual({ receiptId: "known" });
  expect(invoked).toBe(1);
});

test("claim reconciliation fails closed on an unresolved probe and never accepts a client receipt", async () => {
  f.db.write((sql) =>
    sql.run(
      "INSERT INTO personal_media_receipts VALUES(?,?,?,?,?)",
      "owner",
      "review.action",
      "claim",
      "request",
      JSON.stringify({ status: "claiming" }),
    ),
  );
  expect(
    (
      await reconcileEffect(
        f.store,
        { ownerId: "owner", kind: "review.action", key: "claim" },
        { probe: async () => ({ status: "unknown" }) },
      )
    ).status,
  ).toBe("unknown");
  await expect(
    effect(f.store, "owner", "review.action", "claim", {}, async () => ({
      receiptId: "no",
    })),
  ).rejects.toThrow();
  await expect(
    reconcileEffect(
      f.store,
      { ownerId: "stranger", kind: "review.action", key: "claim" },
      {
        probe: async () => ({
          status: "done",
          result: { receiptId: "invented" },
        }),
      },
    ),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
});
