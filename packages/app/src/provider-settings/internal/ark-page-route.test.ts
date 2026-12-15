import { expect, it } from "vitest";
import { arkPageParent, buildArkPageRoute, parseArkPageParams } from "./ark-page-route";

it("round-trips stable model IDs containing slash, spaces and query delimiters", () => {
  const id = "team/model ?&";
  const route = buildArkPageRoute("host/a", "ark/a", {
    kind: "agent",
    modelId: id,
    agent: "claude",
  });
  const url = new URL(route, "http://localhost");
  expect(url.pathname).toBe("/settings/hosts/host%2Fa/providers/ark%2Fa");
  expect(
    parseArkPageParams(
      Object.fromEntries(url.searchParams) as Parameters<typeof parseArkPageParams>[0],
    ),
  ).toEqual({ kind: "agent", modelId: id, agent: "claude" });
});
it("distinguishes creation from missing or malformed selections", () => {
  const params = { apiPage: "agent", modelId: undefined, agent: undefined, create: undefined };
  expect(parseArkPageParams(params)).toEqual({ kind: "invalid" });
  expect(parseArkPageParams({ ...params, modelId: "model", agent: "unknown" })).toEqual({
    kind: "invalid",
  });
  expect(parseArkPageParams({ ...params, apiPage: "provider", create: "1" })).toEqual({
    kind: "provider",
    create: true,
  });
  expect(parseArkPageParams({ ...params, apiPage: undefined })).toBeUndefined();
});
it("returns to the immediate parent without relying on browser history", () => {
  expect(arkPageParent("host", "ark", { kind: "agent", modelId: "model" })).toBe(
    buildArkPageRoute("host", "ark", { kind: "model", modelId: "model" }),
  );
  expect(arkPageParent("host", "ark", { kind: "model", modelId: "model" })).toBe(
    buildArkPageRoute("host", "ark"),
  );
  expect(arkPageParent("host", "ark", { kind: "provider" })).toBe("/settings/hosts/host/providers");
});
