// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentProfile } from "@getpaseo/protocol/messages";
import type { ModelScenario } from "@getpaseo/protocol/model-scenarios";
import { useAgentProfilePicker } from "./use-profile-default-picker";
import * as defaults from "./profile-default-store";
import { useProfileDefaultInitialValues } from "./use-profile-default-initial-values";
import type { ProfileDefaultPreferences } from "./profile-default-preferences";

const state = vi.hoisted(() => ({
  profiles: [
    { id: "a", name: "A", provider: "codex", model: "same" },
    { id: "b", name: "B", provider: "codex", model: "same" },
    { id: "hidden", name: "Hidden", provider: "claude" },
  ] as AgentProfile[],
  modelScenarioSupported: true,
  modelScenarios: [] as ModelScenario[],
}));
vi.mock("../internal/use-agent-profiles", () => ({
  useAgentProfiles: () => ({ profiles: state.profiles, isSupported: true }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: [] }),
}));
vi.mock("@/hooks/use-form-preferences", () => ({
  useFormPreferences: () => ({ updatePreferences: async () => {} }),
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({
    config: { modelScenarios: state.modelScenarios },
    isLoading: false,
    patchConfig: async () => undefined,
  }),
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string | null, feature: string) =>
    feature === "modelScenarios" && state.modelScenarioSupported,
}));
vi.mock("@/stores/session-store", () => ({ useSessionStore: () => null }));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: vi.fn() }) }));
vi.mock("../agent-profile-editor", () => ({ useAgentProfileEditor: vi.fn() }));
vi.mock("../internal/agent-profile-glyph", () => ({ AgentProfileGlyph: vi.fn() }));
vi.mock("../settings/agent-profiles-section", () => ({ AgentProfilesSection: vi.fn() }));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {} },
}));

