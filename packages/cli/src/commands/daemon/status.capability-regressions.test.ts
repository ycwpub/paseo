import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import type { DaemonGetStatusResponse } from "@getpaseo/protocol/messages";
import { DaemonConnectionError } from "@getpaseo/client/internal/daemon-client-core";
import { afterEach, expect, test } from "vitest";
import { render } from "../../output/render.js";
import { resolveCliVersion } from "../../version.js";
import {
  runStatusCommand,
  daemonStatusCommand,
  selectRelayStatus,
  type StatusObservationDependencies,
} from "./status.js";

const homes: string[] = [];

test("status command action forwards the selected local home and JSON option", async () => {
  const targets: unknown[] = [];
  await daemonStatusCommand(async (options) => {
    targets.push({ target: options.daemonTarget, json: options.json });
    return {
      type: "single",
      data: {},
      schema: { idField: () => "daemon", columns: [], renderHuman: () => "" },
    };
  })
    .exitOverride()
    .parseAsync(["--home", "/fixture/status", "--json"], { from: "user" });
  expect(targets).toEqual([{ target: { kind: "instance", home: "/fixture/status" }, json: true }]);
});

async function statusHome(): Promise<string> {
  const home = await mkdtemp(path.join(os.tmpdir(), "paseo-status-observation-"));
  homes.push(home);
  await writeFile(path.join(home, "config.json"), JSON.stringify({ version: 1 }));
  return home;
}

function observationFixture(relay: DaemonGetStatusResponse["payload"]["relay"]) {
  const instance = {
    pid: 123,
    startedAt: "2026-12-06T00:00:00.000Z",
    hostname: "fixture",
    uid: 1,
    listen: "localhost:6779",
    serverId: "fixture-server",
  };
  const status: DaemonGetStatusResponse["payload"] = {
    requestId: "status",
    serverId: "fixture-server",
    version: "daemon-version",
    pid: 456,
    nodePath: "/daemon/node",
    listen: instance.listen,
    providers: [],
    relay,
    terminalsUnavailable: "terminal worker version mismatch",
    terminalCleanupUnconfirmed: [{ pid: 789, role: "shell", reason: "timeout", detail: "held" }],
  };
  const connections: Parameters<StatusObservationDependencies["connectToDaemon"]>[0][] = [];
  let closed = 0;
  const dependencies: StatusObservationDependencies = {
    readDaemonInstance: async () => instance,
    connectToDaemon: async (options) => {
      connections.push(options);
      return {
        getDaemonStatus: async () => status,
        getLastServerInfoMessage: () => null,
        isConnected: true,
        close: async () => {
          closed += 1;
        },
      };
    },
  };
  return { dependencies, instance, status, connections, closed: () => closed };
}

afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

test("stopped local status exposes the running CLI identity in human and JSON output", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "paseo-status-diagnostics-"));
  homes.push(home);
  await writeFile(path.join(home, "config.json"), JSON.stringify({ version: 1 }));
  const result = await runStatusCommand(
    { daemonTarget: { kind: "instance", home } },
    new Command(),
  );

  expect(result.data).toMatchObject({
    cliNode: process.execPath,
    cliVersion: resolveCliVersion(),
    localDaemon: "stopped",
    connectedDaemon: "not_probed",
  });
  expect(render(result, { noColor: true })).toContain(`cliNode: ${process.execPath}`);
  expect(JSON.parse(render(result, { format: "json" })).cliVersion).toBe(resolveCliVersion());
});

test("stopped status summarizes persisted relay without claiming a live observation", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "paseo-status-relay-"));
  homes.push(home);
  await writeFile(
    path.join(home, "config.json"),
    JSON.stringify({
      version: 1,
      daemon: {
        relay: { enabled: true, endpoints: [{ endpoint: "relay.test:443", useTls: true }] },
      },
    }),
  );
  const result = await runStatusCommand(
    { daemonTarget: { kind: "instance", home } },
    new Command(),
  );
  expect(result.data).toMatchObject({
    relayStatus: "wss://relay.test:443",
    connectedDaemon: "not_probed",
  });
  expect(result.data).not.toHaveProperty("relay");
  expect(result.data).not.toHaveProperty("daemonNode");
});

test.each([
  [{ enabled: false, endpoint: "unused:443", useTls: true }, "disabled"],
  [{ enabled: true }, "LAN Relay enabled"],
  [{ enabled: true, endpoint: "internal:443", useTls: true }, "wss://internal:443"],
  [
    { enabled: true, endpoint: "internal:80", useTls: false, publicUseTls: true },
    "ws://internal:80",
  ],
  [
    {
      enabled: true,
      endpoint: "internal:443",
      useTls: true,
      publicEndpoint: "public:80",
      publicUseTls: false,
    },
    "ws://public:80",
  ],
  [
    { enabled: true, endpoint: "internal:80", publicEndpoint: "public:443", publicUseTls: true },
    "wss://public:443",
  ],
] as const)("relay summary uses TLS for the selected endpoint: %j", (persisted, expected) => {
  expect(selectRelayStatus({ persisted })).toBe(expected);
});

