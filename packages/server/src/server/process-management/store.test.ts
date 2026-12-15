import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile, rename, stat, readdir, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ServiceStore, redact } from "./store.js";

const homes: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});
it("redacts persisted logs and keeps an EOF polling cursor", async () => {
  const home = await mkdtemp(join(tmpdir(), "paseo-log-test-"));
  homes.push(home);
  const store = new ServiceStore(home);
  await store.initialize("logs");
  await store.appendLog("logs", "stdout", "token=private-secret\nhello\n");
  expect(await readFile(join(store.directory("logs"), "stdout.log"), "utf8")).not.toContain(
    "private-secret",
  );
  const first = await store.logs("logs");
  expect(first.logs).toContain("token=[REDACTED]");
  const second = await store.logs("logs", first.cursor!);
  expect(second.logs).toBe("");
  expect(second.cursor).toBe(first.cursor);
  await store.appendLog("logs", "stderr", "password=other-secret\n");
  const next = await store.logs("logs", first.cursor!);
  expect(next.logs).toContain("password=[REDACTED]");
  expect(next.logs).not.toContain("hello");
  expect((await store.logs("logs", undefined, 200, "stdout")).logs).not.toContain("password");
  await expect(store.logs("logs", "bad")).rejects.toThrow("cursor");
});

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), "paseo-store-test-"));
  homes.push(home);
  const store = new ServiceStore(home);
  await store.initialize("logs");
  return store;
}

it("redacts separated and quoted secret flags including executable argument arrays", async () => {
  expect(redact('tool --password "two words" --api-key value --token=abc Bearer xyz')).toBe(
    'tool --password "[REDACTED]" --api-key [REDACTED] --token=[REDACTED] Bearer [REDACTED]',
  );
  const store = await fixture();
  vi.stubEnv("STORE_TEST_SECRET", "bare-credential");
  await store.saveConfig({
    id: "logs",
    name: "logs",
    command: "echo bare-credential",
    executable: "bare-credential",
    args: ["--password", "two words", "bare-credential"],
    cwd: "/tmp",
    port: 12345,
    autoStart: false,
    autoRestart: false,
    kind: "command",
    startupTimeoutMs: 100,
    stopTimeoutMs: 100,
    env: { KEY: "STORE_TEST_SECRET" },
  });
  const config = await store.publicConfig("logs");
  expect(config.command).toBe("echo [REDACTED]");
  expect(config.executable).toBe("[REDACTED]");
  expect(config.args).toEqual(["--password", "[REDACTED]", "[REDACTED]"]);
  expect(config.env).toEqual({ KEY: "STORE_TEST_SECRET" });
  expect((await store.config("logs")).command).toBe("echo bare-credential");
  await store.appendLog("logs", "stdout", "bare-credential --password two-words\n");
  await store.event("logs", "failed", "bare-credential");
  expect((await store.logs("logs")).logs).not.toContain("bare-credential");
  expect((await store.events("logs"))[0].message).toBe("[REDACTED]");
});

it("keeps raw logs private while display logs are redacted and permissions repaired", async () => {
  const store = await fixture();
  await chmod(store.directory("logs"), 0o755);
  await store.appendLog("logs", "stderr", "password=raw-secret\n");
  const raw = join(store.directory("logs"), "raw", "stderr.log");
  expect(await readFile(raw, "utf8")).toContain("raw-secret");
  expect(await readFile(join(store.directory("logs"), "stderr.log"), "utf8")).not.toContain(
    "raw-secret",
  );
  expect((await stat(raw)).mode & 0o777).toBe(0o600);
  expect((await stat(join(store.directory("logs"), "raw"))).mode & 0o777).toBe(0o700);
  expect((await stat(store.directory("logs"))).mode & 0o777).toBe(0o700);
});

it("pages filtered historical lines across rotations and follows a rotated EOF", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-15T01:00:00Z"));
  const store = await fixture();
  const dir = store.directory("logs");
  await writeFile(
    join(dir, "stdout.log.1"),
    "[2026-12-01T00:00:00.000Z] [stdout] old\n[2026-12-15T00:00:00.000Z] [stdout] first\n",
  );
  await writeFile(join(dir, "stdout.log"), "[2026-12-15T00:00:01.000Z] [stdout] second\n");
  const first = await store.logs("logs", undefined, 1, "stdout", "2026-12-15T00:00:00.000Z");
  expect(first.logs).toContain("first");
  expect(first.logs).not.toContain("second");
  const second = await store.logs("logs", first.cursor!, 1, "stdout", "2026-12-15T00:00:00.000Z");
  expect(second.logs).toContain("second");
  await rename(join(dir, "stdout.log.1"), join(dir, "stdout.log.2"));
  await rename(join(dir, "stdout.log"), join(dir, "stdout.log.1"));
  await store.appendLog("logs", "stdout", "third\n");
  const third = await store.logs("logs", second.cursor!, 1, "stdout", "2026-12-15T00:00:00.000Z");
  expect(third.logs).toContain("third");
  expect(third.logs).not.toContain("second");
  const eof = await store.logs("logs", third.cursor!, 1, "stdout", "2026-12-15T00:00:00.000Z");
  expect(eof.logs).toBe("");
  expect(eof.cursor).not.toBeNull();
  await expect(store.logs("logs", first.cursor!, 1, "stderr")).rejects.toThrow("cursor");
});

