import { describe, expect, it, vi } from "vitest";
import type { QueueWriter, QueuedComposerMessage } from "@/composer/actions";
import { sendQueuedComposerMessageNow } from "@/composer/queued-message-actions";
import {
  MigrationLedger,
  hostIdentityKey,
  isExcludedFromLocalDispatch,
  sameHostIdentity,
  shouldAutoDrainLocally,
  stableQueuedInputId,
  type QueuedInputHostIdentity,
} from "@/composer/queued-input-ownership";

const hostA: QueuedInputHostIdentity = { serverId: "server-a", connectionGeneration: "gen-1" };
const hostB: QueuedInputHostIdentity = { serverId: "server-b", connectionGeneration: "gen-2" };

function message(id: string): QueuedComposerMessage {
  return { id, text: id, attachments: [] };
}

function createQueue(messages: QueuedComposerMessage[]): QueueWriter & {
  state: Map<string, QueuedComposerMessage[]>;
} {
  return {
    state: new Map([["agent", messages]]),
    read(agentId) {
      return this.state.get(agentId) ?? [];
    },
    write(update) {
      this.state = update(this.state);
    },
  };
}

describe("queued input ownership model", () => {
  it("reuses the original local message id as the stable daemon input id", () => {
    expect(stableQueuedInputId("msg_123")).toBe("msg_123");
  });

  it("treats daemon-owned items as excluded from local dispatch and local items as not", () => {
    expect(
      isExcludedFromLocalDispatch({
        kind: "daemon",
        inputId: "input",
        revision: 1,
        status: "queued",
        host: hostA,
      }),
    ).toBe(true);
    expect(isExcludedFromLocalDispatch({ kind: "local" })).toBe(false);
  });

  it("compares host identities so a stale response cannot move another host queue", () => {
    expect(sameHostIdentity(hostA, hostA)).toBe(true);
    expect(sameHostIdentity(hostA, hostB)).toBe(false);
    expect(hostIdentityKey(hostA)).toBe("server-a:gen-1");
  });

  it("disables local auto-drain once the host owns daemon queued input", () => {
    expect(
      shouldAutoDrainLocally({
        supportsDaemonQueuedInput: true,
        hasQueuedMessage: true,
        headIsEditing: false,
      }),
    ).toBe(false);
    // Unsupported host keeps the existing local semantics.
    expect(
      shouldAutoDrainLocally({
        supportsDaemonQueuedInput: false,
        hasQueuedMessage: true,
        headIsEditing: false,
      }),
    ).toBe(true);
    expect(
      shouldAutoDrainLocally({
        supportsDaemonQueuedInput: false,
        hasQueuedMessage: false,
        headIsEditing: false,
      }),
    ).toBe(false);
    expect(
      shouldAutoDrainLocally({
        supportsDaemonQueuedInput: false,
        hasQueuedMessage: true,
        headIsEditing: true,
      }),
    ).toBe(false);
  });
});

