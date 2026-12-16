import { expect, test } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import { normalizeArkConnection } from "@getpaseo/protocol/ark-model-normalization";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { arkConfigPatch } from "./ark-manager-config.js";
import { buildArkCodexCatalog, buildArkNativeLaunch } from "./ark-native-config.js";
import { resolveConfigFromPersisted } from "../config.js";
import { DaemonConfigStore } from "../daemon-config-store.js";

const connection: ArkConnection = {
  id: "ark-thinking",
  endpoint: "ep-opaque",
  api_key: "ARK_TEST_KEY",
  base_url: "https://example.com/v3",
  wire_api: "responses",
  agents: ["codex", "traecli", "claude"],
  name: "deepseek-v4-1-flash",
  addTerminal: false,
  metadata: { model: "ark-thinking/ep-opaque", source: "response" },
};
const runtime = {
  baseUrl: "http://127.0.0.1:1234/v1",
  token: "test-token",
  home: "/tmp/paseo-ark-thinking",
  binary: "/bin/agent",
};
function project(value: ArkConnection) {
  return arkConfigPatch(
    runtime.home,
    MutableDaemonConfigSchema.parse({ mcp: { injectIntoAgents: false } }),
    { [value.id]: normalizeArkConnection(value) },
  );
}

test.each(["codex", "traecli"] as const)(
  "%s Ark model exposes DeepSeek thinking options despite an opaque endpoint identity",
  (agent) => {
    expect(project(connection).providers?.[`${connection.id}-${agent}`]?.models?.[0]).toMatchObject(
      {
        id: "ep-opaque",
        thinkingOptions: [
          { id: "high", label: "high", isDefault: true },
          { id: "none", label: "none", isDefault: false },
          { id: "low", label: "low", isDefault: false },
          { id: "max", label: "max", isDefault: false },
        ],
      },
    );
  },
);

test("Codex native catalog exposes the same DeepSeek options and high default", () => {
  expect(buildArkCodexCatalog(connection).models[0]).toMatchObject({
    default_reasoning_level: "high",
    supported_reasoning_levels: [
      { effort: "high", description: "high" },
      { effort: "none", description: "none" },
      { effort: "low", description: "low" },
      { effort: "max", description: "max" },
    ],
    supports_reasoning_effort_updates: true,
  });
});

test.each(["codex", "traecli"] as const)("%s native launch defaults DeepSeek to high", (agent) => {
  expect(buildArkNativeLaunch(connection, agent, runtime).args).toContain(
    'model_reasoning_effort="high"',
  );
});

test("TRAE receives a native catalog so ACP exposes reasoning selection for an opaque model", () => {
  const launch = buildArkNativeLaunch(connection, "traecli", runtime);
  const catalogPath = path.join(runtime.home, "models.json");
  expect(launch.args).toContain(`model_catalog_json=${JSON.stringify(catalogPath)}`);
  expect(
    launch.files[path.join(runtime.home, "traecli.toml")]?.split("[model_providers")[0],
  ).toContain(`model_catalog_json = ${JSON.stringify(catalogPath)}`);
  const catalog = JSON.parse(launch.files[catalogPath]!);
  expect(catalog.models[0]).toMatchObject({
    slug: connection.endpoint,
    default_reasoning_level: "high",
    supports_parallel_tool_calls: true,
    supports_reasoning_summaries: true,
  });
  expect(
    catalog.models[0].supported_reasoning_levels.map((level: { effort: string }) => level.effort),
  ).toEqual(["high", "none", "low", "max"]);
});

test.each([{ efforts: ["max", "low"] }, { efforts: [] }])(
  "manual reasoning levels $efforts take priority over DeepSeek defaults",
  ({ efforts }) => {
    const configured = {
      ...connection,
      metadata: { ...connection.metadata, reasoningEfforts: efforts },
    };
    const models = project(configured).providers!;
    for (const agent of ["codex", "traecli"]) {
      expect(models[`${connection.id}-${agent}`]?.models?.[0]?.thinkingOptions ?? []).toEqual(
        efforts.map((id, index) => ({ id, label: id, isDefault: index === 0 })),
      );
    }
    expect(
      buildArkCodexCatalog(configured).models[0]?.supported_reasoning_levels.map(
        (entry) => entry.effort,
      ),
    ).toEqual(efforts);
  },
);

