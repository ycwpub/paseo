// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentProfile } from "@getpaseo/protocol/messages";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { useProfileDefaultInitialValues } from "./use-profile-default-initial-values";
import {
  resolveAgentForm,
  INITIAL_AGENT_FORM_RESOLUTION,
  INITIAL_USER_MODIFIED,
} from "@/provider-selection/resolve-agent-form";

const catalog = vi.hoisted(() => ({ profiles: null as AgentProfile[] | null, supported: true }));
vi.mock("../internal/use-agent-profiles", () => ({
  useAgentProfiles: () => ({ profiles: catalog.profiles, isSupported: catalog.supported }),
}));
const profile: AgentProfile = {
  id: "p",
  name: "P",
  provider: "codex",
  model: "chosen",
  options: { web: true },
  systemPrompt: "Profile instructions",
};
const entries = [{ provider: "codex", status: "ready" }] as ProviderSnapshotEntry[];
const preferences = {
  profileDefaultsByServer: { h: { mode: "fixed" as const, fixedProfileId: "p" } },
};
afterEach(cleanup);

describe("fresh composer Profile seed", () => {
  it("waits for Profile/provider hydration before publishing the initial selection", () => {
    catalog.profiles = null;
    catalog.supported = true;
    const input = {
      serverId: "h",
      isVisible: true,
      preferences,
      isPreferencesLoading: false,
      entries,
    };
    const hook = renderHook(() => useProfileDefaultInitialValues(input));
    expect(hook.result.current.isLoading).toBe(true);
    catalog.profiles = [profile];
    input.entries = [{ provider: "codex", status: "loading" }] as ProviderSnapshotEntry[];
    hook.rerender();
    expect(hook.result.current.isLoading).toBe(true);
    input.entries = entries;
    hook.rerender();
    expect(hook.result.current.initialValues).toMatchObject({ provider: "codex", model: "chosen" });
    expect(hook.result.current.providerOptions).toEqual({ web: true });
    expect(hook.result.current.initialValues?.systemPrompt).toBe("Profile instructions");
    const initial = {
      form: {
        provider: null,
        model: "",
        modeId: "",
        thinkingOptionId: "",
        systemPrompt: "",
      },
      userModified: INITIAL_USER_MODIFIED,
      resolution: INITIAL_AGENT_FORM_RESOLUTION,
    };
    const next = resolveAgentForm(initial, {
      type: "COMPLETE_RESOLUTION",
      initialValues: hook.result.current.initialValues,
      preferences: {},
      providerModelsByProvider: new Map([
        ["codex", [{ provider: "codex", id: "chosen", label: "Chosen" }]],
      ]),
      allowedProviderMap: new Map([
        [
          "codex",
          { id: "codex", label: "Codex", description: "", defaultModeId: "auto", modes: [] },
        ],
      ]),
    });
    expect(next.form).toMatchObject({ provider: "codex", model: "chosen" });
  });

  it("does not overwrite an explicit launch or reapply defaults to an existing composer", () => {
    catalog.profiles = [profile];
    const input = {
      serverId: "h",
      isVisible: true,
      preferences,
      isPreferencesLoading: false,
      entries,
      initialValues: { provider: "claude", model: "explicit" },
    };
    const hook = renderHook(() => useProfileDefaultInitialValues(input));
    expect(hook.result.current.initialValues).toBe(input.initialValues);
    expect(hook.result.current.providerOptions).toBeUndefined();
    const fresh = renderHook(
      ({ values }) =>
        useProfileDefaultInitialValues({ ...input, initialValues: undefined, preferences: values }),
      { initialProps: { values: preferences } },
    );
    catalog.profiles = [{ ...profile, model: "edited" }];
    fresh.rerender({ values: preferences });
    expect(fresh.result.current.initialValues?.model).toBe("chosen");
  });

  it("re-resolves for a fresh session and another Host without carrying identity", () => {
    catalog.profiles = [profile];
    const hook = renderHook(
      ({ visible, serverId }) =>
        useProfileDefaultInitialValues({
          serverId,
          isVisible: visible,
          preferences,
          isPreferencesLoading: false,
          entries,
        }),
      { initialProps: { visible: true, serverId: "h" } },
    );
    expect(hook.result.current.initialValues?.model).toBe("chosen");
    hook.rerender({ visible: false, serverId: "h" });
    catalog.profiles = [{ ...profile, model: "edited" }];
    hook.rerender({ visible: true, serverId: "h" });
    expect(hook.result.current.initialValues?.model).toBe("edited");
    hook.rerender({ visible: true, serverId: "other" });
    expect(hook.result.current.initialValues).toBeUndefined();
  });
});
