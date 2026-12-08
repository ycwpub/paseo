import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { ClientAccessStore } from "./client-access-store.js";

const temporaryDirectories: string[] = [];
const timers: ReturnType<typeof setInterval>[] = [];
const scheduledCallbacks: (() => void)[] = [];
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
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("ClientAccessStore", () => {
  test("persists approved clients across daemon restarts", () => {
    const { filePath, store } = createStore();
    store.approve(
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

    expect(reloaded.isApproved("client-1")).toBe(true);
    expect(reloaded.listApproved()).toEqual([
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

  test("persists the latest connection time, paused state, and deletion", () => {
    const { filePath, store } = createStore();
    store.approve({
      clientId: "client-2",
      clientName: "Paseo Desktop · workstation",
      clientHostname: "workstation",
      clientType: "browser",
      appVersion: null,
      transport: "direct",
      peer: "external",
      requestedAt: "2026-07-30T00:00:00.000Z",
    });

    expect(store.isApproved("client-2")).toBe(true);
    expect(store.markConnected("client-2", "2026-07-30T00:02:00.000Z")?.lastConnectedAt).toBe(
      "2026-07-30T00:02:00.000Z",
    );
    expect(store.setPaused("client-2", true)?.paused).toBe(true);
    expect(store.isApproved("client-2")).toBe(false);
    expect(store.isPaused("client-2")).toBe(true);

    const logger = {
      child: vi.fn(() => logger),
      info: vi.fn(),
      warn: vi.fn(),
    };
    const reloaded = new ClientAccessStore(logger as never, filePath);
    stores.push(reloaded);
    expect(reloaded.isPaused("client-2")).toBe(true);
    expect(reloaded.get("client-2")?.clientName).toBe("Paseo Desktop · workstation");
    expect(reloaded.get("client-2")?.clientHostname).toBe("workstation");
    expect(reloaded.get("client-2")?.lastConnectedAt).toBe("2026-07-30T00:02:00.000Z");
    expect(reloaded.delete("client-2")).toBe(true);
    expect(reloaded.get("client-2")).toBeNull();
  });

  test("persists connection history with start, end, and manual deletion", () => {
    const { filePath, store } = createStore();
    const connectedAt = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const disconnectedAt = new Date().toISOString();
    const historyId = store.startConnection(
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
    expect(store.endConnection(historyId, disconnectedAt)).toBe(true);

    const logger = {
      child: vi.fn(() => logger),
      info: vi.fn(),
      warn: vi.fn(),
    };
    const reloaded = new ClientAccessStore(logger as never, filePath);
    stores.push(reloaded);
    expect(reloaded.listHistory()).toEqual([
      expect.objectContaining({
        id: historyId,
        clientId: "client-history",
        clientHostname: "macbook",
        connectedAt,
        disconnectedAt,
      }),
    ]);
    expect(reloaded.deleteHistory(historyId)).toBe(true);
    expect(reloaded.listHistory()).toEqual([]);
  });

  test("dispose synchronously destroys its real timer, is idempotent, and blocks stale writes", () => {
    const { filePath, store } = createStore();
    expect(periods).toEqual([3600000]);
    const at = new Date().toISOString();
    const id = store.startConnection(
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
    store.endConnection(id, at);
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
      scheduledCallbacks[0]();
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
      expect(store.listHistory()).toEqual([]);
      expect(JSON.parse(readFileSync(filePath, "utf8")).history).toEqual([]);
    } finally {
      clock?.mockRestore();
      clear.mockRestore();
    }
  });

  test("scheduled pruning retains 30 days and public connection cleanup works after dispose", () => {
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
    const old = store.startConnection(record, new Date(now).toISOString());
    store.endConnection(old, new Date(now).toISOString());
    const active = store.startConnection(record);
    let clock: ReturnType<typeof vi.spyOn> | undefined;
    try {
      clock = vi.spyOn(Date, "now").mockReturnValue(now + 30 * 86400000);
      callback();
      expect(JSON.parse(readFileSync(filePath, "utf8")).history).toHaveLength(2);
      clock.mockReturnValue(now + 31 * 86400000);
      callback();
      expect(
        JSON.parse(readFileSync(filePath, "utf8")).history.map((x: { id: string }) => x.id),
      ).toEqual([active]);
      clock.mockRestore();
      clock = undefined;
      expect(store.dispose).toBeTypeOf("function");
      store.dispose();
      expect(store.endConnection(active)).toBe(true);
      expect(store.endConnection(active)).toBe(false);
      expect(JSON.parse(readFileSync(filePath, "utf8")).history[0].disconnectedAt).toBeTypeOf(
        "string",
      );
      expect(store.deleteHistory(active)).toBe(true);
      expect(store.listHistory()).toEqual([]);
      store.approve({ ...record, requestedAt: new Date().toISOString() });
      expect(store.markConnected(record.clientId)).not.toBeNull();
      expect(store.listApproved()).toHaveLength(1);
      expect(store.delete(record.clientId)).toBe(true);
    } finally {
      clock?.mockRestore();
    }
  });
});
