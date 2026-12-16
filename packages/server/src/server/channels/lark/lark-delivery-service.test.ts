import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LarkDeliveryService } from "./lark-delivery-service.js";
import type { LarkDeliveryTarget, LarkMessagePayload } from "./lark-transport-types.js";

const directories: string[] = [];
afterEach(() =>
  directories.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })),
);
function storePath() {
  const dir = mkdtempSync(path.join(tmpdir(), "lark-delivery-"));
  directories.push(dir);
  return path.join(dir, "receipts.json");
}
const target: LarkDeliveryTarget = {
  botId: "bot-a",
  appId: "app-a",
  chatId: "chat-a",
  deliveryId: "turn-a",
};
const payload: LarkMessagePayload = {
  msgType: "text",
  content: JSON.stringify({ text: "private" }),
};

describe("Lark durable delivery", () => {
  it("commits card intent before memory and cleans atomic temporary files on real rename failure", async () => {
    const file = storePath();
    const service = await LarkDeliveryService.open({ filePath: file });
    mkdirSync(file);
    const create = vi.fn(async () => "card");
    await expect(service.prepareCard(target, create)).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
    await expect(service.get(target)).rejects.toThrow();
    expect(readdirSync(path.dirname(file))).toEqual(["receipts.json"]);
    rmSync(file, { recursive: true });
    await expect(service.prepareCard(target, create)).rejects.toThrow();
    const recovered = await LarkDeliveryService.open({ filePath: file });
    await expect(recovered.prepareCard(target, create)).resolves.toBe("card");
    const receipt = await recovered.get(target);
    expect(await (await LarkDeliveryService.open({ filePath: file })).get(target)).toEqual(receipt);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
  });

  it("never exposes an uncommitted card result or recreates its unknown operation after recovery", async () => {
    const file = storePath();
    const service = await LarkDeliveryService.open({ filePath: file });
    let durable!: string;
    const create = vi.fn(async () => {
      durable = readFileSync(file, "utf8");
      rmSync(file);
      mkdirSync(file);
      return "remote-card";
    });
    await expect(service.prepareCard(target, create)).rejects.toThrow();
    await expect(service.get(target)).rejects.toThrow();
    expect(readdirSync(path.dirname(file))).toEqual(["receipts.json"]);
    rmSync(file, { recursive: true });
    writeFileSync(file, durable, { mode: 0o600 });
    await expect(service.prepareCard(target, create)).rejects.toThrow();
    const recovered = await LarkDeliveryService.open({ filePath: file });
    expect((await recovered.get(target))?.cardId).toBeUndefined();
    expect((await recovered.get(target))?.uuid).toBe(JSON.parse(durable).receipts[0].uuid);
    await expect(recovered.prepareCard(target, create)).rejects.toThrow("unknown");
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("single-flights card preparation and persists a definite null capability with the fixed UUID", async () => {
    const file = storePath();
    const service = await LarkDeliveryService.open({ filePath: file });
    let release!: (id: string | null) => void;
    const create = vi.fn(() => new Promise<string | null>((resolve) => (release = resolve)));
    const first = service.prepareCard(target, create);
    const second = service.prepareCard(target, create);
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const uuid = (await service.get(target))!.uuid;
    release(null);
    expect(await Promise.all([first, second])).toEqual([null, null]);
    const restarted = await LarkDeliveryService.open({ filePath: file });
    expect(await restarted.prepareCard(target, create)).toBeNull();
    const receipt = await restarted.send(target, payload, async (id) => {
      expect(id).toBe(uuid);
      return { messageId: "fallback", threadId: null };
    });
    expect(receipt.cardId).toBeNull();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("records a late definite card only on the original cancelled operation and preserves source recall", async () => {
    const file = storePath();
    const service = await LarkDeliveryService.open({ filePath: file });
    const source = { ...target, sourceMessageId: "source" };
    const controller = new AbortController();
    let release!: (id: string) => void;
    const create = vi.fn(() => new Promise<string>((resolve) => (release = resolve)));
    const task = service.prepareCard(source, create, controller.signal);
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const uuid = (await service.get(source))!.uuid;
    controller.abort(new Error("cancel"));
    await expect(task).rejects.toThrow("cancel");
    await expect(service.prepareCard(source, create)).rejects.toThrow("unknown");
    await service.recallSource("bot-a", { appId: "app-a", chatId: "chat-a", messageId: "source" });
    release("late-card");
    await vi.waitFor(async () => expect((await service.get(source))?.cardId).toBe("late-card"));
    expect(await (await LarkDeliveryService.open({ filePath: file })).get(source)).toMatchObject({
      uuid,
      cardId: "late-card",
      status: "revoke_requested",
    });
    await expect(service.prepareCard(source, create)).rejects.toThrow("revoked");
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("does not expose an uncommitted send intent or run the sender on persistence failure", async () => {
    const file = storePath();
    const service = await LarkDeliveryService.open({ filePath: file });
    mkdirSync(file);
    const send = vi.fn(async () => ({ messageId: "om", threadId: null }));
    await expect(service.send(target, payload, send)).rejects.toThrow();
    await expect(service.get(target)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it("does not expose a false sent receipt after remote success but local persistence failure", async () => {
    const file = storePath();
    const service = await LarkDeliveryService.open({ filePath: file });
    await expect(
      service.send(target, payload, async () => {
        rmSync(file);
        mkdirSync(file);
        return { messageId: "om-sent", threadId: null };
      }),
    ).rejects.toThrow();
    await expect(service.get(target)).rejects.toThrow();
  });

  it("bounds an aborted sender and records its late definite receipt under the original uuid", async () => {
    const file = storePath();
    const service = await LarkDeliveryService.open({ filePath: file });
    const controller = new AbortController();
    let resolve!: (value: { messageId: string; threadId: null }) => void;
    const task = service.send(
      target,
      payload,
      () =>
        new Promise((done) => {
          resolve = done;
        }),
      controller.signal,
    );
    const uuid = (await service.get(target))!.uuid;
    controller.abort(new Error("stop"));
    let timer!: ReturnType<typeof setTimeout>;
    const result = await Promise.race([
      task.then(
        () => "resolved",
        () => "aborted",
      ),
      new Promise((done) => {
        timer = setTimeout(() => done("unbounded"), 100);
      }),
    ]).finally(() => clearTimeout(timer));
    resolve({ messageId: "om-late", threadId: null });
    await vi.waitFor(async () => expect((await service.get(target))?.messageId).toBe("om-late"));
    expect(result).toBe("aborted");
    expect(await (await LarkDeliveryService.open({ filePath: file })).get(target)).toMatchObject({
      uuid,
      status: "sent",
      messageId: "om-late",
    });
  });
  it("maps recalled response receipts back to their source after restart and isolates other bot/app/chat owners", async () => {
    const file = storePath();
    const service = await LarkDeliveryService.open({ filePath: file });
    const relay = {
      ...target,
      chatId: "relay",
      sourceChatId: "private",
      sourceMessageId: "source",
    };
    const unrelated = { ...relay, botId: "bot-b", deliveryId: "other" };
    await service.send(relay, payload, async () => ({ messageId: "response", threadId: null }));
    await service.send(unrelated, payload, async () => ({
      messageId: "other-response",
      threadId: null,
    }));
    const restarted = await LarkDeliveryService.open({ filePath: file });
    expect(restarted.isSourceRevoked(relay)).toBe(false);
    await restarted.recallSource("bot-a", {
      appId: "wrong-app",
      chatId: "relay",
      messageId: "response",
    });
    await restarted.recallSource("bot-a", {
      appId: "app-a",
      chatId: "wrong-chat",
      messageId: "response",
    });
    expect(restarted.isSourceRevoked(relay)).toBe(false);
    const recalled = await restarted.recallSource("bot-a", {
      appId: "app-a",
      chatId: "relay",
      messageId: "response",
    });
    expect(recalled).toMatchObject([{ deliveryId: "turn-a", status: "revoked" }]);
    const persisted = await LarkDeliveryService.open({ filePath: file });
    expect(persisted.isSourceRevoked(relay)).toBe(true);
    expect(persisted.isSourceRevoked(unrelated)).toBe(false);
    const send = vi.fn(async () => ({ messageId: "late", threadId: null }));
    await expect(
      persisted.send({ ...relay, deliveryId: "next-chunk" }, payload, send),
    ).rejects.toThrow("revoked");
    expect(send).not.toHaveBeenCalled();
  });
  it("recalls only owned replies in a relay chat using their original source chat", async () => {
    const file = storePath();
    const service = await LarkDeliveryService.open({ filePath: file });
    const relay = {
      ...target,
      chatId: "relay",
      sourceChatId: "private",
      sourceMessageId: "source",
    };
    await service.send(relay, payload, async () => ({ messageId: "owned", threadId: null }));
    const restarted = await LarkDeliveryService.open({ filePath: file });
    expect(
      await restarted.recallSource("bot-a", {
        appId: "app-a",
        chatId: "private",
        messageId: "source",
      }),
    ).toMatchObject([{ chatId: "relay", messageId: "owned", status: "revoke_requested" }]);
    await expect(
      restarted.send({ ...relay, deliveryId: "late" }, payload, async () => ({
        messageId: "late",
        threadId: null,
      })),
    ).rejects.toThrow("revoked");
  });
  it("records a failed send instead of leaving the receipt pending forever", async () => {
    const file = storePath();
    const service = await LarkDeliveryService.open({ filePath: file, now: () => 100 });
    await expect(
      service.send(target, payload, async () => {
        throw new Error("im gateway 500");
      }),
    ).rejects.toThrow("im gateway 500");
    const failed = await service.get(target);
    expect(failed).toMatchObject({ status: "pending", error: "im gateway 500", failedAt: 100 });
    expect(failed?.messageId).toBeNull();
    const retried = await service.send(target, payload, async () => ({
      messageId: "om-retry",
      threadId: null,
    }));
    expect(retried).toMatchObject({ status: "sent", messageId: "om-retry" });
    expect(retried.error).toBeUndefined();
  });

  it("marks a pending receipt left behind by the previous daemon as failed on load", async () => {
    const file = storePath();
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        receipts: [
          {
            ...target,
            uuid: "0f0f0f0f-1111-4222-8333-444444444444",
            digest: "",
            status: "pending",
            messageId: null,
            threadId: null,
            updatedAt: 100,
          },
        ],
        recalledSources: [],
      }),
    );
    const now = 100 + 11 * 60_000;
    const service = await LarkDeliveryService.open({ filePath: file, now: () => now });
    const receipt = await service.get(target);
    expect(receipt).toMatchObject({ status: "pending", failedAt: now });
    expect(receipt?.error).toContain("投递超时未完成");
  });

  it("retains fixed delivery IDs across restart until terminal receipt TTL elapses", async () => {
    const file = storePath();
    let now = 100;
    const options = { filePath: file, now: () => now, retentionMs: 1000, maxEntries: 2 };
    const send = vi.fn(async () => ({ messageId: "om-own", threadId: null }));
    const first = await LarkDeliveryService.open(options);
    const receipt = await first.send(target, payload, send);
    now = 1099;
    const restarted = await LarkDeliveryService.open(options);
    expect(await restarted.send(target, payload, send)).toMatchObject({ uuid: receipt.uuid });
    expect(send).toHaveBeenCalledTimes(1);
    now = 1100;
    expect(await restarted.get(target)).toBeNull();
    expect(JSON.parse(readFileSync(file, "utf8")).receipts).toEqual([]);
    const replacement = await restarted.send(target, payload, send);
    expect(replacement.uuid).not.toBe(receipt.uuid);
  });

  it("migrates legacy timestamps once and does not reset retention on restart", async () => {
    const file = storePath();
    const service = await LarkDeliveryService.open({ filePath: file });
    await service.send(target, payload, async () => ({ messageId: "om-own", threadId: null }));
    const stored = JSON.parse(readFileSync(file, "utf8"));
    delete stored.receipts[0].updatedAt;
    stored.recalledSources = [{ ...target, messageId: "source" }];
    writeFileSync(file, JSON.stringify(stored));
    let now = 100;
    const options = { filePath: file, now: () => now, retentionMs: 1000 };
    const migrated = await LarkDeliveryService.open(options);
    expect((await migrated.get(target))?.updatedAt).toBe(100);
    expect(JSON.parse(readFileSync(file, "utf8")).recalledSources[0].updatedAt).toBe(100);
    now = 1100;
    const restarted = await LarkDeliveryService.open(options);
    expect(await restarted.get(target)).toBeNull();
    expect(JSON.parse(readFileSync(file, "utf8")).recalledSources).toEqual([]);
  });

  it("prunes expired recalled sources but preserves tombstones for pending revocations", async () => {
    const file = storePath();
    let now = 100;
    const options = { filePath: file, now: () => now, retentionMs: 1000, maxEntries: 2 };
    const service = await LarkDeliveryService.open(options);
    const sourceTarget = { ...target, sourceMessageId: "source" };
    await expect(
      service.send(sourceTarget, payload, async () => {
        throw new Error("unknown");
      }),
    ).rejects.toThrow("unknown");
    await service.recallSource("bot-a", { appId: "app-a", chatId: "chat-a", messageId: "source" });
    await service.recallSource("bot-a", {
      appId: "app-a",
      chatId: "chat-a",
      messageId: "old-source",
    });
    now = 1100;
    const restarted = await LarkDeliveryService.open(options);
    expect((await restarted.get(sourceTarget))?.status).toBe("revoke_requested");
    const stored = JSON.parse(readFileSync(file, "utf8"));
    expect(stored.recalledSources.map((source: { messageId: string }) => source.messageId)).toEqual(
      ["source"],
    );
    await expect(
      restarted.send(sourceTarget, payload, async () => ({ messageId: "late", threadId: null })),
    ).rejects.toThrow("revoked");
    await restarted.send(
      { ...target, deliveryId: "new", sourceMessageId: "old-source" },
      payload,
      async () => ({ messageId: "new", threadId: null }),
    );
  });

  it("never evicts pending receipts at capacity, and makes room only after terminal TTL", async () => {
    const file = storePath();
    let now = 100;
    const service = await LarkDeliveryService.open({
      filePath: file,
      now: () => now,
      retentionMs: 1000,
      maxEntries: 1,
    });
    let complete!: (result: { messageId: string; threadId: null }) => void;
    const pending = service.send(
      target,
      payload,
      () =>
        new Promise((done) => {
          complete = done;
        }),
    );
    now = 1100;
    const next = { ...target, deliveryId: "next" };
    await expect(
      service.send(next, payload, async () => ({ messageId: "next", threadId: null })),
    ).rejects.toThrow("limit");
    expect((await service.get(target))?.status).toBe("pending");
    complete({ messageId: "om-own", threadId: null });
    await pending;
    now = 2099;
    await expect(
      service.send(next, payload, async () => ({ messageId: "next", threadId: null })),
    ).rejects.toThrow("limit");
    now = 2100;
    await expect(
      service.send(next, payload, async () => ({ messageId: "next", threadId: null })),
    ).resolves.toMatchObject({ messageId: "next" });
  });

  it("persists UUID before send, reuses it after failure/restart, and persists receipt without payload", async () => {
    const file = storePath();
    const uuids: string[] = [];
    const send = vi.fn(async (uuid: string) => {
      uuids.push(uuid);
      expect(readFileSync(file, "utf8")).toContain(uuid);
      if (uuids.length === 1) throw new Error("network");
      return { messageId: "om-own", threadId: "thread" };
    });
    const first = await LarkDeliveryService.open({ filePath: file });
    await expect(first.send(target, payload, send)).rejects.toThrow("network");
    const restarted = await LarkDeliveryService.open({ filePath: file });
    expect(await restarted.send(target, payload, send)).toMatchObject({ messageId: "om-own" });
    expect(await restarted.send(target, payload, send)).toMatchObject({ messageId: "om-own" });
    expect(uuids).toHaveLength(2);
    expect(uuids[0]).toBe(uuids[1]);
    expect(readFileSync(file, "utf8")).not.toContain("private");
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("single-flights duplicates and rejects logical id reuse with changed payload", async () => {
    const service = await LarkDeliveryService.open({ filePath: storePath() });
    const send = vi.fn(async () => ({ messageId: "om-own", threadId: null }));
    await Promise.all([service.send(target, payload, send), service.send(target, payload, send)]);
    expect(send).toHaveBeenCalledTimes(1);
    await expect(service.send(target, { ...payload, content: "changed" }, send)).rejects.toThrow(
      "payload",
    );
  });

  it("persists revoke intent during send, waits for receipt, and deletes only the owning bot's message", async () => {
    const file = storePath();
    const service = await LarkDeliveryService.open({ filePath: file });
    let resolve!: (value: { messageId: string; threadId: null }) => void;
    const sending = service.send(
      target,
      payload,
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const remove = vi.fn(async () => {});
    const revoking = service.revoke(target, remove);
    await vi.waitFor(() => {
      expect(readFileSync(file, "utf8")).toContain("revoke_requested");
      expect(resolve).toBeTypeOf("function");
    });
    expect(remove).not.toHaveBeenCalled();
    resolve({ messageId: "om-own", threadId: null });
    await Promise.all([sending, revoking]);
    expect(remove).toHaveBeenCalledExactlyOnceWith("om-own");
    await service.revoke(target, remove);
    expect(remove).toHaveBeenCalledTimes(1);
    await expect(
      service.send(target, payload, async () => {
        throw new Error("must not send");
      }),
    ).rejects.toThrow("revoked");
    await expect(service.revoke({ ...target, appId: "app-other" }, remove)).rejects.toThrow(
      "owner",
    );
  });

  it("recovers a send with unknown outcome under revoke intent and reuses its UUID before deletion", async () => {
    const file = storePath();
    const service = await LarkDeliveryService.open({ filePath: file });
    let reject!: (error: Error) => void;
    let uuid = "";
    const sending = service.send(target, payload, (id) => {
      uuid = id;
      return new Promise((_done, fail) => {
        reject = fail;
      });
    });
    const remove = vi.fn(async () => {});
    const revoking = service.revoke(target, remove);
    const rejected = Promise.all([
      expect(sending).rejects.toThrow(),
      expect(revoking).rejects.toThrow(),
    ]);
    await vi.waitFor(() => {
      expect(readFileSync(file, "utf8")).toContain("revoke_requested");
      expect(reject).toBeTypeOf("function");
    });
    reject(new Error("unknown send outcome"));
    await rejected;
    const restarted = await LarkDeliveryService.open({ filePath: file });
    await restarted.recoverRevocation(
      target,
      payload,
      async (id) => {
        expect(id).toBe(uuid);
        return { messageId: "om-own", threadId: null };
      },
      remove,
    );
    expect(remove).toHaveBeenCalledExactlyOnceWith("om-own");
  });
});
