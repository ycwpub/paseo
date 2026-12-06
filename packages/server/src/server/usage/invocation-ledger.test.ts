import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, rmdir, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { InvocationLedger, InvocationLimitError } from "./invocation-ledger.js";

const directories: string[] = [];
async function home() {
  const directory = await mkdtemp(join(tmpdir(), "paseo-invocations-"));
  directories.push(directory);
  return directory;
}
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("durable invocation accounting", () => {
  it("reports unreadable ledger data through the asynchronous snapshot boundary", async () => {
    const directory = await home();
    const store = new InvocationLedger(directory);
    await mkdir(join(directory, "usage"), { recursive: true });
    await writeFile(join(directory, "usage", "invocations.json"), "{");
    await expect(store.snapshot()).rejects.toThrow("无法读取调用账本");
  });

  it("does not refund a recreated counter for an old reservation in the same window", async () => {
    const directory = await home();
    const store = new InvocationLedger(directory, () => 100_000);
    const limit = { scope: "agent" as const, subject: "agent-a", maxCalls: 1, windowMs: 60_000 };
    const input = { agentId: "agent-a", provider: "codex" };
    await store.setLimit(limit);
    await store.begin({ ...input, invocationId: "old" });
    await store.removeLimit("agent", "agent-a");
    await store.setLimit(limit);
    await store.begin({ ...input, invocationId: "new" });
    const reloaded = new InvocationLedger(directory, () => 100_000);
    await reloaded.releaseAdmission("old");
    expect((await reloaded.snapshot()).counters[0]?.used).toBe(1);
    await expect(reloaded.begin({ ...input, invocationId: "excess" })).rejects.toBeInstanceOf(
      InvocationLimitError,
    );
    await reloaded.releaseAdmission("new");
    expect((await reloaded.snapshot()).counters[0]?.used).toBe(0);
  });

  it("migrates legacy counters without letting generation-less rows refund current admissions", async () => {
    const directory = await home();
    const store = new InvocationLedger(directory, () => 100_000);
    const limit = { scope: "agent" as const, subject: "agent-a", maxCalls: 2, windowMs: 60_000 };
    const input = { agentId: "agent-a", provider: "codex" };
    await store.snapshot();
    const reservation = {
      scope: limit.scope,
      subject: limit.subject,
      windowStart: 60_000,
      windowMs: 60_000,
    };
    await writeFile(
      join(directory, "usage", "invocations.json"),
      JSON.stringify({
        version: 1,
        limits: [limit],
        counters: [{ ...reservation, used: 1 }],
        rows: [
          {
            ...input,
            invocationId: "legacy",
            startedAt: 100_000,
            status: "started",
            reservations: [reservation],
          },
        ],
      }),
    );
    await store.begin({ ...input, invocationId: "current" });
    await new InvocationLedger(directory).releaseAdmission("legacy");
    const state = await store.snapshot();
    expect(state.counters[0]?.used).toBe(2);
    const persisted = JSON.parse(
      await readFile(join(directory, "usage", "invocations.json"), "utf8"),
    );
    expect(persisted.counters[0].generation).toEqual(expect.any(String));
    expect(persisted.rows[1].reservations[0].generation).toBe(persisted.counters[0].generation);
    await store.releaseAdmission("current");
    expect((await store.snapshot()).counters[0]?.used).toBe(1);
  });

  it.each(["empty file", "empty directory", "dead owner"] as const)(
    "recovers a dead lock and an orphan recovery guard (%s) across concurrent stores",
    async (kind) => {
      const directory = await home();
      const store = new InvocationLedger(directory);
      await store.setLimit({ scope: "agent", subject: "agent-a", maxCalls: 3, windowMs: 60_000 });
      const lock = join(directory, "usage", "invocations.json.lock");
      const guard = `${lock}.recovery`;
      const deadPid = spawnSync(process.execPath, ["-e", ""]).pid;
      expect(() => process.kill(deadPid, 0)).toThrow();
      await writeFile(lock, String(deadPid));
      if (kind === "empty file") await writeFile(guard, "");
      else {
        await mkdir(guard);
        if (kind === "dead owner")
          await writeFile(join(guard, `owner-${deadPid}-${randomUUID()}`), "");
      }
      const stale = new Date(Date.now() - 10_000);
      await utimes(guard, stale, stale);
      const admissions = await Promise.allSettled(
        Array.from({ length: 12 }, (_, index) =>
          new InvocationLedger(directory).begin({
            invocationId: `call-${index}`,
            agentId: "agent-a",
            provider: "codex",
          }),
        ),
      );
      expect(admissions.filter((result) => result.status === "fulfilled")).toHaveLength(3);
      expect(
        admissions
          .filter((result) => result.status === "rejected")
          .every((result) => result.reason instanceof InvocationLimitError),
      ).toBe(true);
      expect((await store.snapshot()).counters[0]?.used).toBe(3);
      await expect(stat(lock)).rejects.toMatchObject({ code: "ENOENT" });
      await expect(stat(guard)).rejects.toMatchObject({ code: "ENOENT" });
    },
    10_000,
  );

  it("does not steal an old recovery guard from a live owner", async () => {
    const directory = await home();
    const store = new InvocationLedger(directory);
    await store.setLimit({ scope: "agent", subject: "agent-a", maxCalls: 1, windowMs: 60_000 });
    const lock = join(directory, "usage", "invocations.json.lock");
    const guard = `${lock}.recovery`;
    const deadPid = spawnSync(process.execPath, ["-e", ""]).pid;
    await writeFile(lock, String(deadPid));
    await mkdir(guard);
    const marker = join(guard, `owner-${process.pid}-${randomUUID()}`);
    await writeFile(marker, "");
    const stale = new Date(Date.now() - 10_000);
    await utimes(guard, stale, stale);
    const original = await stat(guard);
    const admissions = Promise.allSettled(
      [store, new InvocationLedger(directory)].map((ledger, index) =>
        ledger.begin({ invocationId: `call-${index}`, agentId: "agent-a", provider: "codex" }),
      ),
    );
    try {
      await delay(100);
      expect((await stat(guard)).ino).toBe(original.ino);
      expect(await readFile(lock, "utf8")).toBe(String(deadPid));
      expect((await store.snapshot()).rows).toHaveLength(0);
    } finally {
      await rm(marker);
      await rmdir(guard);
    }
    const results = await admissions;
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect((await store.snapshot()).counters[0]?.used).toBe(1);
  });

  it("atomically limits concurrent admissions across independent store instances", async () => {
    const directory = await home();
    const first = new InvocationLedger(directory);
    const second = new InvocationLedger(directory);
    await first.setLimit({ scope: "bot", subject: "bot-a", maxCalls: 4, windowMs: 60_000 });
    const admissions = await Promise.allSettled(
      Array.from({ length: 12 }, (_, index) =>
        (index % 2 ? first : second).begin({
          invocationId: `call-${index}`,
          agentId: "agent-a",
          provider: "codex",
          botId: "bot-a",
        }),
      ),
    );
    expect(admissions.filter((result) => result.status === "fulfilled")).toHaveLength(4);
    expect(admissions.filter((result) => result.status === "rejected")).toHaveLength(8);
    const state = await new InvocationLedger(directory).snapshot();
    expect(state.rows.filter((row) => row.status === "rejected")).toHaveLength(8);
    expect(state.counters[0]?.used).toBe(4);
    if (process.platform !== "win32") {
      expect((await stat(join(directory, "usage", "invocations.json"))).mode & 0o777).toBe(0o600);
    }
  });

  it("keeps attribution and usage, counts a retried admission once and isolates users", async () => {
    const store = new InvocationLedger(await home());
    await store.setLimit({ scope: "user", subject: "user-a", maxCalls: 1, windowMs: 60_000 });
    const input = {
      invocationId: "first",
      agentId: "agent-a",
      provider: "codex",
      sessionId: "native-session",
      botId: "bot-a",
      userId: "user-a",
      chatId: "chat-a",
      threadId: "thread-a",
    };
    await store.begin(input);
    await store.begin(input);
    await store.finish("first", "completed", {
      inputTokens: 10,
      outputTokens: 20,
      totalCostUsd: 0.01,
    });
    await expect(store.begin({ ...input, invocationId: "second" })).rejects.toBeInstanceOf(
      InvocationLimitError,
    );
    await store.begin({ ...input, invocationId: "third", userId: "user-b" });
    const state = await store.snapshot();
    expect(state.rows[0]).toMatchObject({
      ...input,
      status: "completed",
      usage: { inputTokens: 10, outputTokens: 20, totalCostUsd: 0.01 },
    });
    expect(state.rows).toHaveLength(3);
  });

  it("opens a new quota window without losing the ledger and supports unlimited removal", async () => {
    let now = 100_000;
    const store = new InvocationLedger(await home(), () => now);
    await store.setLimit({ scope: "agent", subject: "agent-a", maxCalls: 1, windowMs: 1000 });
    const input = { agentId: "agent-a", provider: "codex" };
    await store.begin({ ...input, invocationId: "first" });
    await expect(store.begin({ ...input, invocationId: "second" })).rejects.toThrow("调用次数");
    now += 1000;
    await store.begin({ ...input, invocationId: "third" });
    await store.removeLimit("agent", "agent-a");
    await store.begin({ ...input, invocationId: "fourth" });
    expect((await store.snapshot()).rows).toHaveLength(4);
  });
});
