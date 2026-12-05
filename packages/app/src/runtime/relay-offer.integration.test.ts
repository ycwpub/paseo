import { describe, expect, it } from "vitest";
import { relayConnectionFromOffer } from "@/types/host-connection";

describe("relay pairing offer validation", () => {
  it("rejects an offer without a primary relay with an actionable error", () => {
    expect(() =>
      relayConnectionFromOffer({
        v: 2,
        serverId: "srv",
        daemonPublicKeyB64: "public-key",
        relays: [{ endpoint: "relay.example.test:443", useTls: true }],
      }),
    ).toThrow("Connection offer does not include a relay endpoint");
  });
});
