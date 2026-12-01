// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftAgentControlsProps } from "@/composer/agent-controls";
import type { ProfileDefaultPreferences } from "./profile-default-preferences";
import type { ProfileDefaultUpdate } from "./profile-default-store";
import { ProfileDefaultComposerControl } from "./profile-default-composer-control";

const state = vi.hoisted(() => ({
  preferences: {} as ProfileDefaultPreferences,
  apply: vi.fn(),
  choose: null as ((id: string) => void) | null,
  profiles: [{ id: "p", name: "P", provider: "codex" }],
}));
vi.mock("@/components/ui/combobox", () => ({
  Combobox: ({ onSelect }: { onSelect: (id: string) => void }) => {
    state.choose = onSelect;
    return null;
  },
}));
vi.mock("../internal/use-agent-profiles", () => ({
  useAgentProfiles: () => ({ profiles: state.profiles }),
}));
vi.mock("../internal/use-agent-profile-picker", () => ({
  useAgentProfilePicker: () => ({ rows: state.profiles, applyProfile: state.apply }),
}));
vi.mock("./profile-default-store", () => ({
  useProfileDefaultPreferences: () => ({
    preferences: state.preferences,
    updatePreferences: async (update: ProfileDefaultUpdate) => {
      state.preferences = update(state.preferences);
      return state.preferences;
    },
  }),
}));
afterEach(cleanup);
const controls = {
  modelSelectorProviders: [{ id: "codex" }],
  onApplyAgentProfile: vi.fn(),
} as unknown as DraftAgentControlsProps;
beforeEach(() => {
  Object.assign(globalThis, { React });
  state.apply.mockClear();
  state.preferences = {
    profileDefaultsByServer: { host: { mode: "fixed", fixedProfileId: "fixed" } },
  };
});
describe("owned composer Profile selection", () => {
  it("records the chosen Profile ID and delegates to the existing picker without replacing fixed settings", () => {
    render(<ProfileDefaultComposerControl serverId="host" controls={controls} />);
    act(() => state.choose?.("missing"));
    expect(state.apply).not.toHaveBeenCalled();
    act(() => state.choose?.("p"));
    expect(state.apply).toHaveBeenCalledExactlyOnceWith("p");
    expect(state.preferences.profileDefaultsByServer?.host).toEqual({
      mode: "fixed",
      fixedProfileId: "fixed",
      lastProfileId: "p",
    });
  });
});
