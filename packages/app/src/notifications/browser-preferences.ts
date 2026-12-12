export type NotificationSoundTheme = "chime" | "soft" | "crystal";

export interface BrowserNotificationPreferences {
  systemPopup: boolean;
  popupWhen: "background_only" | "inactive_session";
  soundEnabled: boolean;
  soundTheme: NotificationSoundTheme;
  soundVolume: number;
  tabTitleBadge: boolean;
  sessionUnread: boolean;
}

export const DEFAULT_BROWSER_NOTIFICATION_PREFERENCES: BrowserNotificationPreferences = {
  systemPopup: true,
  popupWhen: "inactive_session",
  soundEnabled: true,
  soundTheme: "chime",
  soundVolume: 0.45,
  tabTitleBadge: true,
  sessionUnread: true,
};

export function normalizeBrowserNotificationPreferences(
  raw: unknown,
): BrowserNotificationPreferences {
  const defaults = DEFAULT_BROWSER_NOTIFICATION_PREFERENCES;
  if (!raw || typeof raw !== "object") return { ...defaults };
  const value = raw as Partial<BrowserNotificationPreferences>;
  return {
    systemPopup: typeof value.systemPopup === "boolean" ? value.systemPopup : defaults.systemPopup,
    popupWhen: value.popupWhen === "background_only" ? "background_only" : "inactive_session",
    soundEnabled:
      typeof value.soundEnabled === "boolean" ? value.soundEnabled : defaults.soundEnabled,
    soundTheme:
      value.soundTheme === "soft" || value.soundTheme === "crystal" ? value.soundTheme : "chime",
    soundVolume:
      typeof value.soundVolume === "number" && Number.isFinite(value.soundVolume)
        ? Math.max(0, Math.min(1, value.soundVolume))
        : defaults.soundVolume,
    tabTitleBadge:
      typeof value.tabTitleBadge === "boolean" ? value.tabTitleBadge : defaults.tabTitleBadge,
    sessionUnread:
      typeof value.sessionUnread === "boolean" ? value.sessionUnread : defaults.sessionUnread,
  };
}

export function evaluateBrowserNotification(
  prefs: BrowserNotificationPreferences,
  focused: boolean,
  viewing: boolean,
) {
  const reading = focused && viewing;
  return {
    markUnread: !reading && prefs.sessionUnread,
    updateTitle: !focused && prefs.tabTitleBadge,
    popup: !reading && prefs.systemPopup && (prefs.popupWhen === "inactive_session" || !focused),
    sound: !reading && prefs.soundEnabled && prefs.soundVolume > 0,
  };
}
