// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentProfile } from "@getpaseo/protocol/messages";
import type { ProfileDefaultPreferences } from "./profile-default-preferences";
import type { ProfileDefaultUpdate } from "./profile-default-store";
import { usePickedProfileRecorder } from "./use-picked-profile-recorder";

afterEach(cleanup);
describe("remember-last selection event", () => {
  it("retains a stable callback while recording the actual Profile ID in the current Host", async () => {
    let preferences: ProfileDefaultPreferences = {};
    const update = async (change: ProfileDefaultUpdate) => {
      preferences = change(preferences);
      return preferences;
    };
    const profile: AgentProfile = { id: "p", name: "P", provider: "codex" };
    const hook = renderHook(({ serverId }) => usePickedProfileRecorder(serverId, update), {
      initialProps: { serverId: "one" },
    });
    const callback = hook.result.current;
    callback(profile);
    hook.rerender({ serverId: "two" });
    expect(hook.result.current).toBe(callback);
    callback({ ...profile, id: "other" });
    expect(preferences.profileDefaultsByServer).toMatchObject({
      one: { lastProfileId: "p" },
      two: { lastProfileId: "other" },
    });
  });
});
