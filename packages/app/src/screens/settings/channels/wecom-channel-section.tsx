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
import { useHostRuntimeClient, useHostRuntimeSnapshot } from "@/runtime/host-runtime";
import { useQueryClient } from "@tanstack/react-query";
import { wecomChannelQueryKey } from "@/data/lark-channel";
import { WecomOnboardingPage } from "./wecom-onboarding-page";
import { useWecomLiveStatus } from "./use-wecom-onboarding";
import { wecomOnboardingTitle } from "./wecom-onboarding-model";
import type { WecomChannelConfig } from "@getpaseo/protocol/messages";
import { WecomManagementSection } from "./wecom-management-section";

export function WecomChannelSection({
  serverId,
  onDetailNavigationChange,
}: {
  serverId: string;
  onDetailNavigationChange?: (navigation: LarkChannelDetailNavigation | null) => void;
}) {
  const snapshot = useHostRuntimeSnapshot(serverId);
  const managed = useHostFeature(serverId, "wecomChannelManagement");
  if (managed)
    return (
      <WecomManagementSection
        key={`${serverId}:${snapshot?.clientGeneration ?? 0}`}
        serverId={serverId}
        onDetailNavigationChange={onDetailNavigationChange}
      />
    );
  return (
    <WecomChannelContent
      key={`${serverId}:${snapshot?.clientGeneration ?? 0}`}
      serverId={serverId}
      onDetailNavigationChange={onDetailNavigationChange}
    />
  );
}

