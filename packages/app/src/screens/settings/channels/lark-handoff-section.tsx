import { useTranslation } from "react-i18next";
import { formatSystemDateTime } from "@/utils/system-clock";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { LarkHandoffRecord } from "@getpaseo/protocol/messages";
import { useHostFeature } from "@/runtime/host-features";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { useLarkHandoffs } from "./use-lark-handoffs";

function statusKey(status: LarkHandoffRecord["status"]): string {
  switch (status) {
    case "prepared":
      return "settings.lark.handoffs.status.prepared";
    case "confirmed":
      return "settings.lark.handoffs.status.confirmed";
    case "creating":
      return "settings.lark.handoffs.status.creating";
    case "created":
      return "settings.lark.handoffs.status.created";
    case "transferred":
      return "settings.lark.handoffs.status.transferred";
    case "failed":
      return "settings.lark.handoffs.status.failed";
    case "cancelled":
      return "settings.lark.handoffs.status.cancelled";
  }
}

function formatTime(updatedAt: number): string {
  const date = new Date(updatedAt);
  return Number.isNaN(date.getTime()) ? String(updatedAt) : formatSystemDateTime(date);
}

export function LarkHandoffSection({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const supported = useHostFeature(serverId, "larkHandoffs");
  const handoffs = useLarkHandoffs(serverId, supported);

  if (!supported) {
    return (
      <SettingsSection title={t("settings.lark.handoffs.title")}>
        <View style={settingsStyles.card}>
          <View style={settingsStyles.row}>
            <Text style={settingsStyles.rowHint}>{t("settings.lark.handoffs.upgrade")}</Text>
          </View>
        </View>
      </SettingsSection>
    );
  }

  return (
    <SettingsSection
      title={t("settings.lark.handoffs.titleWithCount", {
        count: handoffs.handoffs.length,
      })}
    >
      <Text style={settingsStyles.rowHint}>{t("settings.lark.handoffs.hint")}</Text>
      {handoffs.error ? (
        <Text style={settingsStyles.rowError}>{handoffs.error.message}</Text>
      ) : null}
      <View style={settingsStyles.card}>
        {handoffs.handoffs.length > 0 ? (
          handoffs.handoffs.map((record, index) => (
            <View key={record.handoffId} style={index === 0 ? undefined : settingsStyles.rowBorder}>
              <View style={styles.row}>
                <Text style={settingsStyles.rowTitle}>{t(statusKey(record.status))}</Text>
                <Text style={settingsStyles.rowHint}>
                  {record.target.kind === "oncall"
                    ? `${t("settings.lark.handoffs.targetOncall")} ${record.target.url}`
                    : `${t("settings.lark.handoffs.targetGroup")} ${record.target.chatId}`}
                </Text>
                <Text style={settingsStyles.rowHint}>
                  {[
                    `Chat ${record.snapshot.source.chatId}`,
                    `Agent ${record.snapshot.agentId}`,
                  ].join(" · ")}
                </Text>
                <Text style={styles.meta}>
                  {t("settings.lark.handoffs.updatedAt", {
                    time: formatTime(record.updatedAt),
                  })}
                </Text>
              </View>
            </View>
          ))
        ) : (
          <View style={settingsStyles.row}>
            <Text style={settingsStyles.rowHint}>
              {handoffs.isLoading
                ? t("settings.lark.handoffs.loading")
                : t("settings.lark.handoffs.empty")}
            </Text>
          </View>
        )}
      </View>
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[4],
  },
  meta: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
