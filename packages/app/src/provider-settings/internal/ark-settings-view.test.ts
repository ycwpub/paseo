import { expect, it, vi } from "vitest";
import { withArkSettingsPage } from "./ark-settings-view";

vi.mock("expo-router", () => ({ useLocalSearchParams: vi.fn() }));

const provider = { kind: "provider" as const, serverId: "host", providerId: "ark" };
const params = { apiPage: undefined, modelId: undefined, agent: undefined, create: undefined };

it("adds model and Agent URL parameters to the original provider settings view", () => {
  expect(
    withArkSettingsPage(provider, {
      ...params,
      apiPage: "agent",
      modelId: "team/model",
      agent: "claude",
    }),
  ).toEqual({ ...provider, apiPage: { kind: "agent", modelId: "team/model", agent: "claude" } });
});

it("preserves ordinary settings and explicit provider page views", () => {
  expect(withArkSettingsPage(provider, params)).toBe(provider);
  const host = { kind: "host" as const, serverId: "host", section: "providers" as const };
  expect(withArkSettingsPage(host, { ...params, apiPage: "model" })).toBe(host);
  const explicit = { ...provider, apiPage: { kind: "provider" as const, create: true } };
  expect(withArkSettingsPage(explicit, { ...params, apiPage: "model" })).toBe(explicit);
});

it("keeps malformed Agent selections invalid instead of opening a creation form", () => {
  expect(withArkSettingsPage(provider, { ...params, apiPage: "agent" })).toEqual({
    ...provider,
    apiPage: { kind: "invalid" },
  });
});
