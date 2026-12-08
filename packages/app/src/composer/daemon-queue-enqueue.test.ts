import { describe, expect, it, vi } from "vitest";
import type { QueuedInputProjection } from "@getpaseo/protocol/queued-input-messages";
import {
  enqueueComposerInputToDaemon,
  isQueuedMessageDaemonOwned,
  type DaemonEnqueuePort,
} from "@/composer/daemon-queue-enqueue";
import { MigrationLedger, type QueuedInputHostIdentity } from "@/composer/queued-input-ownership";

const hostA: QueuedInputHostIdentity = { serverId: "server-a", connectionGeneration: "gen-1" };
const hostB: QueuedInputHostIdentity = { serverId: "server-b", connectionGeneration: "gen-2" };

const resources = { selectedMcpServerIds: ["mcp"], selectedSkillIds: ["skill"] };

function projection(
  inputId: string,
  revision = 1,
  status = "queued" as const,
): QueuedInputProjection {
  return { inputId, agentId: "agent", revision, status, prompt: "hello", resources };
}

function createClient(overrides: Partial<DaemonEnqueuePort> = {}): DaemonEnqueuePort & {
  enqueue: ReturnType<typeof vi.fn>;
  reconcile: ReturnType<typeof vi.fn>;
} {
  const enqueue = vi.fn();
  const reconcile = vi.fn();
  return {
    enqueue,
    reconcile,
    enqueueQueuedInput: enqueue,
    reconcileQueuedInput: reconcile,
    ...overrides,
  };
}

describe("enqueueComposerInputToDaemon", () => {
  it("records intent before enqueue and marks accepted only after daemon acceptance", async () => {
    const client = createClient();
    const ledger = new MigrationLedger();
    client.enqueue.mockResolvedValue({ record: projection("input-1") });

    const result = await enqueueComposerInputToDaemon({
      client,
      agentId: "agent",
      inputId: "input-1",
      prompt: "hello",
      resources,
      host: hostA,
      ledger,
    });

    // Intent is recorded (before enqueue) and accepted (after enqueue resolved).
    expect(client.enqueue).toHaveBeenCalledWith("agent", {
      inputId: "input-1",
      prompt: "hello",
      resources,
    });
    expect(result).toEqual({ status: "accepted", record: projection("input-1") });
    expect(ledger.reconcile("input-1")).toMatchObject({ state: "accepted" });
  });

  it("reconciles by the same id on a lost enqueue reply and marks accepted when the daemon has it", async () => {
    const client = createClient();
    const ledger = new MigrationLedger();
    client.enqueue.mockRejectedValue(new Error("timeout"));
    client.reconcile.mockResolvedValue({ record: projection("input-1") });

    const result = await enqueueComposerInputToDaemon({
      client,
      agentId: "agent",
      inputId: "input-1",
      prompt: "hello",
      resources,
      host: hostA,
      ledger,
    });

    // Same-id reconcile, never a fresh-id retry.
    expect(client.enqueue).toHaveBeenCalledTimes(1);
    expect(client.reconcile).toHaveBeenCalledWith("agent", "input-1");
    expect(result).toEqual({ status: "accepted", record: projection("input-1") });
    expect(ledger.reconcile("input-1")).toMatchObject({ state: "accepted" });
  });

  it("leaves the intent unknown when both enqueue and reconcile are lost", async () => {
    const client = createClient();
    const ledger = new MigrationLedger();
    client.enqueue.mockRejectedValue(new Error("timeout"));
    client.reconcile.mockRejectedValue(new Error("offline"));

    const result = await enqueueComposerInputToDaemon({
      client,
      agentId: "agent",
      inputId: "input-1",
      prompt: "hello",
      resources,
      host: hostA,
      ledger,
    });

    expect(client.enqueue).toHaveBeenCalledTimes(1);
    expect(client.reconcile).toHaveBeenCalledWith("agent", "input-1");
    expect(result).toEqual({ status: "reconciled" });
    expect(ledger.reconcile("input-1")).toMatchObject({ state: "unknown" });
  });

  it("never re-enqueues a duplicate intent (no fresh-id retry)", async () => {
    const client = createClient();
    const ledger = new MigrationLedger();
    ledger.recordIntent({
      localMessageId: "input-1",
      inputId: "input-1",
      host: hostA,
      revision: 1,
    });

    const result = await enqueueComposerInputToDaemon({
      client,
      agentId: "agent",
      inputId: "input-1",
      prompt: "hello",
      resources,
      host: hostA,
      ledger,
    });

    expect(client.enqueue).not.toHaveBeenCalled();
    expect(result).toEqual({ status: "reconciled" });
  });

  it("rejects a conflicting host for the same input id", async () => {
    const client = createClient();
    const ledger = new MigrationLedger();
    ledger.recordIntent({
      localMessageId: "input-1",
      inputId: "input-1",
      host: hostA,
      revision: 1,
    });

    const result = await enqueueComposerInputToDaemon({
      client,
      agentId: "agent",
      inputId: "input-1",
      prompt: "hello",
      resources,
      host: hostB,
      ledger,
    });

    expect(client.enqueue).not.toHaveBeenCalled();
    expect(result).toEqual({ status: "failed", error: "host-conflict" });
  });
});

describe("isQueuedMessageDaemonOwned", () => {
  it("reports daemon-owned only for ids present in the ledger", () => {
    const ledger = new MigrationLedger();
    ledger.recordIntent({ localMessageId: "msg_1", inputId: "msg_1", host: hostA, revision: 1 });
    expect(isQueuedMessageDaemonOwned(ledger, "msg_1")).toBe(true);
    expect(isQueuedMessageDaemonOwned(ledger, "msg_missing")).toBe(false);
  });
});
