import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type {
  LarkChannelBotStatus,
  LarkLaneDirectoryPolicy,
  LarkLanePolicy,
} from "@getpaseo/protocol/messages";
import { Field, FormTextInput } from "@/components/ui/form-field";
import {
  SelectField,
  type SelectFieldDisplay,
  type SelectFieldOption,
} from "@/components/ui/select-field";
import { useHostFeature } from "@/runtime/host-features";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { useLarkLane } from "./use-lark-lane";

function botLabel(bot: LarkChannelBotStatus): string {
  return bot.bot?.name || bot.name || bot.appId || bot.id;
}

const policyValues: LarkLanePolicy[] = ["shared", "per-person"];
const directoryPolicyValues: LarkLaneDirectoryPolicy[] = ["isolated", "shared"];

export function LarkLaneSection({
  serverId,
  bots,
}: {
  serverId: string;
  bots: LarkChannelBotStatus[];
}) {
  const { t } = useTranslation();
  const supported = useHostFeature(serverId, "larkLanes");
  const [botId, setBotId] = useState<string | null>(null);
  const [chatId, setChatId] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const lane = useLarkLane(serverId, supported, botId, chatId.trim());
  const botOptions = useMemo<SelectFieldOption<string>[]>(
    () =>
      bots.map((bot) => ({
        id: bot.id,
        value: bot.id,
        label: botLabel(bot),
        description: bot.appId ?? bot.id,
      })),
    [bots],
  );
  const selectedBot = useMemo(() => bots.find((bot) => bot.id === botId) ?? null, [bots, botId]);
  const selectedBotDisplay = useMemo<SelectFieldDisplay | null>(
    () => (selectedBot ? { label: botLabel(selectedBot) } : null),
    [selectedBot],
  );
  const policyOptions = useMemo<SelectFieldOption<LarkLanePolicy>[]>(
    () =>
      policyValues.map((value) => ({
        id: value,
        value,
        label: t(`settings.lark.lanes.policy.${value}`),
      })),
    [t],
  );
  const directoryPolicyOptions = useMemo<SelectFieldOption<LarkLaneDirectoryPolicy>[]>(
    () =>
      directoryPolicyValues.map((value) => ({
        id: value,
        value,
        label: t(`settings.lark.lanes.directoryPolicy.${value}`),
      })),
    [t],
  );
  const policyDisplay = useMemo<SelectFieldDisplay | null>(
    () =>
      lane.snapshot
        ? { label: t(`settings.lark.lanes.policy.${lane.snapshot.policy.policy}`) }
        : null,
    [lane.snapshot, t],
  );
  const directoryPolicyDisplay = useMemo<SelectFieldDisplay | null>(
    () =>
      lane.snapshot
        ? {
            label: t(`settings.lark.lanes.directoryPolicy.${lane.snapshot.policy.directoryPolicy}`),
          }
        : null,
    [lane.snapshot, t],
  );
  const handlePolicyChange = useCallback(
    (next: LarkLanePolicy) => {
      setActionError(null);
      void lane
        .setPolicy(next, lane.snapshot?.policy.directoryPolicy ?? "isolated")
        .catch((error) => setActionError(error instanceof Error ? error.message : String(error)));
    },
    [lane],
  );
  const handleDirectoryPolicyChange = useCallback(
    (next: LarkLaneDirectoryPolicy) => {
      setActionError(null);
      void lane
        .setPolicy(lane.snapshot?.policy.policy ?? "shared", next)
        .catch((error) => setActionError(error instanceof Error ? error.message : String(error)));
    },
    [lane],
  );

  if (!supported) {
    return (
      <SettingsSection title={t("settings.lark.lanes.title")}>
        <View style={settingsStyles.card}>
          <View style={settingsStyles.row}>
            <Text style={settingsStyles.rowHint}>{t("settings.lark.lanes.upgrade")}</Text>
          </View>
        </View>
      </SettingsSection>
    );
  }

  return (
    <SettingsSection title={t("settings.lark.lanes.title")}>
      <Text style={settingsStyles.rowHint}>{t("settings.lark.lanes.hint")}</Text>
      <View style={styles.formCard}>
        <SelectField
          label={t("settings.lark.lanes.botLabel")}
          value={botId}
          selectedDisplay={selectedBotDisplay}
          options={botOptions}
          onChange={setBotId}
          placeholder={t("settings.lark.lanes.botPlaceholder")}
          emptyText={t("settings.lark.lanes.botEmpty")}
        />
        <Field label={t("settings.lark.lanes.chatIdLabel")}>
          <FormTextInput
            value={chatId}
            onChangeText={setChatId}
            placeholder="oc_..."
            autoCapitalize="none"
            autoCorrect={false}
          />
        </Field>
        {lane.isLoading ? (
          <Text style={settingsStyles.rowHint}>{t("settings.lark.lanes.loading")}</Text>
        ) : null}
        {lane.error ? <Text style={settingsStyles.rowError}>{lane.error.message}</Text> : null}
        {actionError ? <Text style={settingsStyles.rowError}>{actionError}</Text> : null}
        {lane.snapshot ? (
          <View style={styles.policyCard}>
            <SelectField
              label={t("settings.lark.lanes.policyLabel")}
              value={lane.snapshot.policy.policy}
              selectedDisplay={policyDisplay}
              options={policyOptions}
              onChange={handlePolicyChange}
              placeholder={t("settings.lark.lanes.policyLabel")}
              emptyText=""
            />
            <SelectField
              label={t("settings.lark.lanes.directoryPolicyLabel")}
              value={lane.snapshot.policy.directoryPolicy}
              selectedDisplay={directoryPolicyDisplay}
              options={directoryPolicyOptions}
              onChange={handleDirectoryPolicyChange}
              placeholder={t("settings.lark.lanes.directoryPolicyLabel")}
              emptyText=""
            />
            <Text style={settingsStyles.rowHint}>
              {t("settings.lark.lanes.epoch", { epoch: lane.snapshot.policy.epoch })}
            </Text>
          </View>
        ) : null}
      </View>
      <View style={settingsStyles.card}>
        <Text style={settingsStyles.rowTitle}>
          {t("settings.lark.lanes.bindingsTitle", { count: lane.snapshot?.bindings.length ?? 0 })}
        </Text>
        {lane.snapshot && lane.snapshot.bindings.length > 0 ? (
          lane.snapshot.bindings.map((binding, index) => (
            <View key={binding.laneId} style={index === 0 ? undefined : settingsStyles.rowBorder}>
              <View style={styles.row}>
                <Text style={settingsStyles.rowTitle}>{binding.laneId}</Text>
                <Text style={settingsStyles.rowHint}>
                  {[binding.threadId, binding.principalKey]
                    .concat(binding.agentId ? [`Agent ${binding.agentId}`] : [])
                    .join(" · ")}
                </Text>
              </View>
            </View>
          ))
        ) : (
          <View style={settingsStyles.row}>
            <Text style={settingsStyles.rowHint}>{t("settings.lark.lanes.noBindings")}</Text>
          </View>
        )}
      </View>
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  formCard: {
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    gap: theme.spacing[4],
    marginBottom: theme.spacing[3],
    padding: theme.spacing[4],
  },
  policyCard: {
    gap: theme.spacing[3],
  },
  row: {
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[4],
  },
}));