describe("migration ledger", () => {
  it("records a migration intent once and reconciles by the same input id", () => {
    const ledger = new MigrationLedger();
    const first = ledger.recordIntent({
      localMessageId: "msg_1",
      inputId: "msg_1",
      host: hostA,
      revision: 1,
    });
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.intent.state).toBe("intended");
      expect(first.intent.writtenAt).toBeGreaterThan(0);
    }
    // Identical intent is a no-op, never a fresh-id retry.
    expect(
      ledger.recordIntent({ localMessageId: "msg_1", inputId: "msg_1", host: hostA, revision: 1 }),
    ).toEqual({ ok: false, reason: "duplicate" });
    expect(ledger.reconcile("msg_1")).toMatchObject({ inputId: "msg_1", state: "intended" });
    // A lost response resolves by the same id; an unknown id yields nothing.
    expect(ledger.reconcile("msg_missing")).toBeNull();
  });

  it("rejects a conflicting host for the same input id (stale async fence)", () => {
    const ledger = new MigrationLedger();
    expect(
      ledger.recordIntent({ localMessageId: "msg_1", inputId: "msg_1", host: hostA, revision: 1 }),
    ).toEqual(expect.objectContaining({ ok: true }));
    expect(
      ledger.recordIntent({ localMessageId: "msg_1", inputId: "msg_1", host: hostB, revision: 1 }),
    ).toEqual({ ok: false, reason: "host-conflict" });
  });

  it("marks accepted only for the frozen host, never a different host", () => {
    const ledger = new MigrationLedger();
    ledger.recordIntent({ localMessageId: "msg_1", inputId: "msg_1", host: hostA, revision: 1 });
    // A stale acceptance from another host must not move hostA's record.
    ledger.markAccepted("msg_1", hostB);
    expect(ledger.reconcile("msg_1")).toMatchObject({ state: "intended" });
    ledger.markAccepted("msg_1", hostA);
    expect(ledger.reconcile("msg_1")).toMatchObject({ state: "accepted" });
  });

  it("bounds the ledger by count and TTL and tears down a single host", () => {
    let now = 1000;
    const ledger = new MigrationLedger({ now: () => now, maxEntries: 2, ttlMs: 100 });
    ledger.recordIntent({ localMessageId: "a", inputId: "a", host: hostA, revision: 1 });
    ledger.recordIntent({ localMessageId: "b", inputId: "b", host: hostA, revision: 1 });
    ledger.recordIntent({ localMessageId: "c", inputId: "c", host: hostB, revision: 1 });
    // maxEntries prunes oldest on insert.
    expect(ledger.size()).toBe(2);
    expect(ledger.reconcile("a")).toBeNull();
    // TTL prune removes expired records.
    now = 2000;
    ledger.prune();
    expect(ledger.size()).toBe(0);
    // Teardown drops only the target host's records.
    ledger.recordIntent({ localMessageId: "x", inputId: "x", host: hostA, revision: 1 });
    ledger.recordIntent({ localMessageId: "y", inputId: "y", host: hostB, revision: 1 });
    expect(ledger.teardown(hostA)).toBe(1);
    expect(ledger.reconcile("x")).toBeNull();
    expect(ledger.reconcile("y")).not.toBeNull();
  });
});

describe("sendQueuedComposerMessageNow ownership seam", () => {
  it("never removes, reinserts, or resends a daemon-owned item", async () => {
    const queue = createQueue([message("first"), message("owned"), message("third")]);
    const submitMessage = vi.fn().mockResolvedValue(undefined);

    const result = await sendQueuedComposerMessageNow({
      agentId: "agent",
      messageId: "owned",
      queue,
      submitMessage,
      isExcludedFromLocalDispatch: (item) => item.id === "owned",
    });

    expect(result).toEqual({ status: "daemon-owned" });
    expect(submitMessage).not.toHaveBeenCalled();
    expect(queue.state.get("agent")?.map((item) => item.id)).toEqual(["first", "owned", "third"]);
  });

  it("reuses the original queued message id when steering a local item", async () => {
    const queue = createQueue([message("first"), message("stable"), message("third")]);
    const submitMessage = vi.fn().mockResolvedValue(undefined);

    await sendQueuedComposerMessageNow({
      agentId: "agent",
      messageId: "stable",
      queue,
      submitMessage,
    });

    expect(submitMessage).toHaveBeenCalledWith(
      expect.objectContaining({ text: "stable", messageId: "stable" }),
    );
    expect(queue.state.get("agent")?.map((item) => item.id)).toEqual(["first", "third"]);
  });

  it("still restores a failed local steer at its original position", async () => {
    const queue = createQueue([message("first"), message("second"), message("third")]);
    const result = await sendQueuedComposerMessageNow({
      agentId: "agent",
      messageId: "second",
      queue,
      submitMessage: vi.fn().mockRejectedValue(new Error("offline")),
    });
    expect(result).toEqual({ status: "failed", errorMessage: "offline" });
    expect(queue.state.get("agent")?.map((item) => item.id)).toEqual(["first", "second", "third"]);
  });
});
