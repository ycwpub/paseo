import { expect, it } from "vitest";
import { ArkConnectionSchema } from "@getpaseo/protocol/ark-models";
import { arkGatewayRoutes, selectedArkGatewayConnection } from "./ark-model-gateway.js";

const connection = ArkConnectionSchema.parse({
  id: "ark-provider-test",
  api_key: "UPSTREAM_KEY",
  base_url: "https://upstream.example/v1",
  endpoint: "first",
  agents: ["claude", "codex"],
  defaultModelId: "first",
  proxy: { mode: "external", base_url: "https://inherited.example/v1", api_key: "EXTERNAL_KEY" },
  models: {
    first: { endpoint: "first", agents: ["claude"] },
    second: {
      endpoint: "second",
      agents: ["claude", "codex"],
      agentSettings: { claude: { proxy: { mode: "local" } }, codex: { proxy: { mode: "direct" } } },
    },
  },
});
it("projects the selected model and Agent rather than the provider default", () => {
  const selected = selectedArkGatewayConnection(connection, "second", "claude");
  expect(selected.endpoint).toBe("second");
  expect(selected.proxy).toEqual({ mode: "local" });
  expect(selectedArkGatewayConnection(connection, "second", "codex").proxy).toEqual({
    mode: "direct",
  });
});
it("registers only the selected model using upstream credentials", async () => {
  const requested: string[] = [];
  const routes = await arkGatewayRoutes(connection, ["second"], async (name) => {
    requested.push(name);
    return { status: "found", value: "private-key" };
  });
  expect(routes).toEqual([
    {
      id: "ark:ark-provider-test:second",
      alias: "ark-provider-test/second",
      model: "second",
      wireApi: "responses",
      baseUrl: connection.base_url,
      apiKey: "private-key",
    },
  ]);
  expect(requested).toEqual(["UPSTREAM_KEY"]);
});
it("rejects removed models and bindings rather than silently selecting the default", async () => {
  expect(() => selectedArkGatewayConnection(connection, "missing", "claude")).toThrow("模型已删除");
  expect(() => selectedArkGatewayConnection(connection, "first", "codex")).toThrow("未绑定");
  await expect(
    arkGatewayRoutes(connection, ["missing"], async () => ({ status: "found", value: "key" })),
  ).rejects.toThrow("模型已删除");
});
it("routes the shared Ark /api prefix to each protocol's LiteLLM upstream", async () => {
  for (const [wireApi, expected] of [
    ["responses", "https://ark-cn-beijing.bytedance.net/api/v3"],
    ["chat_completions", "https://ark-cn-beijing.bytedance.net/api/v3"],
    ["messages", "https://ark-cn-beijing.bytedance.net/api/compatible/v1"],
  ] as const) {
    const ark = ArkConnectionSchema.parse({
      id: "ark-prefix",
      api_key: "ARK_KEY",
      base_url: "https://ark-cn-beijing.bytedance.net/api",
      wire_api: wireApi,
      endpoint: "ep-model",
      agents: ["claude"],
    });
    const routes = await arkGatewayRoutes(ark, undefined, async () => ({
      status: "found",
      value: "private-key",
    }));
    expect(routes[0]).toMatchObject({ wireApi, baseUrl: expected });
  }
});
it("passes only the selected model's vision and reasoning capabilities to LiteLLM", async () => {
  const visual = {
    ...connection,
    models: {
      ...connection.models,
      second: {
        ...connection.models!.second!,
        metadata: {
          model: "deepseek-v4-1-flash-260910",
          inputModalities: ["text", "image"] as const,
        },
      },
    },
  };
  const routes = await arkGatewayRoutes(ArkConnectionSchema.parse(visual), undefined, async () => ({
    status: "found",
    value: "private-key",
  }));
  expect(routes[1]).toMatchObject({ supportsVision: true, supportsReasoning: true });
  expect(routes[0]).not.toHaveProperty("supportsVision");
  expect(routes[0]).not.toHaveProperty("supportsReasoning");
});
