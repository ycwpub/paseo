import { expect, test } from "vitest";
import { ArkConnectionSchema } from "@getpaseo/protocol/ark-models";
import { buildArkNativeLaunch } from "./ark-native-config.js";
import { resolveModelTransport, AGENT_WIRE_API } from "../model-gateway/transport.js";
test.each(["codex", "claude", "traecli", "opencode"] as const)(
  "%s direct native configuration uses the original endpoint and credential",
  async (agent) => {
    const connection = ArkConnectionSchema.parse({
      id: "ark-native",
      endpoint: "vendor-model",
      api_key: "KEY",
      base_url: "https://provider.test/v1",
      wire_api: AGENT_WIRE_API[agent],
      agents: [agent],
    });
    const transport = await resolveModelTransport(connection, agent, {
      credential: async () => ({ status: "found", value: "provider-key" }),
    });
    const launch = buildArkNativeLaunch(connection, agent, {
      ...transport,
      binary: "/bin/agent",
      home: "/tmp/native",
    });
    expect(JSON.stringify(launch)).toContain("https://provider.test");
    expect(transport.baseUrl).not.toContain("127.0.0.1");
    expect(JSON.stringify(launch)).toContain("vendor-model");
    expect(launch.env.PASEO_ARK_LOCAL_TOKEN).toBe("provider-key");
  },
);
test.each([
  ["codex", "responses", "https://ark-cn-beijing.bytedance.net/api/v3", undefined],
  [
    "claude",
    "messages",
    "https://ark-cn-beijing.bytedance.net/api/compatible",
    "ANTHROPIC_BASE_URL",
  ],
] as const)(
  "%s direct native launch resolves the Ark shared /api prefix",
  async (agent, wire, expected, envKey) => {
    const connection = ArkConnectionSchema.parse({
      id: "ark-prefix",
      endpoint: "ep-model",
      api_key: "KEY",
      base_url: "https://ark-cn-beijing.bytedance.net/api",
      wire_api: wire,
      agents: [agent],
    });
    const transport = await resolveModelTransport(connection, agent, {
      credential: async () => ({ status: "found", value: "provider-key" }),
    });
    const launch = buildArkNativeLaunch(connection, agent, {
      ...transport,
      binary: "/bin/agent",
      home: "/tmp/native",
    });
    if (envKey) expect(launch.env[envKey]).toBe(expected);
    else expect(JSON.stringify(launch)).toContain(expected);
  },
);
test.each(["codex", "claude", "traecli", "opencode"] as const)(
  "%s external gateway alias survives native model selection",
  (agent) => {
    const connection = ArkConnectionSchema.parse({
      id: "ark-native",
      endpoint: "vendor-model",
      api_key: "KEY",
      agents: [agent],
      models: { local: { endpoint: "vendor-model" } },
      defaultModelId: "local",
    });
    const launch = buildArkNativeLaunch(connection, agent, {
      baseUrl: "https://gateway.test/v1",
      token: "gateway-key",
      endpoint: "gateway-alias",
      modelId: "local",
      binary: "/bin/agent",
      home: "/tmp/native",
    });
    expect(JSON.stringify(launch)).toContain("gateway-alias");
    expect(launch.env.PASEO_ARK_LOCAL_TOKEN).toBe("gateway-key");
  },
);
