import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LarkDispatchService,
  createDispatchCapability,
  verifyDispatchCapability,
  type LarkDispatchIntent,
} from "./lark-dispatch-service.js";

const directories: string[] = [];
afterEach(() =>
  directories.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })),
);
function storePaths() {
  const dir = mkdtempSync(path.join(tmpdir(), "lark-dispatch-"));
  directories.push(dir);
  return { filePath: path.join(dir, "dispatch.json"), secretPath: path.join(dir, "secret") };
}
const intent: LarkDispatchIntent = {
  source: { principal: "union-reporter-1", sessionId: "session-a", returnAddress: "chat-a" },
  target: {
    botId: "bot-a",
    appId: "app-a",
    chatId: "chat-a",
    deliveryId: "task-a",
  },
  taskId: "task-1",
};

describe("Lark dispatch capability", () => {
  it("verifies a valid signed binding and rejects tampering, expiry, and wrong principal", () => {
    const secret = "host-secret";
    const token = createDispatchCapability(secret, "d1", "p1", 200);
    expect(verifyDispatchCapability(secret, token, "d1", "p1", 100)).toBe(true);
    expect(verifyDispatchCapability(secret, token, "d1", "p1", 200)).toBe(true);
    expect(verifyDispatchCapability(secret, token, "d1", "p1", 201)).toBe(false);
    expect(verifyDispatchCapability(secret, token, "d1", "other", 100)).toBe(false);
    expect(verifyDispatchCapability(secret, token, "other", "p1", 100)).toBe(false);
    expect(verifyDispatchCapability("wrong-secret", token, "d1", "p1", 100)).toBe(false);
    expect(verifyDispatchCapability(secret, `${token}x`, "d1", "p1", 100)).toBe(false);
  });
});