let service: defaults.ProfileDefaultPreferencesService;
let stored: ProfileDefaultPreferences;
beforeEach(async () => {
  for (const profile of state.profiles) {
    if (profile.id === "b") profile.model = "same";
  }
  state.modelScenarioSupported = true;
  state.modelScenarios = [];
  stored = {
    profileDefaultsByServer: { host: { mode: "remember-last", lastProfileId: "a" } },
  };
  service = new defaults.ProfileDefaultPreferencesService({
    read: async () => stored,
    write: async (value) => {
      stored = value;
    },
  });
  await service.load();
  vi.spyOn(defaults, "useProfileDefaultPreferences").mockImplementation(() => ({
    ...service.getSnapshot(),
    updatePreferences: service.update,
  }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("original Profile selector defaults", () => {
  it("remembers B selected through the original callback even when A has identical settings", async () => {
    const apply = vi.fn();
    const target = { kind: "draft" as const, controls: { applyProfile: apply } };
    const picker = renderHook(() =>
      useAgentProfilePicker({ serverId: "host", availableProviders: ["codex"], target }),
    );
    act(() => picker.result.current?.applyProfile("b"));
    expect(apply).toHaveBeenCalledExactlyOnceWith({
      provider: "codex",
      modelId: "same",
      modeId: "",
      thinkingOptionId: "",
      options: {},
      systemPrompt: "",
    });
    await vi.waitFor(() =>
      expect(service.getSnapshot().preferences.profileDefaultsByServer?.host?.lastProfileId).toBe(
        "b",
      ),
    );
    const reloaded = new defaults.ProfileDefaultPreferencesService({
      read: async () => stored,
      write: async () => {},
    });
    await reloaded.load();
    const fresh = renderHook(() =>
      useProfileDefaultInitialValues({
        serverId: "host",
        isVisible: true,
        preferences: reloaded.getSnapshot().preferences,
        isPreferencesLoading: false,
        entries: [{ provider: "codex", enabled: true, status: "ready", models: [], modes: [] }],
      }),
    );
    expect(fresh.result.current.initialValues?.model).toBe("same");
    expect(service.getSnapshot().preferences.profileDefaultsByServer?.host?.lastProfileId).toBe(
      "b",
    );
    for (const profile of state.profiles) {
      if (profile.id === "b") profile.model = "edited-b";
    }
    const later = renderHook(() =>
      useProfileDefaultInitialValues({
        serverId: "host",
        isVisible: true,
        preferences: service.getSnapshot().preferences,
        isPreferencesLoading: false,
        entries: [{ provider: "codex", enabled: true, status: "ready", models: [], modes: [] }],
      }),
    );
    expect(later.result.current.initialValues?.model).toBe("edited-b");
    for (const profile of state.profiles) {
      if (profile.id === "b") profile.model = "same";
    }
  });

  it("keeps callback identity and uses the current Host, catalog and application target", async () => {
    const first = vi.fn();
    const next = vi.fn();
    const picker = renderHook(
      ({ serverId, apply }) =>
        useAgentProfilePicker({
          serverId,
          availableProviders: ["codex"],
          target: { kind: "draft", controls: { applyProfile: apply } },
        }),
      { initialProps: { serverId: "host", apply: first } },
    );
    const callback = picker.result.current!.applyProfile;
    picker.rerender({ serverId: "other", apply: next });
    expect(picker.result.current!.applyProfile).toBe(callback);
    act(() => {
      callback("missing");
      callback("hidden");
      callback("b");
    });
    expect(first).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
    await vi.waitFor(() =>
      expect(service.getSnapshot().preferences.profileDefaultsByServer).toEqual({
        host: { mode: "remember-last", lastProfileId: "a" },
        other: { mode: "remember-last", lastProfileId: "b" },
      }),
    );
  });

  it("records the original selection without replacing a fixed default", async () => {
    await service.update(() => ({
      profileDefaultsByServer: { host: { mode: "fixed", fixedProfileId: "a" } },
    }));
    const apply = vi.fn();
    const picker = renderHook(() =>
      useAgentProfilePicker({
        serverId: "host",
        availableProviders: ["codex"],
        target: { kind: "draft", controls: { applyProfile: apply } },
      }),
    );
    act(() => picker.result.current?.applyProfile("b"));
    await vi.waitFor(() =>
      expect(stored.profileDefaultsByServer?.host).toEqual({
        mode: "fixed",
        fixedProfileId: "a",
        lastProfileId: "b",
      }),
    );
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("offers model scenarios and applies the primary candidate snapshot without changing the profile default", async () => {
    state.modelScenarios = [
      {
        id: "fast",
        name: "快速场景",
        provider: "codex",
        model: "gpt-5",
        thinkingOptionId: "high",
        speed: "priority",
        planMode: true,
      },
      {
        id: "hidden-scenario",
        name: "隐藏场景",
        provider: "claude",
        model: "opus",
        thinkingOptionId: null,
      },
    ];
    const apply = vi.fn();
    const picker = renderHook(() =>
      useAgentProfilePicker({
        serverId: "host",
        availableProviders: ["codex"],
        target: { kind: "draft", controls: { applyProfile: apply } },
      }),
    );
    const rows = picker.result.current?.rows ?? [];
    expect(rows.filter((row) => row.kind === "modelScenario")).toEqual([
      expect.objectContaining({
        id: "model-scenario:fast",
        provider: "codex",
        modelId: "gpt-5",
        name: "快速场景",
        kind: "modelScenario",
      }),
    ]);
    act(() => picker.result.current?.applyProfile("model-scenario:fast"));
    expect(apply).toHaveBeenCalledExactlyOnceWith({
      provider: "codex",
      modelId: "gpt-5",
      modeId: "",
      thinkingOptionId: "high",
      options: { service_tier: "priority", plan_mode: true },
      systemPrompt: "",
    });
    await Promise.resolve();
    expect(service.getSnapshot().preferences.profileDefaultsByServer?.host?.lastProfileId).toBe(
      "a",
    );
  });

  it("hides model scenarios when the host does not support them", () => {
    state.modelScenarioSupported = false;
    state.modelScenarios = [
      {
        id: "fast",
        name: "快速场景",
        provider: "codex",
        model: "gpt-5",
        thinkingOptionId: null,
      },
    ];
    const picker = renderHook(() =>
      useAgentProfilePicker({
        serverId: "host",
        availableProviders: ["codex"],
        target: { kind: "draft", controls: { applyProfile: vi.fn() } },
      }),
    );
    expect(picker.result.current?.rows.some((row) => row.kind === "modelScenario")).toBe(false);
  });
});
