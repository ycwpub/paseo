import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { App, Session, WebContents } from "electron";
import { expect, test, vi } from "vitest";
import {
  BrowserEgressSessions,
  deleteManagedBrowserProfilePartitions,
  localBrowserDaemonTarget,
} from "./browser-egress.js";

const clients = vi.hoisted(() => ({
  nextLease: undefined as (() => Promise<{ port: number; token: string }>) | undefined,
  instances: [] as Array<{
    connect: ReturnType<typeof vi.fn>;
    releaseBrowserProxyLease: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
  }>,
}));
vi.mock("@getpaseo/client", () => ({
  DaemonClient: class {
    connect = vi.fn(async () => {});
    getDaemonStatus = vi.fn(async () => ({ serverId: "server-1", pid: 123 }));
    openBrowserProxyLease = vi.fn(async () =>
      clients.nextLease ? clients.nextLease() : { port: 12345, token: "test-token" },
    );
    releaseBrowserProxyLease = vi.fn(async () => {});
    close = vi.fn();
    getConnectionState = () => ({ status: "connected" });
    subscribeConnectionStatus = vi.fn();
    constructor() {
      clients.instances.push(this);
    }
  },
}));

function isRequestCancelled(
  callback: (details: { url: string }, respond: (result: { cancel: boolean }) => void) => void,
  url: string,
): boolean {
  let cancel = false;
  callback({ url }, (result) => {
    cancel = result.cancel;
  });
  return cancel;
}

function harness(
  resolveLocalDaemon = async () => ({
    listen: "127.0.0.1:6767",
    serverId: "server-1",
    pid: 123,
  }),
) {
  const sessions = new Map<string, Session>();
  const gates = new Map<Session, (url: string) => boolean>();
  const egress = new BrowserEgressSessions({
    app: { on: vi.fn() } as unknown as App,
    resolveLocalDaemon: resolveLocalDaemon as never,
    fromPartition: vi.fn((partition, options) => {
      expect(options).toEqual({ cache: false });
      let session = sessions.get(partition);
      if (!session) {
        session = {
          webRequest: {
            onBeforeRequest: vi.fn((_filter, callback) => {
              gates.set(session!, (url) => isRequestCancelled(callback, url));
            }),
          },
          setCertificateVerifyProc: vi.fn(),
          setProxy: vi.fn(async () => {}),
          closeAllConnections: vi.fn(async () => {}),
        } as unknown as Session;
        sessions.set(partition, session);
      }
      return session;
    }),
  });
  return { egress, sessions, gates };
}

const owner = { id: 1, isDestroyed: () => false } as WebContents;
const identity = { serverId: "server-1", workspaceId: "workspace-1", browserId: "browser-1" };

test("browser egress can only acquire credentials from a local daemon endpoint", () => {
  expect(localBrowserDaemonTarget("0.0.0.0:6767")).toEqual({ url: "ws://127.0.0.1:6767/ws" });
  expect(localBrowserDaemonTarget("unix:///tmp/paseo.sock")).toEqual({
    url: "ws://localhost/ws",
    socketPath: "/tmp/paseo.sock",
  });
  expect(() => localBrowserDaemonTarget("example.com:6767")).toThrow(/local daemon/);
  expect(() => localBrowserDaemonTarget("ssh://example.com")).toThrow(/local daemon/);
});

