import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { Switch } from "@/components/ui/switch";
import { useHostFeature } from "@/runtime/host-features";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { useWecomChannel } from "./use-wecom-channel";

function formatStatus(config: { botId: string; enabled: boolean; hasSecret: boolean }) {
  return config.botId || "-";
}

export function WecomChannelSection({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const supported = useHostFeature(serverId, "wecomChannel");
  const channel = useWecomChannel(serverId, supported);
  const [botId, setBotId] = useState("");
  const [secret, setSecret] = useState("");
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    if (channel.config) {
      setBotId(channel.config.botId);
      setEnabled(channel.config.enabled);
    }
  }, [channel.config]);

  const handleSave = useCallback(() => {
    void channel.configure({
      botId: botId.trim() || undefined,
      secret: secret.trim() || undefined,
      enabled,
    });
  }, [botId, channel, enabled, secret]);

  if (!supported) {
    return (
      <SettingsSection title={t("settings.wecom.title")}>
        <View style={settingsStyles.card}>
          <View style={settingsStyles.row}>
            <Text style={settingsStyles.rowHint}>{t("settings.wecom.upgrade")}</Text>
          </View>
        </View>
      </SettingsSection>
    );
  }

  const mutationError = channel.mutationError?.message ?? null;

  return (
    <SettingsSection title={t("settings.wecom.title")}>
      <View style={settingsStyles.card}>
        <View style={settingsStyles.row}>
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>{t("settings.wecom.statusTitle")}</Text>
            <Text style={settingsStyles.rowHint}>
              {t("settings.wecom.botId")}:{" "}
              {formatStatus(channel.config ?? { botId, enabled, hasSecret: false })}
            </Text>
            <Text style={settingsStyles.rowHint}>
              {t("settings.wecom.secretStatus")}:{" "}
              {channel.config?.hasSecret
                ? t("settings.wecom.configured")
                : t("settings.wecom.notConfigured")}
            </Text>
            {channel.error ? (
              <Text style={settingsStyles.rowError}>{channel.error.message}</Text>
            ) : null}
            {mutationError ? <Text style={settingsStyles.rowError}>{mutationError}</Text> : null}
          </View>
          <Switch
            value={enabled}
            onValueChange={setEnabled}
            disabled={channel.isMutating || !channel.isConnected}
            accessibilityLabel={t("settings.wecom.enabledLabel")}
            testID="host-page-wecom-enabled-switch"
          />
        </View>
      </View>

      <View style={styles.formCard}>
        <Field label={t("settings.wecom.botIdLabel")} testID="host-page-wecom-bot-id">
          <FormTextInput
            initialValue={botId}
            resetKey={`wecom-bot-id:${channel.config?.botId ?? ""}`}
            onChangeText={setBotId}
            placeholder={t("settings.wecom.botIdPlaceholder")}
          />
        </Field>
        <Field
          label={t("settings.wecom.secretLabel")}
          hint={channel.config?.hasSecret ? t("settings.wecom.secretKeepHint") : undefined}
          testID="host-page-wecom-secret"
        >
          <FormTextInput
            initialValue={secret}
            resetKey={`wecom-secret:${channel.config?.hasSecret ? "configured" : ""}`}
            onChangeText={setSecret}
            placeholder={
              channel.config?.hasSecret
                ? t("settings.wecom.secretMasked")
                : t("settings.wecom.secretPlaceholder")
            }
            secureTextEntry
          />
        </Field>
        <Button
          variant="default"
          onPress={handleSave}
          disabled={channel.isMutating || !channel.isConnected}
          testID="host-page-wecom-save"
        >
          {t("settings.wecom.save")}
        </Button>
      </View>
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  formCard: {
    gap: theme.spacing[4],
  },
}));
