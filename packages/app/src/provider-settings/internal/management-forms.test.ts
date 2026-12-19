import { expect, it, vi } from "vitest";
import type { ArkConnection, ArkConnectionResult } from "@getpaseo/protocol/ark-models";
import { createManagementForm } from "./management-form";
import {
  createArkProviderForm,
  initialArkProviderValues,
  parseArkProviderValues,
} from "./ark-provider-form";
import { createArkModelForm, initialArkModelValues, parseArkModelValues } from "./ark-model-form";

const connection: ArkConnection = {
  id: "ark-saved",
  providerType: "ark",
  providerName: "Saved provider",
  endpoint: "ep-one",
  api_key: "ARK_KEY",
  base_url: "https://ark.example/api/v3",
  wire_api: "responses",
  agents: ["codex"],
  addTerminal: false,
  defaultModelId: "one",
  models: {
    one: { endpoint: "ep-one", name: "One", agents: ["codex"] },
    two: { endpoint: "ep-two", name: "Two", agents: ["codex"] },
  },
};
it("sends the opened provider baseline and retains input on a configuration conflict", async () => {
  const opened = structuredClone(connection);
  const form = createArkProviderForm(opened);
  opened.models!.two.name = "External replacement";
  form.change("providerName", "My unsaved input");
  const execute = vi.fn(async () => {
    throw new Error("Ark connection changed on disk");
  });
  const saved = vi.fn();
  await form.run("save", execute, saved, String, () => "conflict");
  expect(execute).toHaveBeenCalledWith(
    "save",
    expect.objectContaining({ providerName: "My unsaved input", models: connection.models }),
    connection,
  );
  expect(form.getState()).toMatchObject({
    values: { providerName: "My unsaved input" },
    error: "conflict",
    busy: null,
  });
  expect(saved).not.toHaveBeenCalled();
});
it("keeps duplicate labels and merges new model Agent bindings", () => {
  const values = {
    ...initialArkModelValues(undefined, connection.agents),
    endpoint: "ep-one",
    name: "Overwrite",
    agents: ["claude" as const],
  };
  const result = parseArkModelValues(values, connection);
  expect(result.success).toBe(true);
  if (!result.success) return;
  expect(result.data.models?.one).toMatchObject({ name: "One", agents: ["codex", "claude"] });
  expect(result.data.models?.two.name).toBe("Two");
});
it("does not overwrite another saved model when an edit selects its endpoint", () => {
  const result = parseArkModelValues(
    {
      ...initialArkModelValues(connection.models!.one, connection.agents),
      endpoint: "ep-two",
      name: "Overwrite",
    },
    connection,
    "one",
  );
  expect(result.success).toBe(true);
  if (!result.success) return;
  expect(result.data.models?.two.name).toBe("Two");
  expect(result.data.models?.one.name).toBe("One");
});
it("validates before sending, blocks duplicate submits, and suppresses late success after close", async () => {
  const form = createManagementForm({ name: "" }, (values) =>
    values.name ? {} : { name: "Required" },
  );
  const saved = vi.fn();
  let finish!: () => void;
  const operation = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  await form.submit(operation, String, saved);
  expect(operation).not.toHaveBeenCalled();
  form.change("name", "Name");
  const first = form.submit(operation, String, saved);
  await form.submit(operation, String, saved);
  expect(operation).toHaveBeenCalledOnce();
  form.close();
  finish();
  await first;
  expect(saved).not.toHaveBeenCalled();
});
it("notifies success once for an active management form", async () => {
  const form = createManagementForm({ name: "Name" }, () => ({}));
  const saved = vi.fn();
  await form.submit(async () => {}, String, saved);
  expect(saved).toHaveBeenCalledOnce();
});
it("round-trips the Ark overload auto-continue interval through provider and model forms", () => {
  const parsed = parseArkProviderValues(
    { ...initialArkProviderValues(connection), overloadAutoContinueSeconds: "120" },
    connection,
  );
  expect(parsed.success).toBe(true);
  if (!parsed.success) return;
  expect(parsed.data.overloadAutoContinueSeconds).toBe(120);
  expect(
    parseArkModelValues(
      { ...initialArkModelValues(connection.models!.one, connection.agents), endpoint: "ep-one" },
      { ...parsed.data, id: connection.id },
      "one",
    ),
  ).toMatchObject({ success: true, data: { overloadAutoContinueSeconds: 120 } });
  const invalid = parseArkProviderValues(
    { ...initialArkProviderValues(connection), overloadAutoContinueSeconds: "0" },
    connection,
  );
  expect(invalid.success).toBe(false);
  if (!invalid.success) expect(invalid.issues[0]?.path).toEqual(["overloadAutoContinueSeconds"]);
  const blank = parseArkProviderValues(initialArkProviderValues(connection), connection);
  expect(blank).toMatchObject({ success: true, data: { overloadAutoContinueSeconds: undefined } });
});
it("round-trips Ark model TPM and max concurrency limits and rejects invalid input", () => {
  const values = {
    ...initialArkModelValues(undefined, connection.agents),
    endpoint: "ep-limited",
    name: "Limited",
    tokensPerMinute: "120000",
    maxConcurrency: "3",
  };
  const parsed = parseArkModelValues(values, connection);
  expect(parsed.success).toBe(true);
  if (!parsed.success) return;
  expect(parsed.data.models?.["ep-limited"]).toMatchObject({
    tokensPerMinute: 120000,
    maxConcurrency: 3,
  });
  const restored = initialArkModelValues(parsed.data.models?.["ep-limited"], connection.agents);
  expect(restored).toMatchObject({ tokensPerMinute: "120000", maxConcurrency: "3" });
  const blank = parseArkModelValues(
    { ...values, tokensPerMinute: "", maxConcurrency: "" },
    connection,
  );
  expect(blank).toMatchObject({
    success: true,
    data: {
      models: {
        "ep-limited": { tokensPerMinute: undefined, maxConcurrency: undefined },
      },
    },
  });
  const invalidConcurrency = parseArkModelValues({ ...values, maxConcurrency: "0" }, connection);
  expect(invalidConcurrency.success).toBe(false);
  if (!invalidConcurrency.success) {
    expect(invalidConcurrency.issues.some((issue) => issue.path.includes("maxConcurrency"))).toBe(
      true,
    );
  }
});
it("ignores late Ark results after close and preserves saved result identity", async () => {
  const form = createArkModelForm(connection);
  form.change("endpoint", "ep-three");
  let finish!: (value: ArkConnectionResult) => void;
  const execute = vi.fn(
    () =>
      new Promise<ArkConnectionResult>((resolve) => {
        finish = resolve;
      }),
  );
  const saved = vi.fn();
  const pending = form.run("save", execute, saved, (key) => key, String);
  form.close();
  finish({
    saved: true,
    connections: { saved: connection },
    providerIds: [],
    connectionId: "saved",
  });
  await pending;
  expect(saved).not.toHaveBeenCalled();
});
