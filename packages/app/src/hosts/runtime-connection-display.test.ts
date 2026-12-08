import { expect, it } from "vitest";
import { describeRuntimeConnection } from "./runtime-connection-display";

it("shows the live LAN transport after a configured relay upgrades", () => {
  expect(
    describeRuntimeConnection(
      { type: "relay", endpoint: "10.37.55.187:6769", display: "relay" },
      {
        transport: {
          type: "direct",
          endpoint: "10.37.55.187:30267",
          e2ee: true,
          upgradedFromRelay: true,
        },
      },
    ),
  ).toEqual({ kind: "direct", endpoint: "10.37.55.187:30267" });
});

it("shows Relay again when the live transport falls back", () => {
  expect(
    describeRuntimeConnection(
      { type: "relay", endpoint: "old-relay.example:6769", display: "relay" },
      { transport: { type: "relay", endpoint: "10.37.55.187:6769", e2ee: true } },
    ),
  ).toEqual({ kind: "relay", endpoint: "10.37.55.187:6769" });
});

it("preserves local socket and routed labels despite their underlying transport", () => {
  const transport = {
    type: "direct",
    endpoint: "127.0.0.1:6767",
    e2ee: false,
    upgradedFromRelay: false,
  } as const;
  expect(
    describeRuntimeConnection(
      { type: "directSocket", endpoint: "/tmp/paseo.sock", display: "socket" },
      { transport },
    ),
  ).toEqual({ kind: "local" });
  expect(
    describeRuntimeConnection(
      { type: "routed", endpoint: "srv_origin", display: "via srv_origin" },
      { transport },
    ),
  ).toEqual({ kind: "routed", endpoint: "srv_origin" });
});
