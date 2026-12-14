import { expect, test, vi } from "vitest";
import { ServerInfoStatusPayloadSchema } from "@getpaseo/protocol/messages";
import { hostSupportsFeature, selectHostFeature } from "./host-features";

vi.mock("@/stores/session-store", () => ({ useSessionStore: vi.fn() }));

test("model management uses the single host capability boundary and defaults older hosts to false", () => {
  const older = ServerInfoStatusPayloadSchema.parse({
    status: "server_info",
    serverId: "host",
    version: "0.19.2",
    hostname: "host",
  });
  const capable = { ...older, features: { modelProviderManagement: true } };
  expect(hostSupportsFeature(older, "modelProviderManagement")).toBe(false);
  expect(hostSupportsFeature(null, "modelProviderManagement")).toBe(false);
  expect(hostSupportsFeature(capable, "modelProviderManagement")).toBe(true);
  expect(
    selectHostFeature(
      { sessions: { host: { serverInfo: capable } } },
      "host",
      "modelProviderManagement",
    ),
  ).toBe(true);
  expect(selectHostFeature({ sessions: {} }, "missing", "modelProviderManagement")).toBe(false);
});
