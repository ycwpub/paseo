import { mkdtemp, readFile, rm, stat, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { LarkSubstitutePrivateRelayStore } from "./lark-substitute-private-relay-store.js";

const identity = {
  botId: "bot-1",
  botAppId: "cli_test",
  authorizedUserOpenId: "ou_owner",
  peerOpenId: "ou_peer",
  sourceChatId: "oc_private",
  sourceMessageId: "om_source",
};

describe("LarkSubstitutePrivateRelayStore forwarding", () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(path.join(tmpdir(), "lark-relay-store-"));
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  test("persists pending UUID, exact payload and completed message ID across restarts", async () => {
    const store = await LarkSubstitutePrivateRelayStore.open(home);
    const pending = await store.reserveForwarding({
      ...identity,
      modeId: "mode-1",
      relayChatId: "oc_relay",
    });
    await store.saveForwardingPayload(identity, { msgType: "post", content: '{"zh_cn":{}}' });
    const restarted = await LarkSubstitutePrivateRelayStore.open(home);
    expect(restarted.getForwarding(identity)).toMatchObject({
      uuid: pending.uuid,
      payload: { msgType: "post", content: '{"zh_cn":{}}' },
      messageId: null,
      relayChatId: "oc_relay",
    });
    expect(
      await restarted.reserveForwarding({ ...identity, modeId: "mode-1", relayChatId: "oc_other" }),
    ).toMatchObject({ uuid: pending.uuid, relayChatId: "oc_relay" });
    await restarted.completeForwarding(identity, "om_forwarded");
    expect(
      (await LarkSubstitutePrivateRelayStore.open(home)).getForwarding(identity),
    ).toMatchObject({ uuid: pending.uuid, messageId: "om_forwarded" });
    const file = path.join(home, "channels", "lark-substitute-private-relays.json");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(file, "utf8")).forwardings).toHaveLength(1);
  });

  test.each([
    "botId",
    "botAppId",
    "authorizedUserOpenId",
    "peerOpenId",
    "sourceChatId",
    "sourceMessageId",
  ] as const)("isolates forwarding by %s", async (key) => {
    const store = await LarkSubstitutePrivateRelayStore.open(home);
    await store.reserveForwarding({ ...identity, modeId: "mode-1", relayChatId: "oc_relay" });
    expect(store.getForwarding({ ...identity, [key]: "different" })).toBeNull();
  });

  test("loads a version-one store without forwarding metadata", async () => {
    await mkdir(path.join(home, "channels"));
    await writeFile(
      path.join(home, "channels", "lark-substitute-private-relays.json"),
      JSON.stringify({ version: 1, relays: [], processedMessageIds: ["om_legacy"] }),
    );
    const store = await LarkSubstitutePrivateRelayStore.open(home);
    expect(store.hasProcessed("om_legacy")).toBe(true);
    expect(store.getForwarding(identity)).toBeNull();
  });

  test("serializes concurrent reservations to the same stable identity", async () => {
    const store = await LarkSubstitutePrivateRelayStore.open(home);
    const results = await Promise.all(
      Array.from({ length: 3 }, () =>
        store.reserveForwarding({ ...identity, modeId: "mode-1", relayChatId: "oc_relay" }),
      ),
    );
    expect(new Set(results.map((result) => result.uuid)).size).toBe(1);
  });

  test("does not allow a known forwarding result or payload to change under the same UUID", async () => {
    const store = await LarkSubstitutePrivateRelayStore.open(home);
    await store.reserveForwarding({ ...identity, modeId: "mode-1", relayChatId: "oc_relay" });
    await store.saveForwardingPayload(identity, { msgType: "text", content: '{"text":"first"}' });
    await expect(
      store.saveForwardingPayload(identity, { msgType: "text", content: '{"text":"other"}' }),
    ).rejects.toThrow("Cannot change");
    await store.completeForwarding(identity, "om_first");
    await expect(store.completeForwarding(identity, "om_other")).rejects.toThrow("Cannot change");
    expect(store.getForwarding(identity)?.messageId).toBe("om_first");
  });

  test("keeps the first persisted submission time stable across uncertain retries", async () => {
    const store = await LarkSubstitutePrivateRelayStore.open(home);
    await store.reserveForwarding({ ...identity, modeId: "mode-1", relayChatId: "oc_relay" });
    await store.markForwardingSubmitted(identity, 1_000);
    await store.markForwardingSubmitted(identity, 2_000);
    expect(
      (await LarkSubstitutePrivateRelayStore.open(home)).getForwarding(identity),
    ).toMatchObject({ firstSendAttemptAt: 1_000 });
  });

  test("caps fully delivered entries but retains uncertain sends and topics awaiting answer delivery", async () => {
    await mkdir(path.join(home, "channels"));
    const delivered = Array.from({ length: 2_005 }, (_, i) => ({
      ...identity,
      sourceMessageId: `om_${i}`,
      modeId: "mode-1",
      relayChatId: "oc_relay",
      uuid: randomUUID(),
      messageId: `om_forward_${i}`,
      delivered: true,
    }));
    const pending = {
      ...identity,
      sourceMessageId: "om_uncertain",
      modeId: "mode-1",
      relayChatId: "oc_relay",
      uuid: randomUUID(),
      messageId: null,
      firstSendAttemptAt: 1_000,
    };
    const undelivered = {
      ...pending,
      sourceMessageId: "om_answer_failed",
      uuid: randomUUID(),
      messageId: "om_known",
    };
    await writeFile(
      path.join(home, "channels", "lark-substitute-private-relays.json"),
      JSON.stringify({ version: 1, relays: [], forwardings: [...delivered, pending, undelivered] }),
    );
    const store = await LarkSubstitutePrivateRelayStore.open(home);
    await store.reserveForwarding({ ...identity, modeId: "mode-1", relayChatId: "oc_relay" });
    await store.completeForwarding(identity, "om_new");
    await store.markForwardingDelivered(identity);
    const saved = JSON.parse(
      await readFile(path.join(home, "channels", "lark-substitute-private-relays.json"), "utf8"),
    );
    expect(
      saved.forwardings.filter((entry: { delivered: boolean }) => entry.delivered),
    ).toHaveLength(2_000);
    expect(
      store.getForwarding({ ...identity, sourceMessageId: pending.sourceMessageId }),
    ).toMatchObject({ messageId: null, firstSendAttemptAt: 1_000 });
    expect(
      store.getForwarding({ ...identity, sourceMessageId: undelivered.sourceMessageId }),
    ).toMatchObject({ messageId: "om_known", delivered: false });
    expect(store.getForwarding(identity)).toMatchObject({ messageId: "om_new", delivered: true });
  });
});
