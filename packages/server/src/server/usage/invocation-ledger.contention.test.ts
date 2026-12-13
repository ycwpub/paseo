import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import * as privateFiles from "../private-files.js";
import { InvocationLedger, InvocationLimitError } from "./invocation-ledger.js";

const directories: string[] = [];
async function home() {
  const directory = await mkdtemp(join(tmpdir(), "paseo-ledger-contention-"));
  directories.push(directory);
  return directory;
}
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

it.each([false, true])(
  "waits for a slow local transaction without timing out admission (path alias: %s)",
  async (alias) => {
    const directory = await home();
    const ledger = new InvocationLedger(directory);
    await ledger.setLimit({ scope: "agent", subject: "agent-a", maxCalls: 1, windowMs: 60_000 });
    let otherHome = directory;
    if (alias) {
      otherHome = join(directory, "alias");
      await symlink(directory, otherHome, "dir");
    }
    const writing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const write = privateFiles.writePrivateFileAtomic;
    // Keep real files and locks; pause only the atomic-write boundary to reproduce slow disk I/O.
    vi.spyOn(privateFiles, "writePrivateFileAtomic").mockImplementationOnce(async (...args) => {
      writing.resolve();
      await release.promise;
      await write(...args);
    });
    const first = ledger.getBudgetAlerts();
    await writing.promise;
    const admissions = Promise.allSettled(
      ["first", "second"].map((invocationId) =>
        new InvocationLedger(otherHome).begin({
          invocationId,
          agentId: "agent-a",
          provider: "codex",
        }),
      ),
    );
    try {
      // Exceed the real five-second external-lock deadline while the local owner is still alive.
      await delay(5500);
    } finally {
      release.resolve();
    }
    await first;
    const results = await admissions;
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toEqual([
      { status: "rejected", reason: expect.any(InvocationLimitError) },
    ]);
    const state = await ledger.snapshot();
    expect(state.rows.map(({ status }) => status)).toEqual(["started", "rejected"]);
    expect(state.counters[0]?.used).toBe(1);
    await expect(stat(join(directory, "usage", "invocations.json.lock"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  },
  15_000,
);

it("releases local waiters after a failed write and leaves other homes independent", async () => {
  const directory = await home();
  const otherDirectory = await home();
  const ledger = new InvocationLedger(directory);
  const writing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  vi.spyOn(privateFiles, "writePrivateFileAtomic").mockImplementationOnce(async () => {
    writing.resolve();
    await release.promise;
    throw new Error("disk write failed");
  });
  const failed = Promise.allSettled([ledger.getBudgetAlerts()]);
  await writing.promise;
  const waiting = new InvocationLedger(directory).begin({
    invocationId: "waiting",
    agentId: "agent-a",
    provider: "codex",
  });
  try {
    await new InvocationLedger(otherDirectory).begin({
      invocationId: "independent",
      agentId: "agent-a",
      provider: "codex",
    });
  } finally {
    release.resolve();
  }
  expect(await failed).toEqual([{ status: "rejected", reason: new Error("disk write failed") }]);
  await waiting;
  expect((await ledger.snapshot()).rows.map((row) => row.invocationId)).toEqual(["waiting"]);
  await ledger.finish("waiting", "completed");
  expect((await ledger.snapshot()).rows[0]?.status).toBe("completed");
});

it("still times out on a live external lock without stealing it or admitting a call", async () => {
  const directory = await home();
  const ledger = new InvocationLedger(directory);
  await ledger.setLimit({ scope: "agent", subject: "agent-a", maxCalls: 1, windowMs: 60_000 });
  const owner = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  await once(owner, "spawn");
  const exited = once(owner, "exit");
  const lock = join(directory, "usage", "invocations.json.lock");
  try {
    await writeFile(lock, String(owner.pid));
    const original = await stat(lock);
    await expect(
      ledger.begin({ invocationId: "blocked", agentId: "agent-a", provider: "codex" }),
    ).rejects.toThrow("调用账本正忙");
    expect(await readFile(lock, "utf8")).toBe(String(owner.pid));
    expect((await stat(lock)).ino).toBe(original.ino);
    expect((await ledger.snapshot()).rows).toEqual([]);
  } finally {
    owner.kill();
    await exited;
  }
  await ledger.begin({ invocationId: "recovered", agentId: "agent-a", provider: "codex" });
  expect((await ledger.snapshot()).rows.map((row) => row.invocationId)).toEqual(["recovered"]);
}, 15_000);