it("keeps event follow cursors valid after every retained event is pruned", async () => {
  const store = await fixture();
  await store.event("logs", "started", "first");
  const page = await store.eventsPage("logs");
  await store.event("logs", "large", "x".repeat(2 * 1024 * 1024));
  await store.event("logs", "started", "next");
  expect(
    (await store.eventsPage("logs", { cursor: page.cursor })).events.map((event) => event.message),
  ).toEqual(["next"]);
});

it("redacts legacy history on reads with the current service env context", async () => {
  const store = await fixture();
  vi.stubEnv("STORE_TEST_SECRET", "legacy-bare-secret");
  await store.saveConfig({
    id: "logs",
    name: "logs",
    command: "echo",
    cwd: "/tmp",
    port: 12345,
    autoStart: false,
    autoRestart: false,
    kind: "command",
    startupTimeoutMs: 100,
    stopTimeoutMs: 100,
    env: { KEY: "STORE_TEST_SECRET" },
  });
  await writeFile(join(store.directory("logs"), "output.log"), "legacy-bare-secret\n");
  await writeFile(
    join(store.directory("logs"), "events.json"),
    JSON.stringify([
      { at: new Date().toISOString(), type: "failed", message: "legacy-bare-secret" },
    ]),
  );
  expect((await store.logs("logs")).logs).toBe("[REDACTED]\n");
  expect((await store.events("logs"))[0].message).toBe("[REDACTED]");
  expect(await store.redactForService("logs", "failure legacy-bare-secret")).toBe(
    "failure [REDACTED]",
  );
});

it("returns a live cursor before files exist and rejects invalid filters", async () => {
  const store = await fixture();
  await rm(join(store.directory("logs"), "output.log"));
  const empty = await store.logs("logs");
  expect(empty.cursor).not.toBeNull();
  await store.appendLog("logs", "stdout", "new\n");
  expect((await store.logs("logs", empty.cursor!)).logs).toContain("new");
  await expect(store.logs("logs", undefined, 0)).rejects.toThrow();
  await expect(store.logs("logs", undefined, 1, "all", "invalid")).rejects.toThrow();
});

it("bounds raw and display rotations in bytes even for oversized unicode writes", async () => {
  const store = await fixture();
  for (let i = 0; i < 6; i++)
    await store.appendLog("logs", "stdout", "\u00e9".repeat(6 * 1024 * 1024));
  for (const dir of [store.directory("logs"), join(store.directory("logs"), "raw")]) {
    const files = (await readdir(dir)).filter((name) => /^stdout\.log(?:\.\d+)?$/.test(name));
    expect(files.length).toBe(5);
    for (const name of files) {
      expect((await stat(join(dir, name))).size).toBeLessThanOrEqual(10 * 1024 * 1024);
      expect((await stat(join(dir, name))).mode & 0o777).toBe(0o600);
    }
  }
}, 30000);

it("pages events by time and type without index drift after retention", async () => {
  const store = await fixture();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
  await store.event("logs", "started", "old");
  vi.setSystemTime(new Date("2026-12-15T00:00:00Z"));
  await store.event("logs", "failed", "first");
  await store.event("logs", "started", "skip");
  await store.event("logs", "failed", "second");
  const options = { limit: 1, since: "2026-12-15T00:00:00Z", type: "failed" };
  const first = await store.eventsPage("logs", options);
  expect(first.events.map((e) => e.message)).toEqual(["first"]);
  vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));
  await store.event("logs", "failed", "third");
  const second = await store.eventsPage("logs", { ...options, cursor: first.cursor });
  expect(second.events.map((e) => e.message)).toEqual(["second"]);
  const third = await store.eventsPage("logs", { ...options, cursor: second.cursor });
  expect(third.events.map((e) => e.message)).toEqual(["third"]);
  expect((await store.eventsPage("logs", { ...options, cursor: third.cursor })).events).toEqual([]);
  expect(await store.events("logs")).toHaveLength(4);
  await expect(store.eventsPage("logs", { ...options, cursor: "bad" })).rejects.toThrow("cursor");
});

it("retains events for thirty days with a byte cap and serializes concurrent appends", async () => {
  const store = await fixture();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-01T00:00:00Z"));
  await store.event("logs", "old", "expired");
  vi.setSystemTime(new Date("2026-12-15T00:00:00Z"));
  await Promise.all(Array.from({ length: 10 }, (_, i) => store.event("logs", "new", String(i))));
  expect(await store.events("logs")).toHaveLength(10);
  await store.event("logs", "large", "x".repeat(2 * 1024 * 1024));
  expect((await stat(join(store.directory("logs"), "events.json"))).size).toBeLessThanOrEqual(
    1024 * 1024,
  );
});
