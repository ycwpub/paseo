import { useCallback, useMemo, useState, type ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { AppearanceText as Text } from "@/appearance/text";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { getDesktopHost } from "@/desktop/host";
import { useAppSettings } from "@/hooks/use-settings";
import {
  normalizeBrowserNotificationPreferences,
  type BrowserNotificationPreferences,
} from "@/notifications/browser-preferences";
import {
  playBrowserNotificationSound,
  unlockBrowserNotificationAudio,
} from "@/notifications/browser-sound";
import { ensureOsNotificationPermission } from "@/utils/os-notifications";
import { settingsStyles } from "@/styles/settings";

const TOGGLES = [
  ["systemPopup", "System popups", "Use the existing browser notification and click navigation."],
  [
    "soundEnabled",
    "Notification sounds",
    "Play a local sound. Audio requires an interaction with this tab.",
  ],
  [
    "tabTitleBadge",
    "Background tab title count",
    "Returning to this tab clears the title count, not unread sessions.",
  ],
  [
    "sessionUnread",
    "Session unread reminders",
    "Keep unread sessions until you view them or they are archived.",
  ],
] as const;
const THEMES = ["chime", "soft", "crystal"] as const;
const CONTROL_ROW = { flexWrap: "wrap", gap: 8 } as const;
const CONTROL_LABEL = { flexBasis: "100%", marginRight: 0 } as const;

export function BrowserNotificationControls({
  value,
  disabled,
  onChange,
}: {
  value: BrowserNotificationPreferences;
  disabled: boolean;
  onChange: (patch: Partial<BrowserNotificationPreferences>) => void;
}) {
  const { t } = useTranslation();
  const label = (key: string, fallback: string) =>
    t(`settings.notifications.browser.${key}`, { defaultValue: fallback });
  const toggles = useMemo(
    () => ({
      systemPopup: (enabled: boolean) => onChange({ systemPopup: enabled }),
      soundEnabled: (enabled: boolean) => onChange({ soundEnabled: enabled }),
      tabTitleBadge: (enabled: boolean) => onChange({ tabTitleBadge: enabled }),
      sessionUnread: (enabled: boolean) => onChange({ sessionUnread: enabled }),
    }),
    [onChange],
  );
  const themes = useMemo(
    () => ({
      chime: () => onChange({ soundTheme: "chime" }),
      soft: () => onChange({ soundTheme: "soft" }),
      crystal: () => onChange({ soundTheme: "crystal" }),
    }),
    [onChange],
  );
  const backgroundOnly = useCallback(() => onChange({ popupWhen: "background_only" }), [onChange]);
  const inactiveSession = useCallback(
    () => onChange({ popupWhen: "inactive_session" }),
    [onChange],
  );
  const changeVolume = useCallback(
    (event: ChangeEvent<HTMLInputElement>) =>
      onChange({ soundVolume: Number(event.currentTarget.value) }),
    [onChange],
  );
  return (
    <View style={settingsStyles.card}>
      {TOGGLES.map(([key, title, hint], index) => (
        <View key={key} style={[settingsStyles.row, index > 0 ? settingsStyles.rowBorder : null]}>
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>{label(key, title)}</Text>
            <Text style={settingsStyles.rowHint}>{label(`${key}Hint`, hint)}</Text>
          </View>
          <Switch
            value={value[key]}
            onValueChange={toggles[key]}
            disabled={disabled}
            accessibilityLabel={label(key, title)}
            testID={`browser-notifications-${key}`}
          />
        </View>
      ))}
      <View style={[settingsStyles.row, settingsStyles.rowBorder, CONTROL_ROW]}>
        <View style={[settingsStyles.rowContent, CONTROL_LABEL]}>
          <Text style={settingsStyles.rowTitle}>{label("popupWhen", "Popup timing")}</Text>
          <Text style={settingsStyles.rowHint}>
            {label("popupWhenHint", "The session you are actively reading is always silent.")}
          </Text>
        </View>
        <Button
          size="sm"
          variant={value.popupWhen === "background_only" ? "default" : "outline"}
          disabled={disabled || !value.systemPopup}
          onPress={backgroundOnly}
          testID="browser-notifications-background-only"
        >
          {label("backgroundOnly", "Background only")}
        </Button>
        <Button
          size="sm"
          variant={value.popupWhen === "inactive_session" ? "default" : "outline"}
          disabled={disabled || !value.systemPopup}
          onPress={inactiveSession}
          testID="browser-notifications-inactive-session"
        >
          {label("inactiveSession", "Other sessions")}
        </Button>
      </View>
      <View style={[settingsStyles.row, settingsStyles.rowBorder, CONTROL_ROW]}>
        <View style={[settingsStyles.rowContent, CONTROL_LABEL]}>
          <Text style={settingsStyles.rowTitle}>{label("soundTheme", "Sound theme")}</Text>
        </View>
        {THEMES.map((theme) => (
          <Button
            key={theme}
            size="sm"
            variant={value.soundTheme === theme ? "default" : "outline"}
            disabled={disabled || !value.soundEnabled}
            onPress={themes[theme]}
            testID={`browser-notifications-theme-${theme}`}
          >
            {label(theme, theme[0].toUpperCase() + theme.slice(1))}
          </Button>
        ))}
      </View>
      <View style={[settingsStyles.row, settingsStyles.rowBorder, CONTROL_ROW]}>
        <View style={[settingsStyles.rowContent, CONTROL_LABEL]}>
          <Text style={settingsStyles.rowTitle}>{label("volume", "Sound volume")}</Text>
        </View>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={value.soundVolume}
          disabled={disabled || !value.soundEnabled}
          aria-label={label("volume", "Sound volume")}
          onChange={changeVolume}
          data-testid="browser-notifications-volume"
        />
        <Text style={settingsStyles.rowHint}>{Math.round(value.soundVolume * 100)}%</Text>
      </View>
    </View>
  );
}

export function BrowserNotificationsSection() {
  const { t } = useTranslation();
  const { settings, updateSettings } = useAppSettings();
  const [permission, setPermission] = useState("idle");
  const [preview, setPreview] = useState("idle");
  const onChange = useCallback(
    (patch: Partial<BrowserNotificationPreferences>) => {
      void updateSettings((current) => ({
        browserNotifications: normalizeBrowserNotificationPreferences({
          ...current.browserNotifications,
          ...patch,
        }),
      }));
    },
    [updateSettings],
  );
  const requestPermission = useCallback(() => {
    void ensureOsNotificationPermission().then((granted) =>
      setPermission(granted ? "granted" : "unavailable"),
    );
  }, []);
  const previewSound = useCallback(() => {
    void unlockBrowserNotificationAudio()
      .then(() =>
        playBrowserNotificationSound(
          settings.browserNotifications.soundTheme,
          "finished",
          settings.browserNotifications.soundVolume,
        ),
      )
      .then((played) => setPreview(played ? "played" : "unavailable"));
  }, [settings.browserNotifications]);
  if (getDesktopHost()?.notification?.sendNotification) return null;
  let status = "";
  if (permission === "unavailable" || preview === "unavailable")
    status = t("settings.notifications.browser.unavailable", {
      defaultValue: "Browser permission or audio unavailable",
    });
  else if (permission === "granted")
    status = t("settings.notifications.browser.allowed", {
      defaultValue: "Browser popups allowed",
    });
  else if (preview === "played")
    status = t("settings.notifications.browser.played", { defaultValue: "Sound preview played" });
  return (
    <SettingsSection
      title={t("settings.notifications.browser.title", {
        defaultValue: "Browser Notifications",
      })}
      testID="browser-notifications-section"
    >
      <BrowserNotificationControls
        value={settings.browserNotifications}
        onChange={onChange}
        disabled={!settings.notifications.enabled}
      />
      <View style={[settingsStyles.row, CONTROL_ROW]}>
        <Button
          size="sm"
          variant="outline"
          onPress={requestPermission}
          disabled={!settings.notifications.enabled}
          testID="browser-notifications-permission"
        >
          {t("settings.notifications.browser.permission", {
            defaultValue: "Allow browser popups",
          })}
        </Button>
        <Button
          size="sm"
          variant="outline"
          onPress={previewSound}
          disabled={
            !settings.notifications.enabled ||
            !settings.browserNotifications.soundEnabled ||
            settings.browserNotifications.soundVolume === 0
          }
          testID="browser-notifications-preview"
        >
          {t("settings.notifications.browser.preview", {
            defaultValue: "Preview sound",
          })}
        </Button>
        <Text
          style={settingsStyles.rowHint}
          accessibilityLiveRegion="polite"
          testID="browser-notifications-status"
        >
          {status}
        </Text>
      </View>
    </SettingsSection>
  );
}
