import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { Switch } from "@/components/ui/switch";
import { useHostFeature } from "@/runtime/host-features";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { useWecomChannel, type UseWecomChannelResult } from "./use-wecom-channel";
import type { LarkChannelDetailNavigation } from "./lark-channel-section";

export function WecomChannelSection({
  serverId,
  onDetailNavigationChange,
}: {
  serverId: string;
  onDetailNavigationChange?: (navigation: LarkChannelDetailNavigation | null) => void;
}) {
  const { t } = useTranslation();
  const supported = useHostFeature(serverId, "wecomChannel");
  const channel = useWecomChannel(serverId, supported);
  const [botId, setBotId] = useState("");
  const [secret, setSecret] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const configured = Boolean(channel.config?.botId);
  const canKeepSecret = Boolean(channel.config?.hasSecret && botId.trim() === channel.config.botId);
  const title = t(configured ? "settings.wecom.editTitle" : "settings.wecom.addTitle");
  const unavailable =
    channel.isLoading || channel.isMutating || !channel.isConnected || Boolean(channel.error);
  const handleBack = useCallback(() => {
    if (saving) return;
    setEditing(false);
    setSecret("");
    setError(null);
  }, [saving]);

  useEffect(() => {
    onDetailNavigationChange?.(editing ? { title, onBack: handleBack } : null);
    return () => onDetailNavigationChange?.(null);
  }, [editing, handleBack, onDetailNavigationChange, title]);

  const handleOpenEditor = useCallback(() => {
    setBotId(channel.config?.botId ?? "");
    setEnabled(channel.config?.botId ? channel.config.enabled : true);
    setSecret("");
    setError(null);
    setEditing(true);
  }, [channel.config]);
  const handleSave = useCallback(async () => {
    if (saving) return;
    setError(null);
    if (!botId.trim()) {
      setError(t("settings.wecom.botIdRequired"));
      return;
    }
    if (!secret.trim() && !canKeepSecret) {
      setError(t("settings.wecom.secretRequired"));
      return;
    }
    setSaving(true);
    try {
      await channel.configure({
        botId: botId.trim(),
        secret: secret.trim() || undefined,
        enabled,
      });
      setEditing(false);
      setSecret("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  }, [botId, canKeepSecret, channel, enabled, saving, secret, t]);
  const savePressed = useCallback(() => void handleSave(), [handleSave]);
  const handleEnabledChange = useCallback(
    (value: boolean) => {
      setError(null);
      void channel.setEnabled(value).catch((reason) => {
        setError(reason instanceof Error ? reason.message : String(reason));
      });
    },
    [channel],
  );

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

  if (editing) {
    return (
      <SettingsSection title={title} testID="host-page-wecom-editor">
        <View style={styles.formCard}>
          <Field label={t("settings.wecom.botIdLabel")} testID="host-page-wecom-bot-id">
            <FormTextInput
              initialValue={botId}
              onChangeText={setBotId}
              placeholder={t("settings.wecom.botIdPlaceholder")}
              editable={!saving}
            />
          </Field>
          <Field
            label={t("settings.wecom.secretLabel")}
            hint={canKeepSecret ? t("settings.wecom.secretKeepHint") : undefined}
            testID="host-page-wecom-secret"
          >
            <FormTextInput
              initialValue={secret}
              onChangeText={setSecret}
              placeholder={
                canKeepSecret
                  ? t("settings.wecom.secretMasked")
                  : t("settings.wecom.secretPlaceholder")
              }
              secureTextEntry
              editable={!saving}
            />
          </Field>
          <View style={settingsStyles.row}>
            <Text style={settingsStyles.rowTitle}>{t("settings.wecom.enabledLabel")}</Text>
            <Switch
              value={enabled}
              onValueChange={setEnabled}
              disabled={saving}
              accessibilityLabel={t("settings.wecom.enabledLabel")}
            />
          </View>
          {error && <Text style={settingsStyles.rowError}>{error}</Text>}
          <Button
            variant="default"
            onPress={savePressed}
            disabled={saving || unavailable}
            testID="host-page-wecom-save"
          >
            {t(configured ? "settings.wecom.saveChanges" : "settings.wecom.save")}
          </Button>
        </View>
      </SettingsSection>
    );
  }

  return (
    <WecomChannelOverview
      channel={channel}
      configured={configured}
      unavailable={unavailable}
      error={error}
      onEdit={handleOpenEditor}
      onEnabledChange={handleEnabledChange}
    />
  );
}

function WecomChannelOverview({
  channel,
  configured,
  unavailable,
  error,
  onEdit,
  onEnabledChange,
}: {
  channel: UseWecomChannelResult;
  configured: boolean;
  unavailable: boolean;
  error: string | null;
  onEdit: () => void;
  onEnabledChange: (value: boolean) => void;
}) {
  const { t } = useTranslation();
  const addAction = useMemo(
    () =>
      !configured ? (
        <Button
          size="sm"
          variant="outline"
          onPress={onEdit}
          disabled={unavailable}
          testID="host-page-wecom-add"
        >
          {t("settings.wecom.addTitle")}
        </Button>
      ) : undefined,
    [configured, onEdit, t, unavailable],
  );
  return (
    <SettingsSection
      title={t("settings.wecom.title")}
      testID="host-page-wecom-overview"
      trailing={addAction}
    >
      <View style={settingsStyles.card}>
        <View style={[settingsStyles.row, styles.row]}>
          <View style={[settingsStyles.rowContent, styles.content]}>
            <Text style={settingsStyles.rowTitle}>{t("settings.wecom.botTitle")}</Text>
            {configured ? (
              <>
                <Text style={settingsStyles.rowHint}>
                  {t("settings.wecom.botId")}: {channel.config?.botId}
                </Text>
                <Text style={settingsStyles.rowHint}>
                  {t("settings.wecom.secretStatus")}:{" "}
                  {t(
                    channel.config?.hasSecret
                      ? "settings.wecom.configured"
                      : "settings.wecom.notConfigured",
                  )}
                </Text>
              </>
            ) : (
              <Text style={settingsStyles.rowHint}>{t("settings.wecom.empty")}</Text>
            )}
            {channel.error ? (
              <Text style={settingsStyles.rowError}>{channel.error.message}</Text>
            ) : null}
            {error ? <Text style={settingsStyles.rowError}>{error}</Text> : null}
          </View>
          {configured && (
            <View style={styles.actions}>
              <Button
                size="sm"
                variant="outline"
                onPress={onEdit}
                disabled={unavailable}
                testID="host-page-wecom-edit"
              >
                {t("settings.wecom.edit")}
              </Button>
              <Switch
                value={channel.config?.enabled ?? false}
                onValueChange={onEnabledChange}
                disabled={unavailable}
                accessibilityLabel={t("settings.wecom.enabledLabel")}
                testID="host-page-wecom-enabled-switch"
              />
            </View>
          )}
        </View>
      </View>
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  formCard: {
    gap: theme.spacing[4],
  },
  row: { flexWrap: "wrap", gap: theme.spacing[3] },
  content: { flexBasis: 160, minWidth: 0 },
  actions: {
    alignItems: "center",
    flexDirection: "row",
    gap: theme.spacing[2],
    maxWidth: "100%",
  },
}));