test("managed named profiles isolate sessions while preserving the default partition hash", async () => {
  const { egress, sessions } = harness();
  try {
    const work = await egress.prepare(owner, {
      ...identity,
      partition: "persist:paseo-profile-work",
    });
    const personal = await egress.prepare(owner, {
      ...identity,
      browserId: "browser-2",
      partition: "persist:paseo-profile-personal",
    });
    expect(work).not.toBe(personal);
    expect(sessions.get(work)).not.toBe(sessions.get(personal));
    const defaultPartition = await egress.prepare(owner, { ...identity, browserId: "browser-3" });
    expect(defaultPartition).toBe(
      `persist:paseo-browser-managed-${createHash("sha256")
        .update(JSON.stringify([identity.serverId, identity.workspaceId]))
        .digest("hex")}`,
    );
    expect(
      await egress.prepare(owner, {
        ...identity,
        browserId: "browser-4",
        partition: "persist:paseo-browser",
      }),
    ).toBe(defaultPartition);
    for (const session of sessions.values()) {
      expect(session.setProxy).toHaveBeenCalledWith({
        mode: "fixed_servers",
        proxyRules: "http://127.0.0.1:12345",
        proxyBypassRules: "<-loopback>",
      });
    }
  } finally {
    egress.release(owner.id);
  }
});

test("profile selection and release target only that slug across managed routes", async () => {
  const { egress, sessions, gates } = harness();
  try {
    const work = await egress.prepare(owner, {
      ...identity,
      partition: "persist:paseo-profile-work",
    });
    const hostWork = await egress.prepare(owner, {
      ...identity,
      browserId: "host-work",
      partition: "persist:paseo-browser-host-0123456789abcdef-profile-work",
    });
    const personal = await egress.prepare(owner, {
      ...identity,
      browserId: "personal",
      partition: "persist:paseo-profile-personal",
    });
    const defaultPartition = await egress.prepare(owner, { ...identity, browserId: "default" });
    expect(egress.listSessions("work")).toEqual([sessions.get(work), sessions.get(hostWork)]);
    expect(egress.listSessions("default")).toEqual([sessions.get(defaultPartition)]);
    egress.releaseProfile("work");
    expect(egress.listSessions("work")).toEqual([]);
    expect(egress.canAttach(owner.id, work)).toBe(false);
    expect(gates.get(sessions.get(work)!)!("https://example.com")).toBe(true);
    expect(egress.canAttach(owner.id, personal)).toBe(true);
    expect(egress.canAttach(owner.id, defaultPartition)).toBe(true);
  } finally {
    egress.release(owner.id);
  }
});

test("moving a browser to another profile retires its previous ownership and validates registration partition", async () => {
  const { egress, sessions } = harness();
  try {
    const work = await egress.prepare(owner, {
      ...identity,
      partition: "persist:paseo-profile-work",
    });
    const otherOwner = { ...owner, id: 2 } as WebContents;
    await egress.prepare(otherOwner, { ...identity, partition: "persist:paseo-profile-work" });
    const personal = await egress.prepare(owner, {
      ...identity,
      partition: "persist:paseo-profile-personal",
    });
    expect(egress.canAttach(owner.id, work)).toBe(false);
    expect(egress.canAttach(otherOwner.id, work)).toBe(true);
    expect(egress.getRegisteredSession(owner.id, { ...identity, partition: work })).toBeNull();
    expect(egress.getRegisteredSession(owner.id, { ...identity, partition: personal })).toBe(
      sessions.get(personal),
    );
    expect(egress.getRegisteredSession(owner.id, { ...identity, serverId: "other" })).toBeNull();
    expect(egress.getRegisteredSession(owner.id, { ...identity, workspaceId: "other" })).toBeNull();
    egress.release(otherOwner.id);
  } finally {
    egress.release(owner.id);
  }
});