test("reachable status prefers observed relay while preserving its full runtime object", async () => {
  const home = await statusHome();
  const relay = {
    enabled: true,
    endpoints: [{ endpoint: "observed.test:443", useTls: true }],
    pairingBaseUrls: [],
    endpoint: "observed.test:443",
    useTls: true,
    local: { enabled: true, listen: "localhost:8787", runtime: null },
  };
  const fixture = observationFixture(relay);
  const result = await runStatusCommand(
    { daemonTarget: { kind: "instance", home } },
    new Command(),
    fixture.dependencies,
  );
  expect(result.data).toMatchObject({
    relayStatus: "wss://observed.test:443",
    cliNode: process.execPath,
    cliVersion: resolveCliVersion(),
    daemonNode: "/daemon/node",
    daemonVersion: "daemon-version",
    workerPid: 456,
    connectedDaemon: "reachable",
    localDaemon: "running",
    terminals: fixture.status.terminalsUnavailable,
    terminalCleanupUnconfirmed: fixture.status.terminalCleanupUnconfirmed,
  });
  expect(result.data.relay).toBe(relay);
  expect(fixture.connections).toEqual([
    { target: { kind: "instance", home }, instance: fixture.instance, timeout: 1500 },
  ]);
  expect(fixture.closed()).toBe(1);
});

test.each([null, undefined])(
  "missing observed relay (%s) retains only the persisted summary",
  async (relay) => {
    const home = await statusHome();
    const fixture = observationFixture(relay);
    const result = await runStatusCommand(
      { daemonTarget: { kind: "instance", home } },
      new Command(),
      fixture.dependencies,
    );
    expect(result.data.relayStatus).toBe("disabled");
    expect(result.data.relay).toBe(relay);
    expect(result.data.connectedDaemon).toBe("reachable");
  },
);

test("an observed disabled relay wins over an enabled persisted relay", async () => {
  const home = await statusHome();
  await writeFile(
    path.join(home, "config.json"),
    JSON.stringify({
      version: 1,
      daemon: {
        relay: { enabled: true, endpoints: [{ endpoint: "persisted:443", useTls: true }] },
      },
    }),
  );
  const fixture = observationFixture({ enabled: false, endpoints: [], pairingBaseUrls: [] });
  const result = await runStatusCommand(
    { daemonTarget: { kind: "instance", home } },
    new Command(),
    fixture.dependencies,
  );
  expect(result.data.relayStatus).toBe("disabled");
  expect(result.data.relay).toBe(fixture.status.relay);
});

test("explicit endpoints expose CLI identity without leaking local instance or persisted config", async () => {
  const fixture = observationFixture({ enabled: true, endpoints: [], pairingBaseUrls: [] });
  fixture.dependencies.readDaemonInstance = async () => {
    throw new Error("Unexpected local read");
  };
  const target = { kind: "endpoint" as const, host: "wss://remote.test:443" };
  const result = await runStatusCommand(
    { daemonTarget: target },
    new Command(),
    fixture.dependencies,
  );
  expect(result.data).toMatchObject({
    cliNode: process.execPath,
    cliVersion: resolveCliVersion(),
    host: "wss://remote.test/",
    relayStatus: "LAN Relay enabled",
    connectedDaemon: "reachable",
  });
  expect(result.data).not.toHaveProperty("home");
  expect(result.data).not.toHaveProperty("localDaemon");
  expect(result.data).not.toHaveProperty("configuredListen");
  expect(fixture.connections[0]?.target).toEqual(target);
  expect(fixture.closed()).toBe(1);
});

test.each([
  ["connection refused", "unreachable"],
  ["Password required", "auth_required"],
  ["Incorrect password", "auth_failed"],
])("local connection failure %s preserves local diagnostics", async (message, connectedDaemon) => {
  const home = await statusHome();
  const fixture = observationFixture(null);
  fixture.dependencies.connectToDaemon = async () => {
    throw new Error(message);
  };
  const result = await runStatusCommand(
    { daemonTarget: { kind: "instance", home } },
    new Command(),
    fixture.dependencies,
  );
  expect(result.data).toMatchObject({
    connectedDaemon,
    localDaemon: "running",
    relayStatus: "disabled",
    cliNode: process.execPath,
    cliVersion: resolveCliVersion(),
  });
  expect(result.data).not.toHaveProperty("relay");
  expect(result.data).not.toHaveProperty("daemonNode");
  expect(fixture.closed()).toBe(0);
});

test("explicit endpoint connection failure remains an error rather than a local fallback", async () => {
  const fixture = observationFixture(null);
  fixture.dependencies.connectToDaemon = async () => {
    throw new Error("Password required");
  };
  await expect(
    runStatusCommand(
      { daemonTarget: { kind: "endpoint", host: "remote.test:443" } },
      new Command(),
      fixture.dependencies,
    ),
  ).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
});

test("instance replacement rejects observation and still closes its client", async () => {
  const home = await statusHome();
  const fixture = observationFixture(null);
  let reads = 0;
  fixture.dependencies.readDaemonInstance = async () => {
    reads += 1;
    return reads === 1 ? fixture.instance : { ...fixture.instance, pid: 124 };
  };
  await expect(
    runStatusCommand(
      { daemonTarget: { kind: "instance", home } },
      new Command(),
      fixture.dependencies,
    ),
  ).rejects.toMatchObject({ code: "DAEMON_REPLACED" });
  expect(fixture.closed()).toBe(1);
});

test("a connected local status timeout retains diagnostics without fabricating a relay observation", async () => {
  const home = await statusHome();
  const fixture = observationFixture(null);
  const connect = fixture.dependencies.connectToDaemon;
  fixture.dependencies.connectToDaemon = async (options) => ({
    ...(await connect(options)),
    getDaemonStatus: async () => {
      throw new DaemonConnectionError("timed out", "DAEMON_REQUEST_TIMEOUT");
    },
  });
  const result = await runStatusCommand(
    { daemonTarget: { kind: "instance", home } },
    new Command(),
    fixture.dependencies,
  );
  expect(result.data).toMatchObject({ connectedDaemon: "reachable", relayStatus: "disabled" });
  expect(result.data.note).toContain("DAEMON_REQUEST_TIMEOUT");
  expect(result.data).not.toHaveProperty("relay");
  expect(fixture.closed()).toBe(1);
});
