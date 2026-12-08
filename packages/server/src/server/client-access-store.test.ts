import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { ClientAccessStore } from "./client-access-store.js";
import * as privateFiles from "./private-files.js";

const temporaryDirectories: string[] = [];
const timers: ReturnType<typeof setInterval>[] = [];
const scheduledCallbacks: (() => void | Promise<void>)[] = [];
const periods: (number | undefined)[] = [];
const stores: ClientAccessStore[] = [];
let restoreIntervals = () => {};

beforeEach(() => {
  const set = global.setInterval;
  const observer = vi.spyOn(global, "setInterval").mockImplementation((callback, ms, ...args) => {
    const timer = set(callback, ms, ...args);
    timers.push(timer);
    scheduledCallbacks.push(() => callback(...args));
    periods.push(ms);
    return timer;
  });
  restoreIntervals = () => observer.mockRestore();
});

function createStore() {
  const directory = mkdtempSync(join(tmpdir(), "paseo-client-access-"));
  temporaryDirectories.push(directory);
  const logger = {
    child: vi.fn(() => logger),
    info: vi.fn(),
    warn: vi.fn(),
  };
  const store = new ClientAccessStore(logger as never, join(directory, "client-access.json"));
  stores.push(store);
  return {
    filePath: join(directory, "client-access.json"),
    store,
  };
}

