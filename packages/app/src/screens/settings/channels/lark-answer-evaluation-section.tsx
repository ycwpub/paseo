import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { LarkAnswerEvaluationRecord } from "@getpaseo/protocol/messages";
import { useHostFeature } from "@/runtime/host-features";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { SettingsDetailRow } from "@/components/settings/detail-row";
import { settingsStyles } from "@/styles/settings";
import { useLarkAnswerEvaluations } from "./use-lark-answer-evaluations";
import { formatSystemDateTime } from "@/utils/system-clock";

function ratingKey(rating: LarkAnswerEvaluationRecord["rating"]): string {
  switch (rating) {
    case "positive":
      return "settings.lark.answerEvaluations.rating.positive";
    case "progress":
      return "settings.lark.answerEvaluations.rating.progress";
    case "negative":
      return "settings.lark.answerEvaluations.rating.negative";
    default:
      return "settings.lark.answerEvaluations.rating.none";
  }
}

function formatTime(updatedAt: number): string {
  const date = new Date(updatedAt);
  return Number.isNaN(date.getTime()) ? String(updatedAt) : formatSystemDateTime(date);
}

export function LarkAnswerEvaluationEntry({
  serverId,
  onOpen,
}: {
  serverId: string;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const supported = useHostFeature(serverId, "larkAnswerEvaluations");
  const evaluations = useLarkAnswerEvaluations(serverId, supported);
  let hint = t("settings.lark.answerEvaluations.hint");
  if (!supported) hint = t("settings.lark.answerEvaluations.upgrade");
  if (evaluations.error) hint = evaluations.error.message;
  let hintStatus: "pending" | "error" | undefined;
  if (evaluations.isLoading) hintStatus = "pending";
  if (evaluations.error) hintStatus = "error";
  return (
    <SettingsSection
      title={
        supported
          ? t("settings.lark.answerEvaluations.titleWithCount", {
              count: evaluations.evaluations.length,
            })
          : t("settings.lark.answerEvaluations.title")
      }
    >
      <View style={settingsStyles.card}>
        <SettingsDetailRow
          label={t("settings.lark.answerEvaluations.open")}
          hint={hint}
          hintStatus={hintStatus}
          disabled={!supported}
          onPress={onOpen}
          testID="host-page-lark-evaluations-open"
        />
      </View>
    </SettingsSection>
  );
}

export function LarkAnswerEvaluationSection({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const supported = useHostFeature(serverId, "larkAnswerEvaluations");
  const evaluations = useLarkAnswerEvaluations(serverId, supported);

  if (!supported) {
    return (
      <SettingsSection title={t("settings.lark.answerEvaluations.title")}>
        <View style={settingsStyles.card}>
          <View style={settingsStyles.row}>
            <Text style={settingsStyles.rowHint}>
              {t("settings.lark.answerEvaluations.upgrade")}
            </Text>
          </View>
        </View>
      </SettingsSection>
    );
  }

  return (
    <SettingsSection
      title={t("settings.lark.answerEvaluations.titleWithCount", {
        count: evaluations.evaluations.length,
      })}
      info={t("settings.lark.answerEvaluations.hint")}
    >
      {evaluations.error ? (
        <Text style={settingsStyles.rowError}>{evaluations.error.message}</Text>
      ) : null}
      <View style={settingsStyles.card}>
        {evaluations.evaluations.length > 0 ? (
          evaluations.evaluations.map((record, index) => (
            <View key={record.carrierId} style={index === 0 ? undefined : settingsStyles.rowBorder}>
              <View style={styles.row}>
                <Text style={settingsStyles.rowTitle}>{t(ratingKey(record.rating))}</Text>
                <Text style={settingsStyles.rowHint}>
                  {[`Chat ${record.source.chatId}`, `Agent ${record.agentId}`].join(" · ")}
                </Text>
                {record.reason ? (
                  <Text style={settingsStyles.rowHint}>
                    {t("settings.lark.answerEvaluations.reason")} {record.reason}
                  </Text>
                ) : null}
                {record.comment ? (
                  <Text style={settingsStyles.rowHint}>
                    {t("settings.lark.answerEvaluations.comment")} {record.comment}
                  </Text>
                ) : null}
                <Text style={styles.meta}>
                  {t("settings.lark.answerEvaluations.updatedAt", {
                    time: formatTime(record.updatedAt),
                  })}
                </Text>
              </View>
            </View>
          ))
        ) : (
          <View style={settingsStyles.row}>
            <Text style={settingsStyles.rowHint}>
              {evaluations.isLoading
                ? t("settings.lark.answerEvaluations.loading")
                : t("settings.lark.answerEvaluations.empty")}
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
