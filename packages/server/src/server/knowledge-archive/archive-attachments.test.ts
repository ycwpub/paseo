import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as fs from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { publishArtifact } from "./archive-artifacts.js";
import { KnowledgeArchiveService } from "./archive-service.js";
import { access, entry, fixture, ingestion } from "./test-support.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, open: vi.fn(actual.open), readFile: vi.fn(actual.readFile) };
});

const actual = await vi.importActual<typeof fs>("node:fs/promises");
const limit = 32 * 1024 * 1024;
const homes: Awaited<ReturnType<typeof fixture>>[] = [];
const watched = new Set<string>();
const reads: number[] = [];
const handles: fs.FileHandle[] = [];
let forbidUnbounded = false;
let changeBeforeOpen: (() => Promise<void>) | undefined;
let changeAfterRead: (() => Promise<void>) | undefined;

beforeEach(() => {
  watched.clear();
  reads.length = 0;
  forbidUnbounded = false;
  changeBeforeOpen = undefined;
  changeAfterRead = undefined;
  vi.mocked(fs.readFile).mockImplementation((...args) => {
    if (watched.has(String(args[0]))) {
      reads.push(Infinity);
      if (forbidUnbounded) return Promise.reject(new Error("Unbounded attachment read attempted"));
    }
    return actual.readFile(...args);
  });
  vi.mocked(fs.open).mockImplementation(async (...args) => {
    if (watched.has(String(args[0]))) {
      const change = changeBeforeOpen;
      changeBeforeOpen = undefined;
      await change?.();
    }
    const handle = await actual.open(...args);
    if (!watched.has(String(args[0]))) return handle;
    handles.push(handle);
    return new Proxy(handle, {
      get(target, property) {
        if (property === "read")
          return async (buffer: Buffer, offset: number, length: number, position: number) => {
            reads.push(length);
            const result = await target.read(buffer, offset, length, position);
            const change = changeAfterRead;
            changeAfterRead = undefined;
            await change?.();
            return result;
          };
        if (property === "readFile")
          return (...readArgs: Parameters<typeof handle.readFile>) => {
            reads.push(Infinity);
            if (forbidUnbounded)
              return Promise.reject(new Error("Unbounded attachment read attempted"));
            return target.readFile(...readArgs);
          };
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const f of homes.splice(0)) {
    f.database.close();
    await actual.rm(f.home, { recursive: true, force: true });
  }
  for (const handle of handles.splice(0)) expect(handle.fd).toBe(-1);
});

async function setup() {
  const f = await fixture();
  homes.push(f);
  return f;
}

async function sparse(file: string, size: number) {
  const handle = await actual.open(file, "w");
  try {
    await handle.truncate(size);
  } finally {
    await handle.close();
  }
}

async function contents(directory: string) {
  return actual.readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
}

async function expectUnpublished(f: Awaited<ReturnType<typeof fixture>>) {
  expect(await contents(path.join(f.root, "objects"))).toEqual([]);
  expect(await contents(path.join(f.root, "staging"))).toEqual([]);
  expect(f.service.getSource(access, "source-1")).toMatchObject({ cursor: null, revision: 1 });
  for (const table of ["records", "versions", "receipts"])
    expect(f.database.read((sql) => sql.all(`SELECT * FROM knowledge_archive_${table}`))).toEqual(
      [],
    );
}

function publication(f: Awaited<ReturnType<typeof fixture>>, file: string) {
  return publishArtifact({
    root: f.root,
    record: { ...entry, sourceId: "source-1", revision: 1, locked: false, attachments: [] },
    attachments: [{ name: "note", path: file }],
    fault: () => {},
  });
}

test.each([limit + 1, 1024 ** 4])(
  "ingest rejects a %i-byte sparse attachment before content allocation",
  async (size) => {
    const f = await setup();
    const file = path.join(f.home, "oversized");
    await sparse(file, size);
    watched.add(file);
    forbidUnbounded = true;
    const alloc = vi.spyOn(Buffer, "alloc");
    const unsafe = vi.spyOn(Buffer, "allocUnsafe");
    await expect(
      f.service.ingest(access, { ...ingestion, attachments: [{ name: "note", path: file }] }),
    ).rejects.toThrow("32 MiB");
    expect(reads).toEqual([]);
    expect([...alloc.mock.calls, ...unsafe.mock.calls].every(([bytes]) => bytes < limit)).toBe(
      true,
    );
    await expectUnpublished(f);
  },
);

test("publication independently rejects an oversized sparse attachment before content allocation", async () => {
  const f = await setup();
  const file = path.join(f.home, "oversized");
  await sparse(file, 1024 ** 4);
  watched.add(file);
  forbidUnbounded = true;
  const alloc = vi.spyOn(Buffer, "alloc");
  const unsafe = vi.spyOn(Buffer, "allocUnsafe");
  await expect(publication(f, file)).rejects.toThrow("32 MiB");
  expect(reads).toEqual([]);
  expect([...alloc.mock.calls, ...unsafe.mock.calls].every(([size]) => size < limit)).toBe(true);
  await expectUnpublished(f);
});

test.each(["symlink", "directory", "fifo"])(
  "ingest refuses a %s without reading it",
  async (kind) => {
    const f = await setup();
    const file = path.join(f.home, "input");
    const target = path.join(f.home, "target");
    await actual.writeFile(target, "original bytes");
    if (kind === "symlink") await actual.symlink(target, file);
    else if (kind === "directory") await actual.mkdir(file);
    else execFileSync("mkfifo", [file]);
    watched.add(file);
    forbidUnbounded = true;
    await expect(
      f.service.ingest(access, { ...ingestion, attachments: [{ name: "note", path: file }] }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(reads).toEqual([]);
    await expectUnpublished(f);
  },
);

async function changeFile(file: string, change: string) {
  if (change === "grow") return actual.truncate(file, limit + 1);
  if (change === "truncate") return actual.truncate(file, 0);
  if (change === "rewrite") return actual.writeFile(file, "modified bytes");
  const replacement = `${file}.replacement`;
  await actual.writeFile(replacement, "original bytes");
  if (change === "replace") return actual.rename(replacement, file);
  await actual.rm(file);
  await actual.symlink(replacement, file);
}

test.each(["grow", "replace", "symlink"])(
  "replacement between lstat and open is rejected before allocation: %s",
  async (change) => {
    const f = await setup();
    const file = path.join(f.home, "input");
    await actual.writeFile(file, "original bytes");
    watched.add(file);
    changeBeforeOpen = () => changeFile(file, change);
    const alloc = vi.spyOn(Buffer, "alloc");
    await expect(publication(f, file)).rejects.toMatchObject({ code: "conflict" });
    expect(reads).toEqual([]);
    expect(alloc.mock.calls).not.toContainEqual([Buffer.byteLength("original bytes")]);
    await expectUnpublished(f);
  },
);

test.each(["grow", "truncate", "rewrite", "replace", "symlink"])(
  "attachment changed during a bounded read is rejected: %s",
  async (change) => {
    const f = await setup();
    const file = path.join(f.home, "input");
    await actual.writeFile(file, "original bytes");
    watched.add(file);
    changeAfterRead = () => changeFile(file, change);
    await expect(publication(f, file)).rejects.toMatchObject({ code: "conflict" });
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((length) => length <= 64 * 1024)).toBe(true);
    await expectUnpublished(f);
  },
);

test.each(["grow", "rewrite", "replace", "symlink"])(
  "attachment changed between hashing and publication leaves no object or cursor: %s",
  async (change) => {
    const f = await setup();
    const file = path.join(f.home, "input");
    await actual.writeFile(file, "original bytes");
    const service = new KnowledgeArchiveService({
      database: f.database,
      root: f.root,
      fault: async (phase) => {
        if (phase === "body-written") await changeFile(file, change);
      },
    });
    await expect(
      service.ingest(access, { ...ingestion, attachments: [{ name: "note", path: file }] }),
    ).rejects.toMatchObject({ code: "conflict" });
    await expectUnpublished(f);
  },
);

test.each([0, limit])(
  "accepts an unchanged %i-byte attachment with bounded reads",
  async (size) => {
    const f = await setup();
    const file = path.join(f.home, "input");
    await sparse(file, size);
    watched.add(file);
    await f.service.ingest(access, { ...ingestion, attachments: [{ name: "note", path: file }] });
    const record = await f.service.read(access, { sourceId: "source-1", entryId: entry.id });
    expect(record.attachments[0]?.size).toBe(size);
    expect(f.service.getSource(access, "source-1").cursor).toBe("c1");
    expect(reads.every((length) => length <= 64 * 1024)).toBe(true);
  },
);

test("attachment replay still seals bytes rather than mutable file timestamps", async () => {
  const f = await setup();
  const file = path.join(f.home, "input");
  await actual.writeFile(file, "original bytes");
  const input = { ...ingestion, attachments: [{ name: "note", path: file }] };
  await f.service.ingest(access, input);
  await actual.utimes(file, new Date(0), new Date(0));
  await f.service.ingest(access, input);
  expect(f.service.getSource(access, "source-1").cursor).toBe("c1");
  expect(f.service.catalog.listRecords(access).items[0]?.revision).toBe(1);
});

function storedOperation(
  f: Awaited<ReturnType<typeof fixture>>,
  file: string,
  operation: string,
): Promise<unknown> {
  if (operation === "read")
    return f.service.readAttachment(access, {
      sourceId: "source-1",
      entryId: entry.id,
      name: "note",
    });
  if (operation === "correct")
    return f.service.correct(access, {
      sourceId: "source-1",
      entryId: entry.id,
      expectedRevision: 1,
      entry,
      locked: true,
    });
  return publication(f, file);
}

test.each([
  ["oversized", "read"],
  ["oversized", "correct"],
  ["oversized", "retry"],
  ["symlink", "read"],
  ["symlink", "correct"],
  ["symlink", "retry"],
  ["changed", "read"],
  ["changed", "correct"],
  ["changed", "retry"],
])("%s stored artifact attachment is rejected: %s", async (failure, operation) => {
  const f = await setup();
  const file = path.join(f.home, "input");
  await actual.writeFile(file, "original bytes");
  const published = await publication(f, file);
  await f.service.ingest(access, { ...ingestion, attachments: [{ name: "note", path: file }] });
  const stored = path.join(f.root, "objects", published.artifact, "attachment-0");
  if (failure === "oversized") await actual.truncate(stored, 1024 ** 4);
  else if (failure === "symlink") {
    await actual.rm(stored);
    await actual.symlink(file, stored);
  } else changeAfterRead = () => actual.writeFile(stored, "modified bytes");
  watched.add(stored);
  forbidUnbounded = true;
  const before = f.service.getSource(access, "source-1");
  await expect(storedOperation(f, file, operation)).rejects.toMatchObject({ code: "conflict" });
  if (failure === "changed") expect(reads.length).toBeGreaterThan(0);
  else expect(reads).toEqual([]);
  expect(reads.every((length) => length <= 64 * 1024)).toBe(true);
  expect(f.service.getSource(access, "source-1")).toEqual(before);
  expect(f.service.catalog.listRecords(access).items[0]?.revision).toBe(1);
  expect(await contents(path.join(f.root, "objects"))).toEqual([published.artifact]);
  expect(await contents(path.join(f.root, "staging"))).toEqual([]);
});
