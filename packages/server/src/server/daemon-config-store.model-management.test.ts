import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { DaemonConfigStore, applyMutableProviderConfigToOverrides } from "./daemon-config-store.js";
import { loadPersistedConfig } from "./persisted-config.js";
import {
  buildModelExclusionPatch,
  buildModelReaddPatch,
} from "../../../app/src/provider-settings/internal/provider-model-management.js";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

test("management patches preserve provider config through persistence and readd", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "ordinary-provider-management-"));
  homes.push(home);
  const provider = {
    extends: "claude",
    label: "Remembered",
    command: ["claude-custom"],
    env: { CUSTOM: "kept" },
    options: { custom: "kept" },
    models: [{ id: "profile-id", label: "Profile" }],
    additionalModels: [{ id: "added-id", label: "Added" }],
    modelLabels: { "profile-id": "Daily", "added-id": "Extra" },
    shownModels: ["profile-id"],
    paseoTools: { enabled: false },
    enabled: false,
  };
  const store = new DaemonConfigStore(
    home,
    MutableDaemonConfigSchema.parse({
      mcp: { injectIntoAgents: false, enabled: true },
      providers: {},
    }),
  );
  await store.patch({ providers: { "ordinary-custom": provider } });
  await store.patch({
    providers: {
      "ordinary-custom": {
        modelLabels: { "profile-id": "Renamed" },
        excludedModels: ["added-id"],
        excluded: true,
      },
    },
  });
  await store.patch({ providers: { "ordinary-custom": { excluded: false, enabled: true } } });
  const expected = {
    ...provider,
    modelLabels: { "profile-id": "Renamed", "added-id": "Extra" },
    excludedModels: ["added-id"],
    excluded: false,
    enabled: true,
  };
  expect(store.get().providers["ordinary-custom"]).toEqual(expected);
  expect(loadPersistedConfig(home).agents?.providers?.["ordinary-custom"]).toEqual(expected);
  expect(
    applyMutableProviderConfigToOverrides(undefined, store.get().providers)?.["ordinary-custom"],
  ).toEqual(expected);
});

test("mutable management fields overlay without discarding base configuration", () => {
  expect(
    applyMutableProviderConfigToOverrides(
      {
        claude: { env: { KEEP: "yes" }, modelLabels: { haiku: "Small", sonnet: "Daily" } },
      },
      { claude: { modelLabels: { sonnet: "New" }, excludedModels: ["haiku"] } },
    ),
  ).toEqual({
    claude: {
      env: { KEEP: "yes" },
      modelLabels: { haiku: "Small", sonnet: "New" },
      excludedModels: ["haiku"],
    },
  });
});

async function createConcurrentStore() {
  const home = mkdtempSync(path.join(tmpdir(), "ordinary-provider-concurrency-"));
  homes.push(home);
  const store = new DaemonConfigStore(
    home,
    MutableDaemonConfigSchema.parse({
      mcp: { injectIntoAgents: false, enabled: true },
      providers: {},
    }),
  );
  await store.patch({
    providers: {
      "ordinary-custom": {
        extends: "claude",
        label: "Remembered",
        command: ["custom", "--arg"],
        env: { TOKEN: "kept" },
        options: { custom: "kept" },
        enabled: false,
        excluded: true,
        models: [{ id: "profile", label: "Profile", description: "Original profile" }],
        additionalModels: [{ id: "extra", label: "Extra", metadata: { retained: true } }],
        modelLabels: { profile: "Daily", extra: "Extra label" },
        excludedModels: ["existing"],
        shownModels: ["profile"],
      },
      unrelated: { label: "Unrelated", env: { KEEP: "yes" } },
    },
    metadataGeneration: { providers: [{ provider: "ordinary-custom", model: "profile" }] },
  });
  return { store, home, snapshot: store.get() };
}