describe("Lark durable dispatch", () => {
  it("persists a registered intent with a private ledger and does not treat delivery as acceptance", async () => {
    const paths = storePaths();
    const service = new LarkDispatchService(paths);
    const { dispatchId, capability, record } = service.register(intent);
    expect(record.status).toBe("registered");
    expect(record.messageId).toBeNull();
    expect(JSON.parse(readFileSync(paths.filePath, "utf8")).records).toHaveLength(1);
    expect(statSync(paths.filePath).mode & 0o777).toBe(0o600);
    expect(statSync(paths.secretPath).mode & 0o777).toBe(0o600);
    const delivered = await service.deliver(dispatchId, async () => ({ messageId: "om-x" }));
    expect(delivered).toMatchObject({ dispatchId, status: "delivered", messageId: "om-x" });
    expect(service.get(dispatchId)?.status).toBe("delivered");
    expect(service.get(dispatchId)?.status).not.toBe("completed");
    expect(capability).toContain(".");
  });

  it("reuses the same dispatch id across an unknown delivery outcome after restart", async () => {
    const paths = storePaths();
    const service = new LarkDispatchService(paths);
    const { dispatchId } = service.register(intent);
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({ messageId: "om-x" });
    await expect(service.deliver(dispatchId, send)).rejects.toThrow("network");
    expect(service.get(dispatchId)?.status).toBe("registered");
    const restarted = new LarkDispatchService(paths);
    expect(await restarted.deliver(dispatchId, send)).toMatchObject({
      dispatchId,
      status: "delivered",
      messageId: "om-x",
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(JSON.parse(readFileSync(paths.filePath, "utf8")).records).toHaveLength(1);
  });

  it("accepts with the host capability and reports completion precisely back to the frozen source", async () => {
    const paths = storePaths();
    const service = new LarkDispatchService(paths);
    const { dispatchId, capability } = service.register(intent);
    await service.deliver(dispatchId, async () => ({ messageId: "om-x" }));
    const accepted = service.accept(dispatchId, capability, "turn-42");
    expect(accepted).toMatchObject({ status: "accepted", acceptanceTurnId: "turn-42" });
    const completed = service.complete(dispatchId, capability, {
      outcome: "completed",
      detail: "resolved 3 alerts",
    });
    expect(completed).toMatchObject({
      status: "completed",
      source: intent.source,
      taskId: "task-1",
      result: { outcome: "completed", detail: "resolved 3 alerts" },
    });
  });

  it("records a failed outcome as a terminal failed state", async () => {
    const paths = storePaths();
    const service = new LarkDispatchService(paths);
    const { dispatchId, capability } = service.register(intent);
    await service.deliver(dispatchId, async () => ({ messageId: "om-x" }));
    service.accept(dispatchId, capability, "turn-1");
    expect(
      service.complete(dispatchId, capability, { outcome: "failed", reason: "no capacity" }),
    ).toMatchObject({ status: "failed", result: { outcome: "failed", reason: "no capacity" } });
  });

  it("rejects acceptance or completion with an expired or foreign capability", async () => {
    const paths = storePaths();
    let now = 100;
    const options = { ...paths, now: () => now, ttlMs: 1000 };
    const service = new LarkDispatchService(options);
    const { dispatchId, capability } = service.register(intent);
    await service.deliver(dispatchId, async () => ({ messageId: "om-x" }));
    now = 1101;
    expect(() => service.accept(dispatchId, capability, "turn-1")).toThrow("capability");
    now = 100;
    const secret = readFileSync(paths.secretPath, "utf8");
    const foreign = createDispatchCapability(secret, dispatchId, "someone-else", 2000);
    expect(() => service.accept(dispatchId, foreign, "turn-1")).toThrow("capability");
  });

  it("keeps timed-out and cancelled dispatches queryable and refuses further state changes", async () => {
    const paths = storePaths();
    let now = 100;
    const options = { ...paths, now: () => now, ttlMs: 1000 };
    const service = new LarkDispatchService(options);
    const { dispatchId } = service.register(intent);
    now = 2000;
    expect(service.get(dispatchId)?.status).toBe("registered");
    expect(service.cancel(dispatchId).status).toBe("cancelled");
    expect(service.get(dispatchId)?.status).toBe("cancelled");
    await expect(service.deliver(dispatchId, async () => ({ messageId: "om-x" }))).rejects.toThrow(
      "cancelled",
    );
  });

  it("restarts with the same secret so prior capabilities remain trusted", async () => {
    const paths = storePaths();
    const first = new LarkDispatchService(paths);
    const { dispatchId, capability } = first.register(intent);
    await first.deliver(dispatchId, async () => ({ messageId: "om-x" }));
    first.accept(dispatchId, capability, "turn-1");
    const restarted = new LarkDispatchService(paths);
    expect(restarted.complete(dispatchId, capability, { outcome: "completed" })).toMatchObject({
      status: "completed",
    });
  });

  it("does not resurrect a cancelled dispatch when a late delivery receipt lands", async () => {
    const paths = storePaths();
    const service = new LarkDispatchService(paths);
    const { dispatchId } = service.register(intent);
    let resolve!: (value: { messageId: string | null }) => void;
    const sending = service.deliver(
      dispatchId,
      () =>
        new Promise<{ messageId: string | null }>((done) => {
          resolve = done;
        }),
    );
    expect(service.cancel(dispatchId).status).toBe("cancelled");
    resolve({ messageId: "om-x" });
    await sending;
    expect(service.get(dispatchId)).toMatchObject({ status: "cancelled", messageId: "om-x" });
  });

  it("single-flights concurrent delivery and enforces the entry cap", async () => {
    const paths = storePaths();
    const options = { ...paths, maxEntries: 1 };
    const service = new LarkDispatchService(options);
    const { dispatchId } = service.register(intent);
    expect(() => service.register(intent)).toThrow("limit");
    let resolve!: (value: { messageId: string | null }) => void;
    const send = vi.fn(
      () =>
        new Promise<{ messageId: string | null }>((done) => {
          resolve = done;
        }),
    );
    const first = service.deliver(dispatchId, send);
    const second = service.deliver(dispatchId, send);
    resolve({ messageId: "om-x" });
    await Promise.all([first, second]);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
