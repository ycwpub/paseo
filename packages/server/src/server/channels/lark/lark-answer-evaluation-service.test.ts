import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  LarkAnswerEvaluationService,
  type LarkAnswerBinding,
} from "./lark-answer-evaluation-service.js";

const directories: string[] = [];
afterEach(() =>
  directories.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })),
);
function storePath() {
  const dir = mkdtempSync(path.join(tmpdir(), "lark-answer-eval-"));
  directories.push(dir);
  return path.join(dir, "evaluations.json");
}
function binding(overrides: Partial<LarkAnswerBinding> = {}): LarkAnswerBinding {
  return {
    agentId: "agent-a",
    sessionId: "session-a",
    invocationId: "invocation-a",
    turnId: "turn-a",
    source: { botId: "bot-a", appId: "app-a", chatId: "chat-a", messageId: "source-msg" },
    delivery: { messageId: "answer-msg", cardId: "card-1", threadId: null },
    carrierId: "carrier-1",
    policySnapshot: { scope: "topic" },
    ...overrides,
  };
}

describe("Lark answer evaluation", () => {
  it("does not publish a failed canonical registration and retries after physical repair", () => {
    const file = storePath();
    const service = new LarkAnswerEvaluationService({ filePath: file });
    mkdirSync(file, { mode: 0o700 });
    expect(() => service.registerAnswer(binding())).toThrow();
    expect(service.get("carrier-1")).toBeNull();
    expect(service.list()).toEqual([]);
    rmSync(file, { recursive: true });
    service.registerAnswer(binding());
    service.registerAnswer(binding());
    const restarted = new LarkAnswerEvaluationService({ filePath: file });
    expect(restarted.list()).toHaveLength(1);
    expect(restarted.get("carrier-1")).toMatchObject({ revision: 0, rating: null });
    expect(JSON.parse(readFileSync(file, "utf8")).records).toHaveLength(1);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("keeps committed evaluation bytes and memory when atomic replacement fails", () => {
    const file = storePath();
    let now = 100;
    const options = { filePath: file, now: () => now };
    const service = new LarkAnswerEvaluationService(options);
    service.registerAnswer(binding());
    const committed = service.evaluate("carrier-1", { operatorId: "original", rating: "positive" });
    const bytes = readFileSync(file);
    renameSync(file, `${file}.committed`);
    mkdirSync(file, { mode: 0o700 });
    now = 200;
    expect(() =>
      service.evaluate("carrier-1", {
        operatorId: "replacement",
        rating: "negative",
        reason: "new",
        comment: "new",
      }),
    ).toThrow();
    expect(service.get("carrier-1")).toEqual(committed);
    expect(service.list()).toEqual([committed]);
    expect(readFileSync(`${file}.committed`)).toEqual(bytes);
    rmSync(file, { recursive: true });
    renameSync(`${file}.committed`, file);
    const restarted = new LarkAnswerEvaluationService(options);
    expect(restarted.get("carrier-1")).toEqual(committed);
    expect(readFileSync(file)).toEqual(bytes);
    const input = { operatorId: "replacement", rating: "negative" as const };
    expect(service.evaluate("carrier-1", input).revision).toBe(committed.revision + 1);
    expect(service.evaluate("carrier-1", input).revision).toBe(committed.revision + 1);
    expect(new LarkAnswerEvaluationService(options).get("carrier-1")?.revision).toBe(2);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("keeps committed records and propagates repeated prune failures until physical repair", () => {
    const file = storePath();
    let now = 100;
    const options = { filePath: file, now: () => now, retentionMs: 1000 };
    const service = new LarkAnswerEvaluationService(options);
    const committed = service.registerAnswer(binding());
    const bytes = readFileSync(file);
    renameSync(file, `${file}.committed`);
    mkdirSync(file, { mode: 0o700 });
    now = 1100;
    expect(() => service.get("carrier-1")).toThrow();
    expect(() => service.list()).toThrow();
    now = 100;
    expect(service.get("carrier-1")).toEqual(committed);
    expect(service.list()).toEqual([committed]);
    expect(readFileSync(`${file}.committed`)).toEqual(bytes);
    rmSync(file, { recursive: true });
    renameSync(`${file}.committed`, file);
    expect(new LarkAnswerEvaluationService(options).get("carrier-1")).toEqual(committed);
    now = 1100;
    expect(service.list()).toEqual([]);
    expect(JSON.parse(readFileSync(file, "utf8")).records).toEqual([]);
  });

  it("persists a neutral answer binding with a private ledger before any evaluation", () => {
    const file = storePath();
    const service = new LarkAnswerEvaluationService({ filePath: file });
    const record = service.registerAnswer(binding());
    expect(record).toMatchObject({ carrierId: "carrier-1", rating: null, revision: 0 });
    expect(JSON.parse(readFileSync(file, "utf8")).records).toHaveLength(1);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("records positive/progress/negative ratings idempotently with an incrementing revision", () => {
    const file = storePath();
    const service = new LarkAnswerEvaluationService({ filePath: file });
    service.registerAnswer(binding());
    const first = service.evaluate("carrier-1", { operatorId: "on-1", rating: "positive" });
    expect(first).toMatchObject({ rating: "positive", operatorId: "on-1", revision: 1 });
    const duplicate = service.evaluate("carrier-1", { operatorId: "on-1", rating: "positive" });
    expect(duplicate.revision).toBe(1);
    const negative = service.evaluate("carrier-1", {
      operatorId: "on-1",
      rating: "negative",
      reason: "missed the root cause",
      comment: "please revisit",
    });
    expect(negative).toMatchObject({
      rating: "negative",
      reason: "missed the root cause",
      comment: "please revisit",
      revision: 2,
    });
  });

  it("truncates overlong reason and comment and recovers records after restart", () => {
    const file = storePath();
    const service = new LarkAnswerEvaluationService({ filePath: file });
    service.registerAnswer(binding());
    service.evaluate("carrier-1", {
      operatorId: "on-1",
      rating: "negative",
      reason: "x".repeat(5000),
      comment: "y".repeat(5000),
    });
    const restarted = new LarkAnswerEvaluationService({ filePath: file });
    expect(restarted.get("carrier-1")?.reason?.length).toBe(2000);
    expect(restarted.get("carrier-1")?.comment?.length).toBe(4000);
    expect(restarted.list()).toHaveLength(1);
  });

  it("rejects carrier owner changes and enforces the entry cap", () => {
    const file = storePath();
    const options = { filePath: file, maxEntries: 1 };
    const service = new LarkAnswerEvaluationService(options);
    service.registerAnswer(binding());
    expect(() => service.registerAnswer(binding({ carrierId: "carrier-2" }))).toThrow("limit");
    expect(() =>
      service.registerAnswer(
        binding({ delivery: { messageId: "other", cardId: null, threadId: null } }),
      ),
    ).toThrow("owner");
    expect(() => service.registerAnswer(binding({ turnId: "turn-b" }))).toThrow("owner");
    expect(() =>
      service.evaluate("carrier-missing", { operatorId: "on-1", rating: "positive" }),
    ).toThrow("not found");
  });

  it("rejects an invalid rating at the boundary and preserves rating/revision across restart", () => {
    const file = storePath();
    const service = new LarkAnswerEvaluationService({ filePath: file });
    service.registerAnswer(binding());
    service.evaluate("carrier-1", { operatorId: "on-1", rating: "positive" });
    expect(() =>
      service.evaluate("carrier-1", { operatorId: "on-1", rating: "bogus" as never }),
    ).toThrow();
    const restarted = new LarkAnswerEvaluationService({ filePath: file });
    expect(restarted.get("carrier-1")).toMatchObject({ rating: "positive", revision: 1 });
  });

  it("prunes records past retention", () => {
    const file = storePath();
    let now = 100;
    const options = { filePath: file, now: () => now, retentionMs: 1000 };
    const service = new LarkAnswerEvaluationService(options);
    service.registerAnswer(binding());
    now = 1100;
    expect(service.get("carrier-1")).toBeNull();
    expect(JSON.parse(readFileSync(file, "utf8")).records).toEqual([]);
  });
});
