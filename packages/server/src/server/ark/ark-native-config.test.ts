import { expect, test } from "vitest";
import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import { buildArkNativeLaunch, buildArkCodexCatalog } from "./ark-native-config.js";
const connection: ArkConnection = {
  id: "ark-example",
  endpoint: "ep-example",
  api_key: "EXAMPLE_ARK_KEY",
  base_url: "https://example.com/v3",
  wire_api: "responses",
  agents: ["codex", "claude", "traecli", "opencode"],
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
test.each(["codex", "traecli"] as const)(
  "%s serializes the required native model catalog fields",
  (agent) => {
    const launch = buildArkNativeLaunch(connection, agent, runtime);
    const model = JSON.parse(launch.files["/tmp/ark-home/models.json"]!).models[0];
    // Codex 0.144.4 rejects the entire catalog if any of these fields is absent.
    expect(model).toMatchObject({
      base_instructions: expect.any(String),
      supports_reasoning_summaries: true,
      supports_parallel_tool_calls: true,
    });
    expect(model.base_instructions).toBe(model.model_messages.instructions_template);
    expect(model.base_instructions.length).toBeGreaterThan(0);
  },
);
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
test.each(["codex", "traecli", "opencode"] as const)(
  "%s advertises image input only for the selected visual model",
  (agent) => {
    const multi: ArkConnection = {
      ...connection,
      metadata: { inputModalities: ["text", "image"] },
      defaultModelId: "visual",
      models: {
        visual: { endpoint: "ep-visual", metadata: { inputModalities: ["text", "image"] } },
        text: { endpoint: "ep-text", metadata: { inputModalities: ["text"] } },
        unknown: { endpoint: "ep-unknown" },
      },
    };
    for (const modelId of ["visual", "text", "unknown"]) {
      const launch = buildArkNativeLaunch(multi, agent, { ...runtime, modelId });
      const input = modelId === "visual" ? ["text", "image"] : ["text"];
      if (agent === "opencode") {
        const config = JSON.parse(launch.env.OPENCODE_CONFIG_CONTENT!);
        for (const model of Object.values(config.provider["paseo-ark"].models)) {
          expect(model).toMatchObject({
            attachment: modelId === "visual",
            modalities: { input, output: ["text"] },
          });
        }
      } else {
        expect(JSON.parse(launch.files["/tmp/ark-home/models.json"]!).models[0]).toMatchObject({
          input_modalities: input,
        });
      }
    }
  },
);
test("Codex image capability does not depend on a model display name", () => {
  expect(
    buildArkCodexCatalog({
      ...connection,
      metadata: { inputModalities: ["image", "text", "image"] },
    }).models[0]!.input_modalities,
  ).toEqual(["text", "image"]);
});
test.each(["codex", "claude", "traecli", "opencode"] as const)(
  "%s native configuration projects the selected model and its budget",
  (agent) => {
    const multi = {
      ...connection,
      models: {
        first: { endpoint: "ep-first" },
        second: {
          endpoint: "ep-SECOND",
          contextWindow: 64000,
          metadata: { reasoningEfforts: ["high"] },
        },
      },
      defaultModelId: "first",
    };
    const launch = buildArkNativeLaunch(multi, agent, { ...runtime, modelId: "second" });
    if (agent === "codex" || agent === "traecli") {
      expect(launch.args).toContain('model="ep-SECOND"');
      expect(launch.args.filter((arg) => arg.startsWith("model="))).toEqual(['model="ep-SECOND"']);
    } else if (agent === "claude") {
      expect(launch.args).toEqual(["--model", "ep-SECOND"]);
      expect(launch.env.ANTHROPIC_MODEL).toBe("ep-SECOND");
      expect(launch.env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe("ep-SECOND");
    } else {
      const config = JSON.parse(launch.env.OPENCODE_CONFIG_CONTENT!);
      expect(config.model).toBe("paseo-ark/ep-SECOND");
      expect(config.provider["paseo-ark"].models["ep-SECOND"].limit.context).toBe(64000);
      expect(config.provider["paseo-ark"].models.second.id).toBe("ep-SECOND");
    }
    if (agent === "codex") {
      expect(launch.args).toContain("model_context_window=64000");
    }
    if (agent === "codex" || agent === "traecli") {
      expect(launch.args).toContain('model_reasoning_effort="high"');
    }
  },
);