test("concurrent exclusions retain both additions from the same caller snapshot", async () => {
  const { store, home, snapshot } = await createConcurrentStore();
  const provider = snapshot.providers["ordinary-custom"];
  const first = buildModelExclusionPatch("ordinary-custom", "first", provider, true);
  const second = buildModelExclusionPatch("ordinary-custom", "second", provider, true);
  await Promise.all([store.patch(first), store.patch(second)]);
  const expected = { ...provider, excludedModels: ["existing", "first", "second"] };
  expect(store.get().providers["ordinary-custom"]).toEqual(expected);
  expect(loadPersistedConfig(home).agents?.providers?.["ordinary-custom"]).toEqual(expected);
  expect(store.get().providers.unrelated).toEqual(snapshot.providers.unrelated);
  expect(store.get().metadataGeneration).toEqual(snapshot.metadataGeneration);
  expect(provider.excludedModels).toEqual(["existing"]);
});

test.each([false, true])(
  "concurrent exclusion and readd preserve unrelated tombstones (readd first: %s)",
  async (readdFirst) => {
    const { store, home, snapshot } = await createConcurrentStore();
    const provider = snapshot.providers["ordinary-custom"];
    const exclude = buildModelExclusionPatch("ordinary-custom", "new-exclusion", provider, true);
    const readd = buildModelReaddPatch(
      "ordinary-custom",
      { id: "existing", label: "Rediscovered", description: "Original discovery" },
      provider,
      true,
    );
    await Promise.all(
      (readdFirst ? [readd, exclude] : [exclude, readd]).map((p) => store.patch(p)),
    );
    const expected = {
      ...provider,
      excludedModels: ["new-exclusion"],
      additionalModels: [
        ...provider.additionalModels!,
        { id: "existing", label: "Rediscovered", description: "Original discovery" },
      ],
    };
    expect(store.get().providers["ordinary-custom"]).toEqual(expected);
    expect(loadPersistedConfig(home).agents?.providers?.["ordinary-custom"]).toEqual(expected);
    expect(store.get().providers.unrelated).toEqual(snapshot.providers.unrelated);
    expect(store.get().metadataGeneration).toEqual(snapshot.metadataGeneration);
  },
);

test("concurrent readds retain unrelated additions and the latest stable-ID metadata", async () => {
  const { store, home, snapshot } = await createConcurrentStore();
  const provider = snapshot.providers["ordinary-custom"];
  const readd = buildModelReaddPatch(
    "ordinary-custom",
    { id: "existing", label: "Stale discovery" },
    provider,
    true,
  );
  const other = buildModelReaddPatch(
    "ordinary-custom",
    { id: "other", label: "Other discovery", description: "Kept" },
    provider,
    true,
  );
  const latest = { id: "existing", label: "Latest", metadata: { retained: true } };
  await Promise.all([
    store.patch({
      providers: {
        "ordinary-custom": { additionalModels: [...provider.additionalModels!, latest] },
      },
    }),
    store.patch(other),
    store.patch(readd),
  ]);
  const expected = {
    ...provider,
    excludedModels: [],
    additionalModels: [
      ...provider.additionalModels!,
      latest,
      { id: "other", label: "Other discovery", description: "Kept" },
    ],
  };
  expect(store.get().providers["ordinary-custom"]).toEqual(expected);
  expect(loadPersistedConfig(home).agents?.providers?.["ordinary-custom"]).toEqual(expected);
});

test.each([false, true])(
  "same-ID exclusion and readd follow queue order (readd first: %s)",
  async (readdFirst) => {
    const { store, home, snapshot } = await createConcurrentStore();
    const provider = snapshot.providers["ordinary-custom"];
    const exclude = buildModelExclusionPatch("ordinary-custom", "existing", provider, true);
    const readd = buildModelReaddPatch(
      "ordinary-custom",
      { id: "existing", label: "Original" },
      provider,
      true,
    );
    await Promise.all(
      (readdFirst ? [readd, exclude] : [exclude, readd]).map((patch) => store.patch(patch)),
    );
    const expected = {
      ...provider,
      excludedModels: readdFirst ? ["existing"] : [],
      additionalModels: [...provider.additionalModels!, { id: "existing", label: "Original" }],
    };
    expect(store.get().providers["ordinary-custom"]).toEqual(expected);
    expect(loadPersistedConfig(home).agents?.providers?.["ordinary-custom"]).toEqual(expected);
    await store.patch(readd);
    expect(store.get().providers["ordinary-custom"].additionalModels).toEqual(
      expected.additionalModels,
    );
  },
);
