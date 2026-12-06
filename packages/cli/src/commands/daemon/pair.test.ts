import { mkdir, mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, expect } from "vitest";
import { parseConnectionOfferFromUrl } from "@getpaseo/protocol/connection-offer";
import { serializeRelayConnectionUri } from "@getpaseo/protocol/daemon-endpoints";
import { resolveLocalPairingOffer } from "./pair.js";

test("offline pairing requires relay consent and saves it in the selected home", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-offline-pair-"));
  const home = path.join(root, "home");
  try {
    expect(await resolveLocalPairingOffer({ paseoHome: home })).toMatchObject({
      relayEnabled: false,
      url: null,
    });
    expect(existsSync(home)).toBe(false);
    await expect(resolveLocalPairingOffer({ paseoHome: home, enableRelay: true })).rejects.toThrow(
      "Configure a relay endpoint",
    );
    expect(existsSync(home)).toBe(false);
    await mkdir(home);
    await writeFile(
      path.join(home, "config.json"),
      JSON.stringify({
        version: 1,
        daemon: {
          relay: {
            enabled: false,
            endpoints: [{ endpoint: "relay.example.test:443", useTls: true }],
          },
        },
      }),
    );
    const offer = await resolveLocalPairingOffer({ paseoHome: home, enableRelay: true });
    expect(offer.relayEnabled).toBe(true);
    expect(offer.url).toContain("offer=");
    const parsedOffer = parseConnectionOfferFromUrl(offer.url!);
    expect(parsedOffer?.relay).toEqual({ endpoint: "relay.example.test:443", useTls: true });
    expect(parsedOffer?.minimumSecurityMode).toBe("protected");
    expect(serializeRelayConnectionUri({ offer: parsedOffer! })).toContain("security=protected");
    expect(
      JSON.parse(await readFile(path.join(home, "config.json"), "utf8")).daemon.relay.enabled,
    ).toBe(true);
    expect(existsSync(path.join(home, "server-id"))).toBe(true);
    expect(existsSync(path.join(home, "daemon-keypair.json"))).toBe(true);

    const configPath = path.join(home, "config.json");
    const persisted = JSON.parse(await readFile(configPath, "utf8")) as {
      daemon: { relay: { enabled: boolean; requireProtectedSecurity?: boolean } };
    };
    persisted.daemon.relay.requireProtectedSecurity = false;
    await writeFile(configPath, JSON.stringify(persisted, null, 2));

    const optOutOffer = await resolveLocalPairingOffer({ paseoHome: home });
    const parsedOptOutOffer = parseConnectionOfferFromUrl(optOutOffer.url!);
    expect(parsedOptOutOffer?.minimumSecurityMode).toBeUndefined();
    expect(serializeRelayConnectionUri({ offer: parsedOptOutOffer! })).not.toContain(
      "security=protected",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
