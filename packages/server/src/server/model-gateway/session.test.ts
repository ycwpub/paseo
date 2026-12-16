import { beforeEach, expect, it, vi } from "vitest";
import { dispatchModelGateway } from "./session.js";
import { ArkConnectionSchema } from "@getpaseo/protocol/ark-models";

const fixture = vi.hoisted(() => ({ manage: vi.fn(), status: vi.fn(), profile: vi.fn() }));
vi.mock("./service.js", () => ({
  getModelGatewayService: () => ({
    manage: fixture.manage,
    status: fixture.status,
    directory: "/independent",
  }),
}));
vi.mock("./profile.js", () => ({ writeGatewayProfile: fixture.profile }));
vi.mock("../ark/ark-credentials.js", () => ({
  resolveArkCredential: async () => ({ status: "found", value: "private-key" }),
}));
const provider = ArkConnectionSchema.parse({
  id: "ark-test",
  api_key: "UPSTREAM_KEY",
  endpoint: "model",
  agents: ["claude", "codex"],
});
beforeEach(() => {
  vi.resetAllMocks();
  fixture.manage.mockResolvedValue({
    stage: "ready",
    port: 4600,
    providerIds: [],
    directory: "/independent",
    supported: true,
    running: true,
  });
  fixture.status.mockResolvedValue({
    stage: "ready",
    port: 4600,
    providerIds: [provider.id],
    directory: "/independent",
    supported: true,
    running: true,
  });
  fixture.profile.mockResolvedValue("/independent/start.command");
});
it("forwards generic installation without consulting Ark connections", async () => {
  const providers = vi.fn(() => ({ [provider.id]: provider }));
  const emit = vi.fn();
  await dispatchModelGateway(
    {
      type: "model_gateway.manage.request",
      requestId: "generic",
      action: { type: "install", port: 4600 },
    },
    "/daemon",
    providers,
    emit,
  );
  expect(providers).not.toHaveBeenCalled();
  expect(fixture.manage).toHaveBeenCalledWith({ type: "install", port: 4600 });
  expect(emit).toHaveBeenCalledWith(
    expect.objectContaining({
      payload: expect.objectContaining({ requestId: "generic", error: null }),
    }),
  );
});
it("adapts existing provider-selection requests to generic routes", async () => {
  const action = { type: "install" as const, port: 4600, providerIds: [provider.id, provider.id] };
  await dispatchModelGateway(
    { type: "model_gateway.manage.request", requestId: "legacy", action },
    "/daemon",
    () => ({ [provider.id]: provider }),
    vi.fn(),
  );
  expect(fixture.manage).toHaveBeenCalledWith(action, [
    expect.objectContaining({ alias: "ark-test/model", model: "model", apiKey: "private-key" }),
  ]);
});
it("retains existing multi-Agent profile requests and their response shape", async () => {
  const emit = vi.fn();
  await dispatchModelGateway(
    {
      type: "model_gateway.manage.request",
      requestId: "profile",
      action: {
        type: "profile",
        providerId: provider.id,
        agents: ["claude", "codex"],
        makeDefault: true,
      },
    },
    "/daemon",
    () => ({ [provider.id]: provider }),
    emit,
  );
  expect(fixture.profile).toHaveBeenCalledTimes(2);
  expect(fixture.profile.mock.calls[0].slice(-1)).toEqual([true]);
  expect(fixture.profile.mock.calls[1].slice(-1)).toEqual([false]);
  expect(emit.mock.calls[0][0].payload.result.profilePaths).toHaveLength(2);
});
