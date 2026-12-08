import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LarkHumanHandoffService,
  type LarkHandoffSnapshot,
  type LarkHandoffTarget,
} from "./lark-human-handoff-service.js";

const directories: string[] = [];
afterEach(() =>
  directories.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })),
);
function storePath() {
  const dir = mkdtempSync(path.join(tmpdir(), "lark-handoff-"));
  directories.push(dir);
  return path.join(dir, "handoffs.json");
}
const snapshot: LarkHandoffSnapshot = {
  agentId: "agent-a",
  sessionId: "session-a",
  invocationId: "invocation-a",
  turnId: "turn-a",
  source: { botId: "bot-a", appId: "app-a", chatId: "chat-a", messageId: "source-msg" },
  answerText: "frozen conversation snapshot",
};
const oncall: LarkHandoffTarget = { kind: "oncall", url: "https://oncall.example/new" };

describe("Lark human handoff", () => {
  it("records a prepared intent with a private ledger; a native URL is not a creation", () => {
    const file = storePath();
    const service = new LarkHumanHandoffService({ filePath: file });
    const record = service.prepare(snapshot, oncall);
    expect(record).toMatchObject({ status: "prepared", operatorId: null, externalId: null });
    expect(JSON.parse(readFileSync(file, "utf8")).records).toHaveLength(1);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("lists all handoffs as shallow copies without mutating the ledger", () => {
    const file = storePath();
    const service = new LarkHumanHandoffService({ filePath: file });
    const first = service.prepare(snapshot, oncall);
    const second = service.prepare(snapshot, { kind: "group", chatId: "human-chat" });
    const listed = service.list();
    expect(listed).toHaveLength(2);
    expect(listed.map((record) => record.handoffId).sort()).toEqual(
      [first.handoffId, second.handoffId].sort(),
    );
    listed[0]!.handoffId = "tampered";
    expect(service.get(first.handoffId)?.handoffId).toBe(first.handoffId);
    expect(service.get(second.handoffId)?.handoffId).toBe(second.handoffId);
  });

  it("requires an explicit confirm before creating and creates the external target once", async () => {
    const file = storePath();
    const service = new LarkHumanHandoffService({ filePath: file });
    const { handoffId } = service.prepare(snapshot, oncall);
    const create = vi.fn(async () => "ticket-1");
    await expect(service.create(handoffId, create)).rejects.toThrow("confirmed");
    service.confirm(handoffId, "operator-1");
    expect(await service.create(handoffId, create)).toMatchObject({
      status: "created",
      externalId: "ticket-1",
    });
    expect(await service.create(handoffId, create)).toMatchObject({ status: "created" });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("reconciles an unknown creation without auto-recreating", async () => {
    const file = storePath();
    const service = new LarkHumanHandoffService({ filePath: file });
    const { handoffId } = service.prepare(snapshot, oncall);
    service.confirm(handoffId, "operator-1");
    await expect(
      service.create(handoffId, async () => {
        throw new Error("network");
      }),
    ).rejects.toThrow("network");
    expect(service.get(handoffId)?.status).toBe("creating");
    await expect(service.create(handoffId, async () => "ticket-2")).rejects.toThrow("reconcile");
    expect(await service.reconcile(handoffId, async () => "ticket-1")).toMatchObject({
      status: "created",
      externalId: "ticket-1",
    });
  });

  it("returns to confirmed when reconciliation finds nothing and transfers after creation", async () => {
    const file = storePath();
    const service = new LarkHumanHandoffService({ filePath: file });
    const { handoffId } = service.prepare(snapshot, { kind: "group", chatId: "human-chat" });
    service.confirm(handoffId, "operator-1");
    await expect(
      service.create(handoffId, async () => {
        throw new Error("unknown");
      }),
    ).rejects.toThrow("unknown");
    expect(await service.reconcile(handoffId, async () => null)).toMatchObject({
      status: "confirmed",
      externalId: null,
    });
    await service.create(handoffId, async () => "group-id");
    expect(service.transfer(handoffId)).toMatchObject({ status: "transferred" });
  });

  it("marks visible partial states, keeps the conversation tracked, and cancels terminally", async () => {
    const file = storePath();
    const service = new LarkHumanHandoffService({ filePath: file });
    const { handoffId } = service.prepare(snapshot, oncall);
    service.confirm(handoffId, "operator-1");
    expect(service.markPartial(handoffId, "waiting_for_bot").partial).toBe("waiting_for_bot");
    expect(service.cancel(handoffId)).toMatchObject({
      status: "cancelled",
      partial: "waiting_for_bot",
    });
    expect(service.get(handoffId)?.status).toBe("cancelled");
  });

  it("does not resurrect a cancelled handoff when a late creation lands", async () => {
    const file = storePath();
    const service = new LarkHumanHandoffService({ filePath: file });
    const { handoffId } = service.prepare(snapshot, oncall);
    service.confirm(handoffId, "operator-1");
    let resolve!: (value: string) => void;
    const creating = service.create(
      handoffId,
      () =>
        new Promise<string>((done) => {
          resolve = done;
        }),
    );
    expect(service.cancel(handoffId).status).toBe("cancelled");
    resolve("ticket-late");
    await creating;
    expect(service.get(handoffId)).toMatchObject({
      status: "cancelled",
      externalId: "ticket-late",
    });
  });

  it("rejects malformed snapshots or targets at the boundary", () => {
    const file = storePath();
    const service = new LarkHumanHandoffService({ filePath: file });
    expect(() => service.prepare({ ...snapshot, agentId: 123 } as never, oncall)).toThrow();
    expect(() => service.prepare(snapshot, { kind: "bogus" } as never)).toThrow();
  });

  it("recovers an in-flight handoff after restart", async () => {
    const file = storePath();
    const service = new LarkHumanHandoffService({ filePath: file });
    const { handoffId } = service.prepare(snapshot, oncall);
    service.confirm(handoffId, "operator-1");
    await expect(
      service.create(handoffId, async () => {
        throw new Error("unknown");
      }),
    ).rejects.toThrow("unknown");
    const restarted = new LarkHumanHandoffService({ filePath: file });
    expect(restarted.get(handoffId)?.status).toBe("creating");
    expect(await restarted.reconcile(handoffId, async () => "ticket-9")).toMatchObject({
      status: "created",
      externalId: "ticket-9",
    });
  });
});
