import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { getOrCreateServerId } from "@getpaseo/server";
import { resolveLocalPairingOffer } from "./pair.js";

const mocks = vi.hoisted(() => ({
  readDaemonInstance: vi.fn(),
  tryConnectToDaemon: vi.fn(),
}));

vi.mock("@getpaseo/server/daemon-control", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@getpaseo/server/daemon-control")>()),
  readDaemonInstance: mocks.readDaemonInstance,
}));
vi.mock("../../utils/client.js", () => ({
  tryConnectToDaemon: mocks.tryConnectToDaemon,
}));

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "paseo-pair-wiring-"));
  mocks.readDaemonInstance.mockReset();
  mocks.readDaemonInstance.mockResolvedValue({ listen: "127.0.0.1:6799" });
  mocks.tryConnectToDaemon.mockReset();
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(home, { recursive: true, force: true });
});

function createClient() {
  const offers = ["relay.example.test:443", "local.example.test:6769"].flatMap((endpoint) =>
    ["https://connect.example.test", "https://connect-alt.example.test"].map((pairingBaseUrl) => ({
      endpoint,
      useTls: endpoint.endsWith(":443"),
      pairingBaseUrl,
      url: `${pairingBaseUrl}/#offer=${endpoint}`,
      qr: null,
    })),
  );
  const offer = { relayEnabled: true, url: offers[0]!.url, qr: null, offers };
  const client = {
    getLastServerInfoMessage: vi.fn(() => ({
      serverId: getOrCreateServerId(home),
      features: { daemonStatusRpc: true, relayConfig: true },
    })),
    getDaemonPairingOffer: vi.fn().mockResolvedValue(offer),
    getDaemonConfig: vi.fn().mockResolvedValue({
      config: {
        relay: {
          endpoints: [{ endpoint: "relay.example.test:443", useTls: true }],
          local: { enabled: true, listen: "local.example.test:6769" },
          pairingBaseUrls: ["https://connect.example.test", "https://connect-alt.example.test"],
        },
      },
    }),
    patchDaemonConfig: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  };
  mocks.tryConnectToDaemon.mockResolvedValue(client);
  return { client, offer };
}

test("relay enable waits for every current endpoint and pairing frontend", async () => {
  vi.useFakeTimers();
  const { client, offer } = createClient();
  client.getDaemonPairingOffer
    .mockResolvedValueOnce({ relayEnabled: false, url: null, qr: null, offers: [] })
    .mockResolvedValueOnce({ ...offer, offers: offer.offers.slice(0, 2) });

  const pending = resolveLocalPairingOffer({ paseoHome: home, enableRelay: true });
  await vi.advanceTimersByTimeAsync(100);
  await expect(pending).resolves.toEqual(offer);
  expect(client.patchDaemonConfig).toHaveBeenCalledWith({ relay: { enabled: true } });
  expect(mocks.tryConnectToDaemon).toHaveBeenCalledWith({
    target: { kind: "instance", home },
    timeout: 10_000,
  });
  expect(client.getDaemonPairingOffer).toHaveBeenCalledTimes(3);
  expect(client.close).toHaveBeenCalledTimes(1);
});

test("already enabled relay does not patch config or poll for unrelated changes", async () => {
  const { client, offer } = createClient();
  await expect(resolveLocalPairingOffer({ paseoHome: home, enableRelay: true })).resolves.toEqual(
    offer,
  );
  expect(client.patchDaemonConfig).not.toHaveBeenCalled();
  expect(client.getDaemonConfig).not.toHaveBeenCalled();
  expect(client.getDaemonPairingOffer).toHaveBeenCalledTimes(1);
  expect(client.close).toHaveBeenCalledTimes(1);
});

test("wrong-home daemon is rejected before config or pairing RPCs", async () => {
  const { client } = createClient();
  client.getLastServerInfoMessage.mockReturnValue({
    serverId: "different-home",
    features: { daemonStatusRpc: true, relayConfig: true },
  });
  await expect(resolveLocalPairingOffer({ paseoHome: home, enableRelay: true })).rejects.toThrow(
    "different Paseo home",
  );
  expect(client.getDaemonPairingOffer).not.toHaveBeenCalled();
  expect(client.patchDaemonConfig).not.toHaveBeenCalled();
  expect(client.close).toHaveBeenCalledTimes(1);
});

test("relay enable still requires the daemon relay config capability", async () => {
  const { client } = createClient();
  client.getLastServerInfoMessage.mockReturnValue({
    serverId: getOrCreateServerId(home),
    features: { daemonStatusRpc: true, relayConfig: false },
  });
  client.getDaemonPairingOffer.mockResolvedValue({
    relayEnabled: false,
    url: null,
    qr: null,
    offers: [],
  });
  await expect(resolveLocalPairingOffer({ paseoHome: home, enableRelay: true })).rejects.toThrow(
    "before enabling relay",
  );
  expect(client.patchDaemonConfig).not.toHaveBeenCalled();
  expect(client.close).toHaveBeenCalledTimes(1);
});

test("failed relay patch is propagated and the client is closed", async () => {
  const { client } = createClient();
  client.getDaemonPairingOffer.mockResolvedValue({
    relayEnabled: false,
    url: null,
    qr: null,
    offers: [],
  });
  const failure = new Error("relay patch failed");
  client.patchDaemonConfig.mockRejectedValue(failure);
  await expect(resolveLocalPairingOffer({ paseoHome: home, enableRelay: true })).rejects.toBe(
    failure,
  );
  expect(client.getDaemonConfig).not.toHaveBeenCalled();
  expect(client.close).toHaveBeenCalledTimes(1);
});

test("incomplete runtime offers return after the existing bounded reconciliation timeout", async () => {
  vi.useFakeTimers();
  const { client, offer } = createClient();
  const partial = { ...offer, offers: offer.offers.slice(0, 2) };
  client.getDaemonPairingOffer
    .mockResolvedValue(partial)
    .mockResolvedValueOnce({ relayEnabled: false, url: null, qr: null, offers: [] });
  const pending = resolveLocalPairingOffer({ paseoHome: home, enableRelay: true });
  await vi.advanceTimersByTimeAsync(10_000);
  await expect(pending).resolves.toEqual(partial);
  expect(client.getDaemonPairingOffer.mock.calls.length).toBeGreaterThan(2);
  expect(client.close).toHaveBeenCalledTimes(1);
});
