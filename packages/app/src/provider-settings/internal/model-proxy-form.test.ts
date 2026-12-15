import { expect, it } from "vitest";
import { ArkConnectionSchema } from "@getpaseo/protocol/ark-models";
import { initialArkProviderValues, parseArkProviderValues } from "./ark-provider-form";
const provider = ArkConnectionSchema.parse({
  id: "ark-test",
  api_key: "MODEL_KEY",
  base_url: "https://provider.example/v1",
  endpoint: "model",
  agents: ["codex"],
  proxy: {
    mode: "external",
    base_url: "http://[::1]:4800/api/v1",
    api_key: "GATEWAY_KEY",
    models: { model: "alias" },
  },
});
it("preserves external gateway addressing and model mapping across provider editing", () => {
  const parsed = parseArkProviderValues(initialArkProviderValues(provider), provider);
  expect(parsed.success).toBe(true);
  if (parsed.success) expect(parsed.data.proxy).toEqual(provider.proxy);
});
it("clears stale external mapping when switching to direct or local", () => {
  for (const proxyMode of ["direct", "local"] as const) {
    const values = {
      ...initialArkProviderValues(provider),
      proxyMode,
      proxyModels: "invalid old mapping",
    };
    const parsed = parseArkProviderValues(values, provider);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.proxy).toEqual({ mode: proxyMode });
  }
});
it("rejects missing gateway credentials and invalid mapping types", () => {
  const values = initialArkProviderValues(provider);
  expect(parseArkProviderValues({ ...values, proxyKey: "" }, provider).success).toBe(false);
  expect(parseArkProviderValues({ ...values, proxyModels: "[]" }, provider).success).toBe(false);
});