test("named profile gates stay closed until proxy setup and after connection failure", async () => {
  let resolve!: (value: { listen: string; serverId: string; pid: number }) => void;
  const pending = new Promise<{ listen: string; serverId: string; pid: number }>((done) => {
    resolve = done;
  });
  const { egress, sessions, gates } = harness(() => pending);
  const preparing = egress.prepare(owner, { ...identity, partition: "persist:paseo-profile-work" });
  const session = [...sessions.values()][0]!;
  expect(gates.get(session)!("https://example.com")).toBe(true);
  resolve({ listen: "127.0.0.1:6767", serverId: "server-1", pid: 123 });
  const partition = await preparing;
  expect(gates.get(session)!("https://example.com")).toBe(false);
  expect(gates.get(session)!("wss://example.com")).toBe(true);
  expect(egress.canAttach(999, partition)).toBe(false);
  egress.release(owner.id);
  expect(gates.get(session)!("https://example.com")).toBe(true);

  const failed = harness(async () => ({ listen: "127.0.0.1:6767", serverId: "remote", pid: 123 }));
  await expect(
    failed.egress.prepare(owner, {
      ...identity,
      partition: "persist:paseo-browser-host-0123456789abcdef-profile-work",
    }),
  ).rejects.toThrow(/egress is unavailable/);
  expect(failed.egress.listSessions()).toEqual([]);
  const failedSession = [...failed.sessions.values()][0]!;
  expect(failed.gates.get(failedSession)!("https://example.com")).toBe(true);
});

test("invalid profile partitions cannot become managed sessions", async () => {
  const { egress, sessions } = harness();
  for (const partition of ["persist:foreign", "", "persist:paseo-profile-../work"]) {
    await expect(egress.prepare(owner, { ...identity, partition })).rejects.toThrow(/profile/);
  }
  expect(sessions.size).toBe(0);
});

test("profile removal during lease acquisition never configures a retired session", async () => {
  const { egress, sessions } = harness();
  let finishLease!: (lease: { port: number; token: string }) => void;
  const lease = new Promise<{ port: number; token: string }>((resolve) => {
    finishLease = resolve;
  });
  clients.nextLease = () => lease;
  const previousCount = clients.instances.length;
  const preparing = egress.prepare(owner, { ...identity, partition: "persist:paseo-profile-work" });
  await vi.waitFor(() => expect(clients.instances.length).toBe(previousCount + 1));
  const client = clients.instances.at(-1)! as (typeof clients.instances)[number] & {
    openBrowserProxyLease: ReturnType<typeof vi.fn>;
  };
  await vi.waitFor(() => expect(client.openBrowserProxyLease).toHaveBeenCalled());
  clients.nextLease = undefined;
  egress.releaseProfile("work");
  finishLease({ port: 12345, token: "late-token" });
  await expect(preparing).rejects.toThrow(/egress is unavailable/);
  expect([...sessions.values()][0]!.setProxy).not.toHaveBeenCalled();
  expect(client.releaseBrowserProxyLease).toHaveBeenCalledWith("late-token");
});

test("persisted managed profile deletion selects exact directories and keeps other profiles", async () => {
  const userData = await mkdtemp(path.join(tmpdir(), "paseo-browser-profile-test-"));
  const hash = "a".repeat(64);
  const work = `paseo-browser-managed-${hash}-profile-work`;
  const survivors = [
    `paseo-browser-managed-${hash}`,
    `paseo-browser-managed-${hash}-profile-personal`,
    `paseo-browser-managed-${hash}-profile-work-other`,
    "paseo-browser-managed-invalid-profile-work",
    "paseo-profile-work",
    "foreign",
  ];
  try {
    await Promise.all(
      [work, ...survivors].map((name) =>
        mkdir(path.join(userData, "Partitions", name), { recursive: true }),
      ),
    );
    const { egress, sessions } = harness();
    expect(egress.listSessions("work", [work, ...survivors])).toEqual([
      sessions.get(`persist:${work}`),
    ]);
    expect(sessions.size).toBe(1);
    await deleteManagedBrowserProfilePartitions(userData, "work");
    expect((await readdir(path.join(userData, "Partitions"))).sort()).toEqual(survivors.sort());
    await expect(deleteManagedBrowserProfilePartitions(userData, "default")).rejects.toThrow();
    await expect(deleteManagedBrowserProfilePartitions(userData, "../work")).rejects.toThrow();
  } finally {
    await rm(userData, { recursive: true, force: true });
  }
});