test("selected models keep their own reasoning levels and unrelated models have no inferred options", () => {
  const multi = {
    ...connection,
    models: {
      deepseek: { endpoint: "ep-deepseek", name: connection.name },
      manual: { endpoint: "ep-manual", metadata: { reasoningEfforts: ["low", "high"] } },
      plain: { endpoint: "ep-plain", name: "Other model" },
    },
    defaultModelId: "plain",
  };
  const models = project(multi).providers![`${connection.id}-codex`]!.models!;
  expect(
    models.find((model) => model.id === "manual")?.thinkingOptions?.map((option) => option.id),
  ).toEqual(["low", "high"]);
  expect(models.find((model) => model.id === "plain")?.thinkingOptions).toBeUndefined();
  expect(buildArkNativeLaunch(multi, "codex", { ...runtime, modelId: "manual" }).args).toContain(
    'model_reasoning_effort="low"',
  );
  expect(
    buildArkNativeLaunch(multi, "traecli", { ...runtime, modelId: "deepseek" }).args,
  ).toContain('model_reasoning_effort="high"');
  expect(
    buildArkNativeLaunch(multi, "codex", { ...runtime, modelId: "plain" }).args.some((arg) =>
      arg.startsWith("model_reasoning_effort="),
    ),
  ).toBe(false);
});

test("Claude model does not receive Codex/TRAE reasoning effort IDs", () => {
  expect(
    project(connection).providers![`${connection.id}-claude`]!.models![0]?.thinkingOptions,
  ).toBeUndefined();
});

test.each([
  "deepseek-v4.1-flash-261017",
  "DeepSeek V4.1 Flash",
  "deepseek-v4-1-flash-1214-economy-261214",
])("DeepSeek identity %s is recognized when its display name changes", (model) => {
  expect(
    buildArkCodexCatalog({ ...connection, name: "My model", metadata: { model } }).models[0]
      ?.default_reasoning_level,
  ).toBe("high");
});

test("regenerating an existing provider refreshes thinking options on disk without changing its model ID", () => {
  const configured = normalizeArkConnection(connection);
  const previous = project(connection);
  for (const agent of ["codex", "traecli"]) {
    delete previous.providers![`${connection.id}-${agent}`]!.models![0]!.thinkingOptions;
  }
  const current = MutableDaemonConfigSchema.parse({
    mcp: { injectIntoAgents: false },
    ...previous,
  });
  const refreshed = arkConfigPatch(runtime.home, current, { [configured.id]: configured });
  for (const agent of ["codex", "traecli"]) {
    expect(refreshed.providers![`${connection.id}-${agent}`]!.models![0]).toMatchObject({
      id: "ep-opaque",
      thinkingOptions: expect.arrayContaining([{ id: "max", label: "max", isDefault: false }]),
    });
  }
});

test("loading existing Ark providers fills missing thinking options without requiring another save", () => {
  const patch = project(connection);
  for (const agent of ["codex", "traecli"]) {
    delete patch.providers![`${connection.id}-${agent}`]!.models![0]!.thinkingOptions;
  }
  const persisted = {
    daemon: { arkConnections: { [connection.id]: connection } },
    agents: { providers: patch.providers },
  };
  const loaded = resolveConfigFromPersisted(runtime.home, persisted, { env: {} });
  for (const agent of ["codex", "traecli"]) {
    expect(
      loaded.providerOverrides![`${connection.id}-${agent}`]!.models![0]?.thinkingOptions?.map(
        (option) => option.id,
      ),
    ).toEqual(["high", "none", "low", "max"]);
    expect(
      persisted.agents.providers![`${connection.id}-${agent}`]!.models![0]?.thinkingOptions,
    ).toBeUndefined();
  }
});

test("managed thinking options survive saving to the actual config file", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "paseo-ark-thinking-"));
  try {
    const current = MutableDaemonConfigSchema.parse({ mcp: { injectIntoAgents: false } });
    const store = new DaemonConfigStore(home, current);
    await store.patch(
      arkConfigPatch(home, current, { [connection.id]: normalizeArkConnection(connection) }),
    );
    const disk = JSON.parse(await readFile(path.join(home, "config.json"), "utf8"));
    for (const agent of ["codex", "traecli"]) {
      expect(
        disk.agents.providers[`${connection.id}-${agent}`].models[0].thinkingOptions.map(
          (option: { id: string }) => option.id,
        ),
      ).toEqual(["high", "none", "low", "max"]);
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