function WecomChannelContent({
  serverId,
  onDetailNavigationChange,
}: {
  serverId: string;
  onDetailNavigationChange?: (navigation: LarkChannelDetailNavigation | null) => void;
}) {
  const { t } = useTranslation();
  const supported = useHostFeature(serverId, "wecomChannel");
  const applicationSupported = useHostFeature(serverId, "wecomBotApplication");
  const client = useHostRuntimeClient(serverId);
  const queryClient = useQueryClient();
  const channel = useWecomChannel(serverId, supported);
  const live = useWecomLiveStatus(serverId, applicationSupported, channel.config?.botId);
  const [applying, setApplying] = useState(false);
  const [continuationId, setContinuationId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [allowedUsers, setAllowedUsers] = useState("");
  const [botId, setBotId] = useState("");
  const [secret, setSecret] = useState("");
  const [secretRevision, setSecretRevision] = useState(0);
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
    if (applying) return;
    onDetailNavigationChange?.(editing ? { title, onBack: handleBack } : null);
    return () => onDetailNavigationChange?.(null);
  }, [applying, editing, handleBack, onDetailNavigationChange, title]);

  const closeApplication = useCallback(() => {
    setApplying(false);
    void queryClient.invalidateQueries({ queryKey: wecomChannelQueryKey(serverId) });
  }, [queryClient, serverId]);
  const continueApplication = useCallback(
    (id: string) => {
      setContinuationId(id);
      closeApplication();
    },
    [closeApplication],
  );
  const openApplication = useCallback(() => setApplying(true), []);

  const handleOpenEditor = useCallback(() => {
    setBotId(channel.config?.botId ?? "");
    setEnabled(channel.config?.botId ? channel.config.enabled : true);
    setSecret("");
    setName(channel.config?.name ?? "");
    setAllowedUsers(
      (
        channel.config?.allowedUsers ??
        (channel.config?.ownerUserId ? [channel.config.ownerUserId] : [])
      ).join("\n"),
    );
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
    const users = [
      ...new Set(
        allowedUsers
          .split(/[\s,]+/u)
          .map((value) => value.trim())
          .filter(Boolean),
      ),
    ];
    if (applicationSupported && users.includes("*")) {
      setError("允许账号不能使用 *，请填写具体企业微信用户 ID");
      return;
    }
    setSaving(true);
    try {
      await channel.configure({
        botId: botId.trim(),
        secret: secret.trim() || undefined,
        enabled,
        ...(applicationSupported ? { name: name.trim(), allowedUsers: users } : {}),
      });
      setEditing(false);
      setSecret("");
    } catch (reason) {
      setSecret("");
      setSecretRevision((value) => value + 1);
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  }, [
    allowedUsers,
    applicationSupported,
    botId,
    canKeepSecret,
    channel,
    enabled,
    name,
    saving,
    secret,
    t,
  ]);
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

  if (applying && applicationSupported && client) {
    return (
      <WecomOnboardingPage
        serverId={serverId}
        client={client}
        config={channel.config}
        initialApplicationId={continuationId}
        onBack={closeApplication}
        onContinue={continueApplication}
        onDetailNavigationChange={onDetailNavigationChange}
      />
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
              accessibilityLabel={t("settings.wecom.botIdLabel")}
              editable={!saving}
            />
          </Field>
          {applicationSupported ? (
            <WecomPermissionFields
              name={name}
              setName={setName}
              allowedUsers={allowedUsers}
              setAllowedUsers={setAllowedUsers}
              saving={saving}
              config={channel.config}
            />
          ) : null}
          <Field
            label={t("settings.wecom.secretLabel")}
            hint={canKeepSecret ? t("settings.wecom.secretKeepHint") : undefined}
            testID="host-page-wecom-secret"
          >
            <FormTextInput
              initialValue={secret}
              resetKey={secretRevision}
              onChangeText={setSecret}
              accessibilityLabel={t("settings.wecom.secretLabel")}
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
      applicationSupported={applicationSupported}
      onApply={openApplication}
      statusMessage={live.message}
      continuationId={continuationId}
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
  applicationSupported,
  onApply,
  statusMessage,
  continuationId,
}: {
  channel: UseWecomChannelResult;
  configured: boolean;
  unavailable: boolean;
  error: string | null;
  onEdit: () => void;
  onEnabledChange: (value: boolean) => void;
  applicationSupported: boolean;
  onApply: () => void;
  statusMessage: string | null | undefined;
  continuationId: string | null;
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
                <WecomConfiguredDetails
                  config={channel.config}
                  applicationSupported={applicationSupported}
                  statusMessage={statusMessage}
                />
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
            {!applicationSupported ? (
              <Text style={settingsStyles.rowHint}>更新主机后可一键申请机器人</Text>
            ) : null}
            {continuationId ? (
              <Text selectable style={settingsStyles.rowHint}>
                续办任务 ID：{continuationId}（同一管理身份下保留 24 小时）
              </Text>
            ) : null}
            {applicationSupported ? (
              <Button variant="secondary" onPress={onApply} disabled={unavailable}>
                {wecomOnboardingTitle(channel.config)}
              </Button>
            ) : null}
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

function WecomPermissionFields({
  name,
  setName,
  allowedUsers,
  setAllowedUsers,
  saving,
  config,
}: {
  name: string;
  setName: (name: string) => void;
  allowedUsers: string;
  setAllowedUsers: (users: string) => void;
  saving: boolean;
  config: WecomChannelConfig | null;
}) {
  return (
    <>
      <Field label="本地备注">
        <FormTextInput
          initialValue={name}
          onChangeText={setName}
          editable={!saving}
          accessibilityLabel="本地备注"
        />
      </Field>
      <Field
        label="允许操作和审批的账号"
        hint="每行一个企业微信用户 ID，默认仅为已验证本人；修改立即影响后续消息和审批"
      >
        <FormTextInput
          initialValue={allowedUsers}
          onChangeText={setAllowedUsers}
          editable={!saving}
          multiline
          numberOfLines={3}
          accessibilityLabel="允许操作和审批的账号"
        />
      </Field>
      {config?.ownerUserId ? (
        <Text style={settingsStyles.rowHint}>
          已验证本人：{config.ownerUserId}（此入口不能替换绑定身份）
        </Text>
      ) : null}
    </>
  );
}
function WecomConfiguredDetails({
  config,
  applicationSupported,
  statusMessage,
}: {
  config: WecomChannelConfig | null;
  applicationSupported: boolean;
  statusMessage: string | null | undefined;
}) {
  return (
    <>
      {config?.name ? <Text style={settingsStyles.rowHint}>本地备注：{config.name}</Text> : null}
      {applicationSupported ? (
        <>
          <Text style={settingsStyles.rowHint}>
            已绑定账号：{config?.ownerUserId || "尚未验证本人身份"}
          </Text>
          <Text style={settingsStyles.rowHint}>
            操作和审批账号：{config?.allowedUsers?.join("、") || "未授权"}
          </Text>
          <Text style={settingsStyles.rowHint}>
            配置已保存；实时状态：{statusMessage || "正在读取"}
          </Text>
        </>
      ) : null}
    </>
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
