import { useTranslation } from "react-i18next";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { LarkAnswerEvaluationRecord } from "@getpaseo/protocol/messages";
import { LarkAnswerCardActionsSchema } from "@getpaseo/protocol/channel/lark/answer-card-actions";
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

function deliveryInfo(
  record: LarkAnswerEvaluationRecord,
  now: number,
): Record<string, unknown> & { status: string } {
  const value = record.policySnapshot.larkEvaluationCard;
  const card =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  let status = "unknown";
  if (card.status === "failed" || card.status === "unavailable" || card.status === "sending")
    status = card.status;
  if (card.status === "sent") {
    status = record.rating ? "sent" : "waiting";
    if (!record.rating && typeof card.expiresAt === "number" && card.expiresAt <= now)
      status = "expired";
    const actions = LarkAnswerCardActionsSchema.safeParse(record.policySnapshot.answerCardActions);
    if (actions.success && !actions.data.some((action) => action.type === "rating"))
      status = "links";
  }
  return { ...card, status };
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
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const records = [...evaluations.evaluations].sort((a, b) => b.updatedAt - a.updatedAt);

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
        <View style={styles.row}>
          <Text style={settingsStyles.rowTitle}>{t("settings.lark.answerEvaluations.howTo")}</Text>
          <Text style={settingsStyles.rowHint}>
            {t("settings.lark.answerEvaluations.instructions")}
          </Text>
          <View style={styles.preview}>
            <Text style={settingsStyles.rowTitle}>
              {t("settings.lark.answerEvaluations.preview")}
            </Text>
            <Text style={settingsStyles.rowHint}>
              {t("settings.lark.answerEvaluations.previewAnswer")}
            </Text>
            <Text style={settingsStyles.rowHint}>
              {t("settings.lark.answerEvaluations.question")}
            </Text>
            <View style={styles.ratings}>
              {(["positive", "progress", "negative"] as const).map((rating) => (
                <View key={rating} style={styles.rating}>
                  <Text style={settingsStyles.rowHint}>
                    {t(`settings.lark.answerEvaluations.buttonRating.${rating}`)}
                  </Text>
                </View>
              ))}
            </View>
          </View>
          <Text style={settingsStyles.rowHint}>
            {t("settings.lark.answerEvaluations.missingCard")}
          </Text>
        </View>
      </View>
      <View style={settingsStyles.card}>
        {records.length > 0 ? (
          records.map((record, index) => {
            const card = deliveryInfo(record, now);
            const preview = record.policySnapshot.larkAnswerPreview;
            return (
              <View
                key={record.carrierId}
                testID={`evaluation-record-${record.carrierId}`}
                style={index === 0 ? undefined : settingsStyles.rowBorder}
              >
                <View style={styles.row}>
                  <Text style={settingsStyles.rowTitle}>
                    {card.status === "links"
                      ? "链接回答"
                      : (LarkAnswerCardActionsSchema.safeParse(
                          record.policySnapshot.answerCardActions,
                        ).data?.find(
                          (action) => action.type === "rating" && action.rating === record.rating,
                        )?.label ?? t(ratingKey(record.rating)))}
                  </Text>
                  <Text
                    style={
                      card.status === "failed" ? settingsStyles.rowError : settingsStyles.rowHint
                    }
                  >
                    {card.status === "links"
                      ? "仅链接按钮，无需评价"
                      : t(`settings.lark.answerEvaluations.delivery.${card.status}`)}
                  </Text>
                  {typeof preview === "string" && preview ? (
                    <Text style={settingsStyles.rowHint}>{preview}</Text>
                  ) : null}
                  <Text style={settingsStyles.rowHint}>
                    {[
                      `${t("settings.lark.answerEvaluations.chat")} ${record.source.chatId}`,
                      `Agent ${record.agentId}`,
                    ].join(" · ")}
                  </Text>
                  {typeof card.errorCode === "number" && Number.isFinite(card.errorCode) ? (
                    <Text style={settingsStyles.rowError}>
                      {t("settings.lark.answerEvaluations.errorCode", { code: card.errorCode })}
                    </Text>
                  ) : null}
                  {card.status === "waiting" && typeof card.expiresAt === "number" ? (
                    <Text style={styles.meta}>
                      {t("settings.lark.answerEvaluations.expiresAt", {
                        time: formatTime(card.expiresAt),
                      })}
                    </Text>
                  ) : null}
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
            );
          })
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
  preview: {
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.md,
  },
  ratings: { flexDirection: "row", gap: theme.spacing[2], flexWrap: "wrap" },
  rating: {
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.sm,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1],
  },
}));
