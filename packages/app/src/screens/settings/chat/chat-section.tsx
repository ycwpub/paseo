import { useCallback, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import {
  SettingsCard,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@/components/settings";
import { isNative } from "@/constants/platform";
import { useAppSettings, type ChatDisplay } from "@/hooks/use-settings";
import { APP_SETTINGS_QUERY_KEY, type AppSettings } from "@/hooks/use-settings/storage";

const CHAT_DISPLAYS: readonly ChatDisplay[] = ["full", "collapseToolCalls", "collapseTurns"];

export function ChatSection() {
  const { t } = useTranslation();
  const { settings, isLoading, updateSettings } = useAppSettings();
  const queryClient = useQueryClient();
  const [savingTextAssist, setSavingTextAssist] = useState(false);
  const [textAssistSaveFailed, setTextAssistSaveFailed] = useState(false);

  const chatDisplayOptions = useMemo(
    () =>
      CHAT_DISPLAYS.map((value) => ({
        value,
        label: t(`settings.general.chatDisplay.options.${value}`),
      })),
    [t],
  );

  const changeChatDisplay = useCallback(
    (chatDisplay: ChatDisplay) => void updateSettings({ chatDisplay }),
    [updateSettings],
  );
  const changeAutoExpandReasoning = useCallback(
    (autoExpandReasoning: boolean) => void updateSettings({ autoExpandReasoning }),
    [updateSettings],
  );
  const changeChatOutline = useCallback(
    (chatOutlineEnabled: boolean) => void updateSettings({ chatOutlineEnabled }),
    [updateSettings],
  );
  const changeTextAssist = useCallback(
    (showTextAssist: boolean) => {
      const previous = settings.showTextAssist;
      setTextAssistSaveFailed(false);
      setSavingTextAssist(true);
      void updateSettings({ showTextAssist })
        .catch(() => {
          queryClient.setQueryData<AppSettings>(APP_SETTINGS_QUERY_KEY, (current) =>
            current ? { ...current, showTextAssist: previous } : current,
          );
          setTextAssistSaveFailed(true);
        })
        .finally(() => setSavingTextAssist(false));
    },
    [settings.showTextAssist, updateSettings, queryClient],
  );

  return (
    <View>
      <SettingsSection title={t("settings.appearance.detailLevel.title")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("settings.general.showTextAssist.label")}
            hint={t("settings.general.showTextAssist.description")}
            value={isLoading ? null : settings.showTextAssist}
            onValueChange={changeTextAssist}
            disabled={isLoading || savingTextAssist}
            error={
              textAssistSaveFailed ? t("settings.general.showTextAssist.saveError") : undefined
            }
          />
          <SettingsSwitch
            label={t("settings.general.autoExpandReasoning.label")}
            hint={t("settings.general.autoExpandReasoning.description")}
            value={settings.autoExpandReasoning}
            onValueChange={changeAutoExpandReasoning}
          />
          <SettingsSelect
            label={t("settings.general.chatDisplay.label")}
            hint={t("settings.general.chatDisplay.description")}
            value={settings.chatDisplay}
            options={chatDisplayOptions}
            onValueChange={changeChatDisplay}
          />
          {isNative ? null : (
            <SettingsSwitch
              label={t("settings.appearance.chatOutline.title")}
              hint={t("settings.appearance.chatOutline.description")}
              value={settings.chatOutlineEnabled}
              onValueChange={changeChatOutline}
            />
          )}
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