afterEach(() => {
  for (const store of stores.splice(0)) {
    (store as ClientAccessStore & { dispose?: () => void }).dispose?.();
  }
  // Explicit fixture cleanup also handles RED owners with no dispose implementation.
  for (const timer of timers.splice(0)) clearInterval(timer);
  scheduledCallbacks.splice(0);
  periods.splice(0);
  restoreIntervals();
  vi.restoreAllMocks();
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("ClientAccessStore", () => {
  test("persists approved clients across daemon restarts", async () => {
    const { filePath, store } = createStore();
    await store.approve(
      {
        clientId: "client-1",
        clientName: "Alice's Pixel",
        clientHostname: "alice-pixel",
        clientType: "mobile",
        appVersion: "1.2.3",
        remoteAddress: null,
        remotePort: null,
        transport: "relay",
        peer: "external",
        requestedAt: "2026-07-30T00:00:00.000Z",
      },
      "2026-07-30T00:01:00.000Z",
    );

    const logger = {
      child: vi.fn(() => logger),
      info: vi.fn(),
      warn: vi.fn(),
    };
    const reloaded = new ClientAccessStore(logger as never, filePath);
    stores.push(reloaded);

    expect(await reloaded.isApproved("client-1")).toBe(true);
    expect(await reloaded.listApproved()).toEqual([
      {
        clientId: "client-1",
        clientName: "Alice's Pixel",
        clientHostname: "alice-pixel",
        clientType: "mobile",
        appVersion: "1.2.3",
        remoteAddress: null,
        remotePort: null,
        transport: "relay",
        peer: "external",
        requestedAt: "2026-07-30T00:00:00.000Z",
        approvedAt: "2026-07-30T00:01:00.000Z",
        lastConnectedAt: null,
        paused: false,
      },
    ]);
  });

  test("persists the latest connection time, paused state, and deletion", async () => {
    const { filePath, store } = createStore();
    await store.approve({
      clientId: "client-2",
      clientName: "Paseo Desktop · workstation",
      clientHostname: "workstation",
      clientType: "browser",
      appVersion: null,
      transport: "direct",
      peer: "external",
      requestedAt: "2026-07-30T00:00:00.000Z",
    });

    expect(await store.isApproved("client-2")).toBe(true);
    expect(
      (await store.markConnected("client-2", "2026-07-30T00:02:00.000Z"))?.lastConnectedAt,
    ).toBe("2026-07-30T00:02:00.000Z");
    expect((await store.setPaused("client-2", true))?.paused).toBe(true);
    expect(await store.isApproved("client-2")).toBe(false);
    expect(await store.isPaused("client-2")).toBe(true);

    const logger = {
      child: vi.fn(() => logger),
      info: vi.fn(),
      warn: vi.fn(),
    };
    const reloaded = new ClientAccessStore(logger as never, filePath);
    stores.push(reloaded);
    expect(await reloaded.isPaused("client-2")).toBe(true);
    expect((await reloaded.get("client-2"))?.clientName).toBe("Paseo Desktop · workstation");
    expect((await reloaded.get("client-2"))?.clientHostname).toBe("workstation");
    expect((await reloaded.get("client-2"))?.lastConnectedAt).toBe("2026-07-30T00:02:00.000Z");
    expect(await reloaded.delete("client-2")).toBe(true);
    expect(await reloaded.get("client-2")).toBeNull();
  });

  test("persists connection history with start, end, and manual deletion", async () => {
    const { filePath, store } = createStore();
    const connectedAt = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const disconnectedAt = new Date().toISOString();
    const historyId = await store.startConnection(
      {
        clientId: "client-history",
        clientName: "Paseo Desktop",
        clientHostname: "macbook",
        clientType: "mobile",
        appVersion: "0.2.0",
        remoteAddress: "10.0.0.5",
        remotePort: 54321,
        transport: "direct",
        peer: "external",
      },
      connectedAt,
    );
    expect(await store.endConnection(historyId, disconnectedAt)).toBe(true);

    const logger = {
      child: vi.fn(() => logger),
      info: vi.fn(),
      warn: vi.fn(),
    };
    const reloaded = new ClientAccessStore(logger as never, filePath);
    stores.push(reloaded);
    expect(await reloaded.listHistory()).toEqual([
      expect.objectContaining({
        id: historyId,
        clientId: "client-history",
        clientHostname: "macbook",
        connectedAt,
        disconnectedAt,
      }),
    ]);
    expect(await reloaded.deleteHistory(historyId)).toBe(true);
    expect(await reloaded.listHistory()).toEqual([]);
  });

  test("waits for persisted approval readiness before serving reads and mutations", async () => {
    const { filePath, store } = createStore();
    await store.approve(clientRecord);
    const logger = { child: () => logger, info: vi.fn(), warn: vi.fn() };
    const reloaded = new ClientAccessStore(logger as never, filePath);
    const approval = reloaded.isApproved(clientRecord.clientId);
    const pause = reloaded.setPaused(clientRecord.clientId, true);
    expect(await approval).toBe(true);
    expect((await pause)?.paused).toBe(true);
    expect(await reloaded.isApproved(clientRecord.clientId)).toBe(false);
  });

  test("serializes durable writes and does not resolve approval before persistence", async () => {
    const { filePath, store } = createStore();
    const write = privateFiles.writePrivateFileAtomic;
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writes = vi
      .spyOn(privateFiles, "writePrivateFileAtomic")
      .mockImplementationOnce(async (...args) => {
        await blocked;
        await write(...args);
      });
    let approved = false;
    const approval = store.approve(clientRecord).then(() => {
      approved = true;
      return undefined;
    });
    const pause = store.setPaused(clientRecord.clientId, true);
    const deletion = store.delete(clientRecord.clientId);
    await vi.waitFor(() => expect(writes).toHaveBeenCalledTimes(1));
    expect(approved).toBe(false);
    release();
    await Promise.all([approval, pause, deletion]);
    expect(writes).toHaveBeenCalledTimes(3);
    expect(await store.get(clientRecord.clientId)).toBeNull();
    expect(JSON.parse(await readFile(filePath, "utf8")).approvedClients).toEqual([]);
  });

  test("rejects failed persistence and restores the committed approval state", async () => {
    const { store } = createStore();
    await store.approve(clientRecord);
    vi.spyOn(privateFiles, "writePrivateFileAtomic").mockRejectedValueOnce(new Error("disk full"));
    await expect(store.setPaused(clientRecord.clientId, true)).rejects.toThrow("disk full");
    expect(await store.isApproved(clientRecord.clientId)).toBe(true);
    expect(await store.delete(clientRecord.clientId)).toBe(true);
  });

  test("keeps failed startup reads fail-closed for every subsequent operation", async () => {
    const { store, filePath } = createStore();
    await store.listApproved();
    await writeFile(filePath, "invalid json");
    const logger = { child: () => logger, info: vi.fn(), warn: vi.fn() };
    const reloaded = new ClientAccessStore(logger as never, filePath);
    await expect(reloaded.isApproved(clientRecord.clientId)).rejects.toThrow();
    await expect(reloaded.listApproved()).rejects.toThrow();
    await expect(reloaded.approve(clientRecord)).rejects.toThrow();
  });

  test("persists an initially paused implicit client with no intermediate approval", async () => {
    const { store, filePath } = createStore();
    const writes = vi.spyOn(privateFiles, "writePrivateFileAtomic");
    await store.approve(clientRecord, undefined, true);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(JSON.parse(await readFile(filePath, "utf8")).approvedClients[0].paused).toBe(true);
    expect(await store.isApproved(clientRecord.clientId)).toBe(false);
  });

  test("loads live history as disconnected and prunes expired history durably", async () => {
    const { store, filePath } = createStore();
    await store.listApproved();
    const record = {
      ...clientRecord,
      id: "history-live",
      connectedAt: new Date().toISOString(),
      disconnectedAt: null,
    };
    await writeFile(filePath, JSON.stringify({ approvedClients: [], history: [record] }));
    const logger = { child: () => logger, info: vi.fn(), warn: vi.fn() };
    const reloaded = new ClientAccessStore(logger as never, filePath);
    expect((await reloaded.listHistory())[0]?.disconnectedAt).not.toBeNull();
    const historyId = await store.startConnection(clientRecord, "2000-01-01T00:00:00.000Z");
    await store.endConnection(historyId, "2000-01-02T00:00:00.000Z");
    expect(await store.listHistory()).toEqual([]);
    expect(JSON.parse(await readFile(filePath, "utf8")).history).toEqual([]);
  });

  test("dispose synchronously destroys its real timer, is idempotent, and blocks stale writes", async () => {
    const { filePath, store } = createStore();
    expect(periods).toEqual([3600000]);
    const at = new Date().toISOString();
    const id = await store.startConnection(
      {
        clientId: "disposed-history",
        clientName: null,
        clientHostname: null,
        clientType: "cli",
        appVersion: null,
        remoteAddress: null,
        remotePort: null,
        transport: "direct",
        peer: "loopback",
      },
      at,
    );
    await store.endConnection(id, at);
    const before = readFileSync(filePath);
    const timer = timers[timers.length - 1];
    const clear = vi.spyOn(global, "clearInterval");
    let clock: ReturnType<typeof vi.spyOn> | undefined;
    try {
      expect(store.dispose).toBeTypeOf("function");
      store.dispose();
      store.dispose();
      expect(clear.mock.calls.filter(([handle]) => handle === timer)).toHaveLength(1);
      expect((timer as unknown as { _destroyed: boolean })._destroyed).toBe(true);
      clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 86400000);
      await scheduledCallbacks[0]();
      const after = readFileSync(filePath);
      console.log(
        JSON.stringify({
          event: "resource-store-dispose",
          pid: process.pid,
          timer: Number(timer),
          destroyed: (timer as unknown as { _destroyed: boolean })._destroyed,
          callbackMode: "actual retained callback +31d Date.now, not wall-clock",
          physicalHistory: {
            path: filePath,
            beforeBase64: before.toString("base64"),
            afterBase64: after.toString("base64"),
          },
        }),
      );
      expect(after).toEqual(before);
      // Manual public queries still keep their original retention semantics.
      expect(await store.listHistory()).toEqual([]);
      expect(JSON.parse(readFileSync(filePath, "utf8")).history).toEqual([]);
    } finally {
      clock?.mockRestore();
      clear.mockRestore();
    }
  });

  test("scheduled pruning retains 30 days and public connection cleanup works after dispose", async () => {
    const { filePath, store } = createStore();
    expect(periods).toEqual([3600000]);
    const callback = scheduledCallbacks[0];
    const now = Date.now();
    const record = {
      clientId: "normal-history",
      clientName: null,
      clientHostname: null,
      clientType: "cli" as const,
      appVersion: null,
      remoteAddress: null,
      remotePort: null,
      transport: "direct" as const,
      peer: "loopback" as const,
    };
    const old = await store.startConnection(record, new Date(now).toISOString());
    await store.endConnection(old, new Date(now).toISOString());
    const active = await store.startConnection(record);
    let clock: ReturnType<typeof vi.spyOn> | undefined;
    try {
      clock = vi.spyOn(Date, "now").mockReturnValue(now + 30 * 86400000);
      await callback();
      expect(JSON.parse(readFileSync(filePath, "utf8")).history).toHaveLength(2);
      clock.mockReturnValue(now + 31 * 86400000);
      await callback();
      expect(
        JSON.parse(readFileSync(filePath, "utf8")).history.map((x: { id: string }) => x.id),
      ).toEqual([active]);
      clock.mockRestore();
      clock = undefined;
      expect(store.dispose).toBeTypeOf("function");
      store.dispose();
      expect(await store.endConnection(active)).toBe(true);
      expect(await store.endConnection(active)).toBe(false);
      expect(JSON.parse(readFileSync(filePath, "utf8")).history[0].disconnectedAt).toBeTypeOf(
        "string",
      );
      expect(await store.deleteHistory(active)).toBe(true);
      expect(await store.listHistory()).toEqual([]);
      await store.approve({ ...record, requestedAt: new Date().toISOString() });
      expect(await store.markConnected(record.clientId)).not.toBeNull();
      expect(await store.listApproved()).toHaveLength(1);
      expect(await store.delete(record.clientId)).toBe(true);
    } finally {
      clock?.mockRestore();
    }
  });
});

const clientRecord = {
  clientId: "client-async",
  clientName: "Async client",
  clientType: "browser" as const,
  appVersion: null,
  remoteAddress: null,
  remotePort: null,
  clientHostname: null,
  transport: "direct" as const,
  peer: "external" as const,
  requestedAt: "2026-12-06T00:00:00.000Z",
};
