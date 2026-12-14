import { describe, expect, test } from "vitest";
import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import {
  buildModelRenamePatch,
  buildModelExclusionPatch,
  buildModelReaddPatch,
  buildProviderExclusionPatch,
  getOrdinaryProviderNativeSyncSupport,
} from "./provider-model-management";
import { buildCatalogProviderPatch } from "./provider-catalog-patch";
import { getAcpProviderCatalog } from "@/hooks/use-acp-provider-catalog";

type ProviderConfig = MutableDaemonConfig["providers"][string];
const saved: ProviderConfig = {
  label: "Remembered",
  extends: "acp",
  command: ["custom", "--arg"],
  env: { TOKEN: "kept" },
  options: { custom: "kept" },
  enabled: false,
  excluded: true,
  models: [{ id: "profile", label: "Profile" }],
  additionalModels: [{ id: "extra", label: "Extra" }],
  modelLabels: { profile: "Daily", extra: "Extra label" },
  excludedModels: ["extra", "native"],
  shownModels: ["profile"],
};

describe("ordinary model management patches", () => {
  test("gates rename and both exclusions on the host capability", () => {
    expect(() => buildModelRenamePatch("claude", "sonnet", "Daily", false)).toThrow(
      "Update the host",
    );
    expect(() => buildModelExclusionPatch("claude", "sonnet", saved, false)).toThrow(
      "Update the host",
    );
    expect(() => buildProviderExclusionPatch("claude", false)).toThrow("Update the host");
    expect(() =>
      buildModelReaddPatch("claude", { id: "native", label: "Native" }, saved, false),
    ).toThrow("Update the host");
  });

  test("renames only the selected stable ID and rejects blank labels", () => {
    expect(buildModelRenamePatch("claude", "sonnet", " Daily ", true)).toEqual({
      providers: { claude: { modelLabels: { sonnet: "Daily" } } },
    });
    expect(() => buildModelRenamePatch("claude", "sonnet", " ", true)).toThrow();
  });

  test("exclusion sends only an atomic tombstone addition regardless of the caller snapshot", () => {
    expect(buildModelExclusionPatch("claude", "extra", saved, true)).toEqual({
      providers: { claude: { addExcludedModels: ["extra"] } },
    });
    expect(buildModelExclusionPatch("claude", "profile", saved, true)).toEqual({
      providers: { claude: { addExcludedModels: ["profile"] } },
    });
    expect(buildModelExclusionPatch("claude", "profile", undefined, true)).toEqual({
      providers: { claude: { addExcludedModels: ["profile"] } },
    });
    expect(buildProviderExclusionPatch("claude", true)).toEqual({
      providers: { claude: { excluded: true } },
    });
  });

  test("readding an existing model clears only its exclusion and retains labels and models", () => {
    expect(
      buildModelReaddPatch("claude", { id: "extra", label: "New label" }, saved, true),
    ).toEqual({
      providers: {
        claude: {
          removeExcludedModels: ["extra"],
          addAdditionalModels: [{ id: "extra", label: "New label" }],
        },
      },
    });
    expect(
      buildModelReaddPatch("claude", { id: "profile", label: "New label" }, saved, true),
    ).toEqual({
      providers: {
        claude: {
          removeExcludedModels: ["profile"],
          addAdditionalModels: [{ id: "profile", label: "New label" }],
        },
      },
    });
  });

  test("readding a discovered model preserves existing additions and never changes modelLabels", () => {
    expect(buildModelReaddPatch("claude", { id: "native", label: "Native" }, saved, true)).toEqual({
      providers: {
        claude: {
          removeExcludedModels: ["native"],
          addAdditionalModels: [{ id: "native", label: "Native" }],
        },
      },
    });
    expect(saved.excludedModels).toEqual(["extra", "native"]);
  });

  test("catalog readd preserves saved custom command, labels, models and other settings", () => {
    const entry = getAcpProviderCatalog().find((candidate) => candidate.id === "amp-acp")!;
    const patch = buildCatalogProviderPatch(entry, () => true, saved);
    expect(patch).toEqual({ providers: { "amp-acp": { enabled: true, excluded: false } } });
    expect({ ...saved, ...patch.providers?.[entry.id] }).toEqual({
      ...saved,
      enabled: true,
      excluded: false,
    });
    expect(
      buildCatalogProviderPatch(entry, () => false, saved).providers?.[entry.id],
    ).toMatchObject({ label: entry.title, command: entry.command });
    expect(buildCatalogProviderPatch(entry, () => true).providers?.[entry.id]).toMatchObject({
      label: entry.title,
      excluded: false,
    });
  });

  test.each(["builtin", "custom", undefined] as const)(
    "ordinary native synchronization is explicitly unsupported for source %s",
    (source) => {
      expect(getOrdinaryProviderNativeSyncSupport(source)).toEqual({
        status: "unsupported",
        source: source ?? "unknown",
        reason: expect.stringMatching(/native.*unavailable.*Paseo/i),
      });
    },
  );
});
