// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { ProfileDefaultSettings } from "./profile-default-settings";
import { ProfileDefaultPreferenceSchema } from "./profile-default-preferences";
import type { ProfileDefaultPreferences } from "./profile-default-preferences";
import type { ProfileDefaultUpdate } from "./profile-default-store";

const state = vi.hoisted(() => ({
  preferences: {} as ProfileDefaultPreferences,
  update: vi.fn(),
  profiles: [
    { id: "a", provider: "codex", name: "A" },
    { id: "b", provider: "claude", name: "B" },
  ],
}));
vi.mock("./profile-default-store", () => ({
  useProfileDefaultPreferences: () => ({
    preferences: state.preferences,
    isLoading: false,
    updatePreferences: state.update,
  }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({
    entries: [
      { provider: "codex", status: "ready" },
      { provider: "claude", status: "ready" },
    ],
  }),
}));
vi.mock("../internal/use-agent-profiles", () => ({
  useAgentProfiles: () => ({ profiles: state.profiles, isSupported: true }),
}));
afterEach(cleanup);
beforeEach(async () => {
  Object.assign(globalThis, { React });
  await i18n.changeLanguage("zh-CN");
});
describe("visible Profile default setting", () => {
  it("writes a valid fixed Profile ID, then switches to remember-last without erasing it", async () => {
    state.preferences = {};
    state.update.mockImplementation(async (update: ProfileDefaultUpdate) => {
      state.preferences = update(state.preferences);
      return state.preferences;
    });
    const view = render(<ProfileDefaultSettings serverId="host" />);
    fireEvent.click(view.getByTestId("profile-default-fixed"));
    await waitFor(() =>
      expect(state.preferences.profileDefaultsByServer?.host).toMatchObject({
        mode: "fixed",
        fixedProfileId: "a",
      }),
    );
    view.rerender(<ProfileDefaultSettings serverId="host" />);
    fireEvent.click(view.getByTestId("profile-default-pick-b"));
    await waitFor(() =>
      expect(state.preferences.profileDefaultsByServer?.host.fixedProfileId).toBe("b"),
    );
    view.rerender(<ProfileDefaultSettings serverId="host" />);
    fireEvent.click(view.getByTestId("profile-default-remember-last"));
    await waitFor(() =>
      expect(
        ProfileDefaultPreferenceSchema.parse(state.preferences.profileDefaultsByServer?.host),
      ).toMatchObject({ mode: "remember-last", fixedProfileId: "b" }),
    );
    expect(view.getByTestId("profile-default-settings").textContent).toContain("默认 Assistant");
  });
});
