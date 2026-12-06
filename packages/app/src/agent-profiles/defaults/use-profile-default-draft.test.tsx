// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentProfile } from "@getpaseo/protocol/messages";
import type { ProfileDefaultPreferences } from "./profile-default-preferences";
import { useProfileDefaultAgentInputDraft } from "./use-profile-default-draft";

const state = vi.hoisted(() => ({
  serverId: "host",
  baseLoading: true,
  preferencesLoading: false,
  apply: vi.fn(),
  selectModel: vi.fn(),
  text: "",
  hydrated: true,
  profiles: null as AgentProfile[] | null,
  preferences: {
    profileDefaultsByServer: { host: { mode: "fixed", fixedProfileId: "p" } },
  } as ProfileDefaultPreferences,
}));
vi.mock("@/composer/draft/input-draft", () => ({
  useAgentInputDraft: () => ({
    textSource: { getSnapshot: () => state.text, subscribe: () => () => undefined },
    attachments: [],
    isHydrated: state.hydrated,
    composerState: {
      selectedServerId: state.serverId,
      isModelLoading: state.baseLoading,
      agentControls: { onApplyAgentProfile: state.apply, onSelectModel: state.selectModel },
    },
  }),
}));
vi.mock("./profile-default-store", () => ({
  useProfileDefaultPreferences: () => ({
    preferences: state.preferences,
    isLoading: state.preferencesLoading,
  }),
}));
vi.mock("../internal/use-agent-profiles", () => ({
  useAgentProfiles: () => ({ profiles: state.profiles, isSupported: true }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: [{ provider: "codex", status: "ready" }] }),
}));
afterEach(cleanup);
beforeEach(() => {
  state.serverId = "host";
  state.baseLoading = true;
  state.apply.mockClear();
  state.profiles = null;
  state.text = "";
  state.hydrated = true;
});
describe("Profile defaults through existing draft application", () => {
  it("waits for hydration and base resolution, applies once, and includes runtime features", () => {
    const hook = renderHook(() =>
      useProfileDefaultAgentInputDraft({
        draftKey: "fresh",
        composer: { initialServerId: "host", lockedWorkingDir: "/repo" },
      }),
    );
    expect(hook.result.current.composerState?.isModelLoading).toBe(true);
    expect(state.apply).not.toHaveBeenCalled();
    state.profiles = [
      {
        id: "p",
        name: "P",
        provider: "codex",
        model: "chosen",
        options: { web: true },
        systemPrompt: "Profile instructions",
      },
    ];
    hook.rerender();
    expect(state.apply).not.toHaveBeenCalled();
    state.baseLoading = false;
    hook.rerender();
    expect(state.apply).toHaveBeenCalledExactlyOnceWith({
      provider: "codex",
      modelId: "chosen",
      modeId: "",
      thinkingOptionId: "",
      options: { web: true },
      systemPrompt: "Profile instructions",
    });
    expect(hook.result.current.composerState?.isModelLoading).toBe(false);
    state.profiles = [{ ...state.profiles[0], model: "edited" }];
    hook.rerender();
    expect(state.apply).toHaveBeenCalledTimes(1);
  });
  it("keeps explicit launches and removed-profile fallback on the existing form path", () => {
    state.profiles = [{ id: "p", name: "P", provider: "codex" }];
    state.baseLoading = false;
    const hook = renderHook(() =>
      useProfileDefaultAgentInputDraft({
        draftKey: "explicit",
        composer: { initialServerId: "host", initialValues: { provider: "claude" } },
      }),
    );
    expect(state.apply).not.toHaveBeenCalled();
    expect(hook.result.current.composerState?.isModelLoading).toBe(false);
    state.profiles = [];
    const fallback = renderHook(() =>
      useProfileDefaultAgentInputDraft({
        draftKey: "removed",
        composer: { initialServerId: "host" },
      }),
    );
    expect(fallback.result.current.composerState?.isModelLoading).toBe(false);
    expect(state.apply).not.toHaveBeenCalled();
  });
  it("does not carry a seeded Profile into another Host", () => {
    state.profiles = [{ id: "p", name: "P", provider: "codex" }];
    state.baseLoading = false;
    const hook = renderHook(() =>
      useProfileDefaultAgentInputDraft({
        draftKey: "switch",
        composer: { initialServerId: state.serverId },
      }),
    );
    expect(state.apply).toHaveBeenCalledTimes(1);
    state.serverId = "other";
    hook.rerender();
    expect(state.apply).toHaveBeenCalledTimes(1);
    expect(hook.result.current.composerState?.isModelLoading).toBe(false);
  });
  it("reapplies the current preference for a new draft in the same retained component", () => {
    state.profiles = [{ id: "p", name: "P", provider: "codex", model: "first" }];
    state.baseLoading = false;
    const hook = renderHook(
      ({ draftKey }) =>
        useProfileDefaultAgentInputDraft({
          draftKey,
          composer: { initialServerId: "host" },
        }),
      { initialProps: { draftKey: "one" } },
    );
    expect(state.apply).toHaveBeenCalledTimes(1);
    state.profiles = [{ ...state.profiles[0], model: "next" }];
    hook.rerender({ draftKey: "two" });
    expect(state.apply).toHaveBeenCalledTimes(2);
    expect(state.apply.mock.lastCall?.[0].modelId).toBe("next");
  });
  it("does not seed hidden forms or restored drafts and never changes draft text", () => {
    state.baseLoading = false;
    state.profiles = [{ id: "p", name: "P", provider: "codex" }];
    const hidden = renderHook(() =>
      useProfileDefaultAgentInputDraft({
        draftKey: "hidden",
        composer: { initialServerId: "host", isVisible: false },
      }),
    );
    expect(hidden.result.current.isProfileDefaultLoading).toBe(false);
    expect(state.apply).not.toHaveBeenCalled();
    state.hydrated = false;
    const restored = renderHook(() =>
      useProfileDefaultAgentInputDraft({
        draftKey: "restored",
        composer: { initialServerId: "host" },
      }),
    );
    expect(restored.result.current.isProfileDefaultLoading).toBe(true);
    state.hydrated = true;
    state.text = "unsent existing text";
    restored.rerender();
    expect(restored.result.current.textSource.getSnapshot()).toBe("unsent existing text");
    expect(restored.result.current.isProfileDefaultLoading).toBe(false);
    expect(state.apply).not.toHaveBeenCalled();
  });
  it("keeps a user's model choice made before default Profile hydration", () => {
    const hook = renderHook(() =>
      useProfileDefaultAgentInputDraft({
        draftKey: "manual",
        composer: { initialServerId: "host" },
      }),
    );
    act(() => hook.result.current.composerState?.agentControls.onSelectModel("manual"));
    expect(state.selectModel).toHaveBeenCalledWith("manual");
    state.profiles = [{ id: "p", name: "P", provider: "codex", model: "default" }];
    state.baseLoading = false;
    hook.rerender();
    expect(state.apply).not.toHaveBeenCalled();
    expect(hook.result.current.isProfileDefaultLoading).toBe(false);
  });
});
