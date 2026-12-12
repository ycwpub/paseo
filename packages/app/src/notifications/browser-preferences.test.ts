import { describe, expect, it } from "vitest";
import {
  DEFAULT_BROWSER_NOTIFICATION_PREFERENCES,
  normalizeBrowserNotificationPreferences,
  evaluateBrowserNotification,
} from "./browser-preferences";

describe("browser notification preferences", () => {
  it("defaults old settings and rejects malformed values without enabling invalid themes", () => {
    expect(normalizeBrowserNotificationPreferences(undefined)).toEqual(
      DEFAULT_BROWSER_NOTIFICATION_PREFERENCES,
    );
    expect(
      normalizeBrowserNotificationPreferences({
        soundVolume: 9,
        soundTheme: "unknown",
        soundEnabled: "false",
      }),
    ).toEqual({ ...DEFAULT_BROWSER_NOTIFICATION_PREFERENCES, soundVolume: 1 });
    expect(normalizeBrowserNotificationPreferences({ soundVolume: null }).soundVolume).toBe(0.45);
    expect(normalizeBrowserNotificationPreferences({ soundVolume: -1 }).soundVolume).toBe(0);
  });

  it("silences the actively read session and keeps inactive-session sound independent of popup permission", () => {
    const prefs = DEFAULT_BROWSER_NOTIFICATION_PREFERENCES;
    expect(evaluateBrowserNotification(prefs, true, true)).toEqual({
      markUnread: false,
      updateTitle: false,
      popup: false,
      sound: false,
    });
    expect(evaluateBrowserNotification(prefs, true, false)).toEqual({
      markUnread: true,
      updateTitle: false,
      popup: true,
      sound: true,
    });
    expect(
      evaluateBrowserNotification({ ...prefs, popupWhen: "background_only" }, true, false).popup,
    ).toBe(false);
    expect(
      evaluateBrowserNotification({ ...prefs, systemPopup: false, soundVolume: 0 }, false, false),
    ).toEqual({
      markUnread: true,
      updateTitle: true,
      popup: false,
      sound: false,
    });
  });
});
