import { expect, test } from "vitest";
import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import { normalizeArkConnections } from "@getpaseo/protocol/ark-model-normalization";
import {
  extractArkModelArguments,
  resolveArkLaunchModel,
  resolveArkModel,
} from "./ark-model-resolver.js";

const endpointCollision: ArkConnection = {
  id: "ark-collision",
  base_url: "https://example.com/v3",
  wire_api: "responses",
  api_key: "ARK_KEY",
  endpoint: "ep-SECOND",
  agents: ["claude", "codex", "traecli", "opencode"],
  addTerminal: false,
  models: { first: { endpoint: "ep-SECOND" }, "ep-SECOND": { endpoint: "ep-OTHER" } },
  defaultModelId: "first",
};

test("prepared Claude endpoint takes precedence over an overlapping local ID", () => {
  const input = {
    connections: { [endpointCollision.id]: endpointCollision },
    connectionId: endpointCollision.id,
    agent: "claude" as const,
    modelIds: ["ep-SECOND"],
  };
  expect(resolveArkLaunchModel({ ...input, canonicalModelId: "first" })).toMatchObject({
    modelId: "first",
    connection: { endpoint: "ep-SECOND" },
  });
  expect(resolveArkLaunchModel(input)).toMatchObject({
    modelId: "ep-SECOND",
    connection: { endpoint: "ep-OTHER" },
  });
  expect(resolveArkModel({ ...input, modelId: "ep-SECOND" }).modelId).toBe("ep-SECOND");
  expect(() => resolveArkLaunchModel({ ...input, canonicalModelId: "missing" })).toThrow(
    "Unknown prepared",
  );
  for (const modelIds of [["ep-OTHER"], ["missing"], ["ep-SECOND", "ep-OTHER"]]) {
    expect(() =>
      resolveArkLaunchModel({ ...input, canonicalModelId: "first", modelIds }),
    ).toThrow();
  }
});

test.each(["codex", "traecli", "opencode"] as const)(
  "prepared %s keeps ordinary local ID precedence for an endpoint collision",
  (agent) => {
    expect(() =>
      resolveArkLaunchModel({
        connections: { [endpointCollision.id]: endpointCollision },
        connectionId: endpointCollision.id,
        agent,
        canonicalModelId: "first",
        modelIds: ["ep-SECOND"],
      }),
    ).toThrow("Conflicting");
  },
);

test.each([false, true])(
  "two-model historical defaults resolve before/after migration: %s",
  (migrated) => {
    const originals = {
      [first.id]: {
        ...first,
        models: { one: { endpoint: "First" }, two: { endpoint: "Second" } },
        defaultModelId: "one",
      },
      [second.id]: {
        ...second,
        models: { oldOne: { endpoint: "First" }, oldTwo: { endpoint: "Second" } },
        defaultModelId: "oldTwo",
      },
    };
    const connections = migrated ? normalizeArkConnections(originals).connections : originals;
    for (const agent of ["codex", "opencode"] as const) {
      expect(resolveArkModel({ connections, connectionId: second.id, agent }).modelId).toBe("two");
      expect(resolveArkModel({ connections, connectionId: first.id, agent }).modelId).toBe("one");
      expect(
        resolveArkModel({ connections, connectionId: second.id, agent, modelId: "oldOne" }).modelId,
      ).toBe("one");
      expect(() =>
        resolveArkModel({ connections, connectionId: second.id, agent, modelId: "missing" }),
      ).toThrow("Unknown");
    }
  },
);

const first: ArkConnection = {
  id: "ark-a",
  base_url: "https://example.com/v3",
  wire_api: "responses",
  api_key: "ARK_KEY",
  endpoint: "stale",
  agents: ["codex", "opencode"],
  addTerminal: false,
  models: { local: { endpoint: "ep-FIRST", agents: ["codex"] } },
  defaultModelId: "local",
};
const second: ArkConnection = {
  ...first,
  id: "ark-z",
  models: {
    local: { endpoint: "ep-SECOND", agents: ["opencode", "codex"] },
  },
  defaultModelId: "local",
};

test.each([false, true])(
  "connection-qualified aliases resolve before and after migration: %s",
  (migrated) => {
    const originals = { [first.id]: first, [second.id]: second };
    const connections = migrated ? normalizeArkConnections(originals).connections : originals;
    expect(
      resolveArkModel({ connections, connectionId: second.id, agent: "codex" }).connection.endpoint,
    ).toBe("ep-SECOND");
    for (const modelId of ["local", "ep-SECOND", "paseo-ark/local", "paseo-ark/ep-SECOND"]) {
      const selection = resolveArkModel({
        connections,
        connectionId: second.id,
        providerId: `${second.id}-opencode`,
        agent: "opencode",
        modelId,
      });
      expect(selection.modelId).toBe("local~ep-SECOND");
      expect(selection.connection.id).toBe(first.id);
      expect(selection.connection.endpoint).toBe("ep-SECOND");
    }
  },
);

test("explicit canonical selection also works through a preserved old command", () => {
  const connections = normalizeArkConnections({
    [first.id]: first,
    [second.id]: second,
  }).connections;
  expect(
    resolveArkModel({
      connections,
      connectionId: second.id,
      agent: "codex",
      modelId: "local~ep-SECOND",
    }).connection.endpoint,
  ).toBe("ep-SECOND");
});

test("unknown, wrong Agent/provider and empty model sets fail closed", () => {
  const input = {
    connections: { [first.id]: first },
    connectionId: first.id,
    agent: "codex" as const,
  };
  expect(() => resolveArkModel({ ...input, modelId: "ep-first" })).toThrow("Unknown");
  expect(() => resolveArkModel({ ...input, modelId: "local", agent: "opencode" })).toThrow(
    "unsupported",
  );
  expect(() => resolveArkModel({ ...input, providerId: "ark-z-codex" })).toThrow("binding");
  expect(() =>
    resolveArkModel({ ...input, connections: { [first.id]: { ...first, models: {} } } }),
  ).toThrow("no models");
});

test("native selectors are removed without dropping unrelated config", () => {
  expect(
    extractArkModelArguments([
      "app-server",
      "--model=one",
      "-mtwo",
      "-c",
      'model="three"',
      "--config=model='four'",
      "-cmodel=five",
      "-c",
      "effort=high",
    ]),
  ).toEqual({
    modelIds: ["one", "two", "three", "four", "five"],
    args: ["app-server", "-c", "effort=high"],
  });
});

test("short selectors with equals cannot become a later raw native override", () => {
  expect(extractArkModelArguments(["-m=one", '-c=model="two"'])).toEqual({
    modelIds: ["one", "two"],
    args: [],
  });
});
test.each([
  { args: ["--model"] },
  { args: ["-m", "--bad"] },
  { args: ["--model="] },
  { args: ["-c", 'model=""'] },
])("malformed selector rejects: $args", ({ args }) => {
  expect(() => extractArkModelArguments(args)).toThrow();
});
