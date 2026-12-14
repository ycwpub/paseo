import { expect, test } from "vitest";
import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import { buildArkNativeLaunch, buildArkCodexCatalog } from "./ark-native-config.js";
const connection: ArkConnection = {
  id: "ark-example",
  endpoint: "ep-example",
  api_key: "EXAMPLE_ARK_KEY",
  base_url: "https://example.com/v3",
  wire_api: "responses",
  agents: ["codex"],
  addTerminal: false,
  contextWindow: 200000,
};
const runtime = {
  baseUrl: "http://127.0.0.1:4321/v1",
  token: "local-token",
  home: "/tmp/ark-home",
  binary: "/bin/agent",
};
test("Codex uses endpoint metadata and its own budget without a profile flag", () => {
  const launch = buildArkNativeLaunch(connection, "codex", runtime);
  expect(launch.args).not.toContain("--profile");
  expect(launch.args).toContain('model="ep-example"');
  expect(launch.args).toContain("model_context_window=200000");
  expect(launch.args).toContain("model_auto_compact_token_limit=180000");
  expect(buildArkCodexCatalog(connection).models[0]).toMatchObject({
    slug: "ep-example",
    context_window: 200000,
    input_modalities: ["text"],
  });
});
test("Claude has one local authentication channel and all model slots use the endpoint", () => {
  const launch = buildArkNativeLaunch(connection, "claude", runtime);
  expect(launch.env.ANTHROPIC_AUTH_TOKEN).toBe("local-token");
  expect(launch.env.ANTHROPIC_API_KEY).toBeUndefined();
  expect(launch.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe("ep-example");
  expect(launch.env.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:4321");
});
test("TRAE and OpenCode use managed native configuration and local proxy credentials", () => {
  expect(buildArkNativeLaunch(connection, "traecli", runtime).env.TRAE_HOME).toBe(runtime.home);
  const openCode = buildArkNativeLaunch(connection, "opencode", runtime);
  const config = JSON.parse(openCode.env.OPENCODE_CONFIG_CONTENT!);
  expect(config.model).toBe("paseo-ark/ep-example");
  expect(config.provider["paseo-ark"].options.baseURL).toBe(runtime.baseUrl);
  expect(config.provider["paseo-ark"].options.apiKey).toBe("local-token");
});
