import { useCallback, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { SettingsSwitch } from "@/components/settings";
import { useAppSettings } from "@/hooks/use-settings";
import { APP_SETTINGS_QUERY_KEY, type AppSettings } from "@/hooks/use-settings/storage";

export function TextAssistVisibilitySetting() {
  const { t } = useTranslation();
  const { settings, isLoading, updateSettings } = useAppSettings();
  const queryClient = useQueryClient();
  const [savingTextAssist, setSavingTextAssist] = useState(false);
  const [textAssistSaveFailed, setTextAssistSaveFailed] = useState(false);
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
    <SettingsSwitch
      label={t("settings.general.showTextAssist.label")}
      hint={t("settings.general.showTextAssist.description")}
      value={isLoading ? null : settings.showTextAssist}
      onValueChange={changeTextAssist}
      disabled={isLoading || savingTextAssist}
      error={textAssistSaveFailed ? t("settings.general.showTextAssist.saveError") : undefined}
    />
  );
}
