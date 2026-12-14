import { expect, test } from "vitest";
import { resolveProviderModelManagementPatch } from "./provider-model-management-patch.js";

test("legacy array patches keep replacement semantics and absent patches stay absent", () => {
  const current = {
    claude: { excludedModels: ["old"], additionalModels: [{ id: "old", label: "Old" }] },
  };
  const patch = { claude: { excludedModels: [], additionalModels: [] } };
  expect(resolveProviderModelManagementPatch(current, patch)).toEqual(patch);
  expect(resolveProviderModelManagementPatch(current, undefined)).toBeUndefined();
  expect(current.claude.excludedModels).toEqual(["old"]);
});

test("atomic exclusions are idempotent, apply after replacements and let removal win", () => {
  const current = { claude: { excludedModels: ["old"] } };
  const patch = {
    claude: {
      excludedModels: ["replacement"],
      addExcludedModels: ["new", "new", "replacement"],
      removeExcludedModels: ["replacement", "absent"],
      modelLabels: { kept: "Label" },
    },
  };
  const expected = { claude: { excludedModels: ["new"], modelLabels: { kept: "Label" } } };
  expect(resolveProviderModelManagementPatch(current, patch)).toEqual(expected);
  expect(
    resolveProviderModelManagementPatch(expected, { claude: { addExcludedModels: ["new"] } }),
  ).toEqual({ claude: { excludedModels: ["new"] } });
  expect(patch.claude.excludedModels).toEqual(["replacement"]);
});

test("readd never overwrites configured models or adds an empty additionalModels field", () => {
  const current = { claude: { models: [{ id: "profile", label: "Latest", description: "Kept" }] } };
  expect(
    resolveProviderModelManagementPatch(current, {
      claude: {
        removeExcludedModels: ["profile"],
        addAdditionalModels: [{ id: "profile", label: "Stale" }],
      },
    }),
  ).toEqual({ claude: { excludedModels: [] } });
  expect(current.claude.models[0].description).toBe("Kept");
});

test("additional model operations merge by stable ID, preserve metadata and handle new providers", () => {
  const latest = { id: "extra", label: "Latest", metadata: { kept: true } };
  const current = { claude: { additionalModels: [latest] } };
  const newModel = { id: "new", label: "First", metadata: { kept: true } };
  const patch = {
    claude: {
      addAdditionalModels: [
        { id: "extra", label: "Stale" },
        newModel,
        { id: "new", label: "Duplicate" },
      ],
    },
    custom: { addExcludedModels: ["hidden"], addAdditionalModels: [newModel] },
  };
  expect(resolveProviderModelManagementPatch(current, patch)).toEqual({
    claude: { additionalModels: [latest, newModel] },
    custom: { excludedModels: ["hidden"], additionalModels: [newModel] },
  });
  expect(current.claude.additionalModels).toEqual([latest]);
});
