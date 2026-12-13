import { expect, test } from "vitest";
import { CardDraftStore, type LocalStorage } from "./drafts";
import { createOfflineDemoApi } from "./demo";
import { avatarAppearance } from "./avatars";
import { staticHtmlDocument } from "./html-safety.web";

function memoryStorage(): LocalStorage {
  const values = new Map<string, string>();
  return {
    getItem: async (key) => values.get(key) ?? null,
    setItem: async (key, value) => {
      values.set(key, value);
    },
    removeItem: async (key) => {
      values.delete(key);
    },
  };
}
test("offline demo survives recreation and cannot acquire a live transport or external review", async () => {
  const storage = memoryStorage();
  const demo = await createOfflineDemoApi(storage);
  expect(demo.info()).toMatchObject({ mode: "demo", canSend: false });
  const card = (await demo.listCards("demo-main"))[0];
  const input = {
    cardId: card.id,
    expectedRevision: card.revision,
    clientSubmitId: "offline-one",
    values: { activity: "Read" },
  };
  const receipt = await demo.submitCard(input);
  const reopened = await createOfflineDemoApi(storage);
  expect(await reopened.submitCard(input)).toEqual(receipt);
  await expect(reopened.send("send externally")).rejects.toThrow(/DEMO_READ_ONLY/);
  await expect(
    reopened.createReview({ title: "Leak", cardIds: [card.id], expiresAt: Date.now() + 1000 }),
  ).rejects.toThrow(/DEMO_READ_ONLY/);
  await expect(reopened.submitCard({ ...input, values: { activity: "Walk" } })).rejects.toThrow(
    /IDEMPOTENCY_CONFLICT/,
  );
});
test("durable retries replay the exact pending payload and client id even after a lost response", async () => {
  const storage = memoryStorage();
  const demo = await createOfflineDemoApi(storage);
  const card = (await demo.listCards("demo-main"))[0];
  const store = new CardDraftStore(storage, "test");
  await store.setValues(card, { activity: "Read" });
  const lost = {
    ...demo,
    submitCard: async (input: Parameters<typeof demo.submitCard>[0]) => {
      await demo.submitCard(input);
      throw Error("Lost response");
    },
  };
  await expect(store.submit(card, lost)).rejects.toThrow(/Lost response/);
  const reopened = new CardDraftStore(storage, "test");
  expect((await reopened.load(card)).pending?.values).toEqual({ activity: "Read" });
  await expect(reopened.setValues(card, { activity: "Walk" })).rejects.toThrow(
    /PENDING_SUBMISSION/,
  );
  expect((await reopened.submit(card, demo)).delivery).toBe("local_only");
});
test("failed persistence prevents API invocation and stale editable drafts reset for new card versions", async () => {
  const storage = memoryStorage();
  const demo = await createOfflineDemoApi(storage);
  const card = (await demo.listCards("demo-main"))[0];
  const store = new CardDraftStore(storage, "test");
  await store.setValues(card, { activity: "Read" });
  expect((await store.load({ ...card, revision: 2, values: { activity: "Walk" } })).values).toEqual(
    { activity: "Walk" },
  );
  let calls = 0;
  const broken = new CardDraftStore(
    {
      ...storage,
      setItem: async () => {
        throw Error("disk full");
      },
    },
    "test",
  );
  await expect(
    broken.submit(card, {
      ...demo,
      submitCard: async (input) => {
        calls++;
        return demo.submitCard(input);
      },
    }),
  ).rejects.toThrow(/disk full/);
  expect(calls).toBe(0);
});
test("avatar pack and size tier survive theme switches, state is explicit", () => {
  const light = avatarAppearance({
    pack: "orbit",
    tier: "compact",
    state: "needs_you",
    theme: "light",
  });
  const dark = avatarAppearance({
    pack: "orbit",
    tier: "compact",
    state: "needs_you",
    theme: "dark",
  });
  expect(light.pack).toBe(dark.pack);
  expect(light.size).toBe(dark.size);
  expect(light.stateColor).toBe(dark.stateColor);
  expect(
    avatarAppearance({ pack: "monogram", tier: "large", state: "offline", theme: "light" }).size,
  ).toBe(88);
});
test("HTML preview strips scripts, URLs, forms, nested frames and handlers without granting a bridge", () => {
  const html = staticHtmlDocument(
    '<h2 onclick="alert(1)">Safe</h2><script>window.top.fetch("evil")</script><img src="https://evil"><iframe srcdoc="bad"></iframe><form><input></form><a href="javascript:alert(1)">bad</a><div style="background:url(evil)">Text</div>',
  );
  expect(html).toContain("Safe");
  expect(html).toContain("Text");
  expect(html).toContain("default-src");
  expect(html).not.toMatch(/onclick|script>|https:|iframe|form>|javascript|url\(/);
});
