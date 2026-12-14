import { expect, it, vi } from "vitest";
import type { ArkConnection, ArkConnectionResult } from "@getpaseo/protocol/ark-models";
import { createArkMultiForm, initialArkValues, parseArkMultiValues } from "./ark-multi-form";
import { createManagementForm } from "./management-form";

const connection: ArkConnection = {
  id: "ark-saved",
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
it("sends the opened baseline and retains input on a configuration conflict", async () => {
  const opened = structuredClone(connection);
  const form = createArkMultiForm(opened);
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
it("owns the selected provider identity and display independently of live catalog objects", () => {
  const form = createArkMultiForm();
  const target = { ...connection };
  form.selectProvider(target);
  target.providerName = "Catalog changed";
  expect(form.getState().providerTarget).toEqual({ id: "ark-saved", label: "Saved provider" });
  expect(form.getState().values.providerName).toBe("Saved provider");
  form.selectProvider();
  expect(form.getState().providerTarget.id).toBe("new");
  expect(form.getState().values.endpoint).toBe("");
});
it("keeps duplicate labels and merges new model Agent bindings", () => {
  const values = {
    ...initialArkValues(connection, "add-model"),
    endpoint: "ep-one",
    name: "Overwrite",
    agents: ["claude" as const],
  };
  const result = parseArkMultiValues(values, connection, "add-model");
  expect(result.success).toBe(true);
  if (!result.success) return;
  expect(result.data.models?.one).toMatchObject({ name: "One", agents: ["codex", "claude"] });
  expect(result.data.models?.two.name).toBe("Two");
});
it("does not overwrite another saved model when an edit selects its endpoint", () => {
  const result = parseArkMultiValues(
    { ...initialArkValues(connection, "edit", "one"), endpoint: "ep-two", name: "Overwrite" },
    connection,
    "edit",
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
it("ignores late Ark results after close and preserves saved result identity", async () => {
  const form = createArkMultiForm(connection, "add-model");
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
