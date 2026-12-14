import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, test, vi } from "vitest";
import { ArkRuntimeLedger } from "./ark-runtime-ledger.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, rename: vi.fn(actual.rename) };
});
const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
const homes: string[] = [];
afterEach(async () => {
  vi.mocked(rename).mockReset();
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});
async function setup() {
  const home = await mkdtemp(path.join(tmpdir(), "ark-ledger-"));
  homes.push(home);
  const root = path.join(home, "ark", "runtime");
  await mkdir(path.join(root, "session"), { recursive: true });
  return { home, root, ledger: new ArkRuntimeLedger(home) };
}
const owner = {
  connectionId: "ark-owned",
  modelIds: ["model"],
  agent: "codex" as const,
  state: "inactive" as const,
};
test.each(["artifact", "ownership"])(
  "preclean race restores exact changed %s bytes and rejects the transaction",
  async (target) => {
    const { root, ledger } = await setup();
    const first = path.join(root, "session", "first");
    const file = path.join(root, "session", "changed");
    for (const artifact of [first, file]) await writeFile(artifact, "original", { mode: 0o600 });
    const registration = await ledger.register({ ...owner, files: [first, file] });
    const ledgerBytes = await readFile(registration);
    const raced = target === "artifact" ? file : registration;
    const changed =
      target === "artifact"
        ? Buffer.from([0, 255, 10, 13, 128, 42])
        : Buffer.concat([ledgerBytes, Buffer.from("\n ")]);
    let injected = false;
    vi.mocked(rename).mockImplementation(async (source, destination) => {
      if (source === raced) {
        injected = true;
        // Change the real file after the final hash read but before the actual move.
        await writeFile(raced, changed);
      }
      await actual.rename(source, destination);
    });
    const error = await ledger
      .prepareCleanup({ connectionIds: [owner.connectionId], agent: "codex" })
      .then(
        () => undefined,
        (failure: unknown) => failure,
      );
    expect(injected).toBe(true);
    expect(await readFile(raced).catch((failure) => failure.code)).toEqual(changed);
    expect(await readFile(first, "utf8")).toBe("original");
    expect(await readFile(file)).toEqual(target === "artifact" ? changed : Buffer.from("original"));
    expect(await readFile(registration)).toEqual(target === "ownership" ? changed : ledgerBytes);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/changed during cleanup/i);
    const cleanup = path.join(root, ".cleanup");
    for (const entry of await readdir(cleanup, { recursive: true }))
      expect((await stat(path.join(cleanup, entry))).isFile()).toBe(false);
  },
);
test("preclean race rejects without overwriting an external replacement at the original path", async () => {
  const { root, ledger } = await setup();
  const file = path.join(root, "session", "changed");
  await writeFile(file, "original", { mode: 0o600 });
  const registration = await ledger.register({ ...owner, files: [file] });
  const ledgerBytes = await readFile(registration);
  const changed = Buffer.from([0, 255, 10, 13, 128, 42]);
  let backup: string | undefined;
  vi.mocked(rename).mockImplementation(async (source, destination) => {
    if (source === file) await writeFile(file, changed);
    await actual.rename(source, destination);
    if (source === file) {
      backup = String(destination);
      await writeFile(file, "external replacement", { flag: "wx", mode: 0o600 });
    }
  });
  const error = await ledger
    .prepareCleanup({ connectionIds: [owner.connectionId], agent: "codex" })
    .then(
      () => undefined,
      (failure: unknown) => failure,
    );
  expect(await readFile(file, "utf8")).toBe("external replacement");
  expect(await readFile(backup!)).toEqual(changed);
  expect(await readFile(registration)).toEqual(ledgerBytes);
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toMatch(/changed during cleanup/i);
});
test("cleanup reads private ledger from disk and preserves changed, active, unowned and global files", async () => {
  const { home, root, ledger } = await setup();
  const files = ["owned", "changed", "active", "pid", "unknown"].map((name) =>
    path.join(root, "session", name),
  );
  for (const file of files) await writeFile(file, "original", { mode: 0o600 });
  for (let i = 0; i < 4; i++)
    await ledger.register({
      ...owner,
      files: [files[i]!],
      ...(i === 2 ? { state: "active" } : {}),
      ...(i === 3 ? { pid: process.pid } : {}),
    });
  await writeFile(files[1]!, "external");
  const global = path.join(home, "config.toml");
  await writeFile(global, "native-global");
  const transaction = await new ArkRuntimeLedger(home).prepareCleanup({
    connectionIds: [owner.connectionId],
    agent: "codex",
    modelIds: ["model"],
  });
  await transaction.commit();
  await expect(readFile(files[0]!)).rejects.toMatchObject({ code: "ENOENT" });
  for (const file of files.slice(1))
    expect(await readFile(file, "utf8")).toBe(file === files[1] ? "external" : "original");
  expect(await readFile(global, "utf8")).toBe("native-global");
  expect(transaction.warnings.join(" ")).toMatch(/Changed/);
  expect(transaction.warnings.join(" ")).toMatch(/Active/);
  const entries = await readdir(path.join(root, ".ownership"));
  expect(entries).toHaveLength(3);
  expect((await stat(path.join(root, ".ownership"))).mode & 0o777).toBe(0o700);
  expect((await stat(path.join(root, ".ownership", entries[0]!))).mode & 0o777).toBe(0o600);
});
test("registration rejects path escapes, symlink files and symlink ancestors", async () => {
  const { home, root, ledger } = await setup();
  const global = path.join(home, "global");
  await writeFile(global, "native");
  await symlink(global, path.join(root, "session", "link"));
  await symlink(home, path.join(root, "escape"));
  for (const file of [
    global,
    path.join(root, "session", "link"),
    path.join(root, "escape", "global"),
  ])
    await expect(ledger.register({ ...owner, files: [file] })).rejects.toThrow();
  expect(await readFile(global, "utf8")).toBe("native");
});
test("an active ledger sharing a file prevents stale inactive ownership from deleting it", async () => {
  const { home, root, ledger } = await setup();
  const file = path.join(root, "session", "shared");
  await writeFile(file, "live", { mode: 0o600 });
  await ledger.register({ ...owner, files: [file] });
  await ledger.register({ ...owner, connectionId: "ark-other", state: "active", files: [file] });
  const transaction = await ledger.prepareCleanup({
    connectionIds: [owner.connectionId],
    agent: "codex",
  });
  await transaction.commit();
  expect(await readFile(file, "utf8")).toBe("live");
  expect(await readdir(path.join(home, "ark", "runtime", ".ownership"))).toHaveLength(2);
});
test("runtime lifecycle marks its own ledger inactive without accepting outside ledger paths", async () => {
  const { root, ledger } = await setup();
  const file = path.join(root, "session", "owned");
  await writeFile(file, "owned", { mode: 0o600 });
  const registration = await ledger.register({ ...owner, state: "active", files: [file] });
  await expect(ledger.setActivity(file, { state: "inactive" })).rejects.toThrow("ownership");
  await ledger.setActivity(registration, { state: "inactive" });
  const transaction = await ledger.prepareCleanup({
    connectionIds: [owner.connectionId],
    agent: "codex",
  });
  await transaction.commit();
  await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
});
test("cleanup rejects ledger entries tampered to point outside runtime and skips new symlinks", async () => {
  const { home, root, ledger } = await setup();
  const file = path.join(root, "session", "owned");
  const global = path.join(home, "native");
  await writeFile(file, "native");
  await writeFile(global, "native");
  await ledger.register({ ...owner, files: [file] });
  const entry = path.join(root, ".ownership", (await readdir(path.join(root, ".ownership")))[0]!);
  const record = JSON.parse(await readFile(entry, "utf8"));
  record.files[0].path = global;
  await writeFile(entry, JSON.stringify(record));
  const transaction = await ledger.prepareCleanup({
    connectionIds: [owner.connectionId],
    agent: "codex",
  });
  await transaction.commit();
  expect(await readFile(global, "utf8")).toBe("native");
  expect(await readFile(file, "utf8")).toBe("native");
  expect(transaction.warnings.join(" ")).toContain("unsafe");
  record.files[0].path = file;
  await writeFile(entry, JSON.stringify(record));
  await rm(file);
  await symlink(global, file);
  const skipped = await ledger.prepareCleanup({
    connectionIds: [owner.connectionId],
    agent: "codex",
  });
  await skipped.commit();
  expect(await readFile(global, "utf8")).toBe("native");
});
