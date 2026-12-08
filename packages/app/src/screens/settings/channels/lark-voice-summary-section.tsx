import { useCallback } from "react";
import { formatSystemDateTime } from "@/utils/system-clock";
import type { LarkVoiceSummaryRecord } from "@getpaseo/protocol/channel/lark/voice-summary-rpc-schemas";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { Button } from "@/components/ui/button";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { useLarkVoiceSummaries } from "./use-lark-voice-summaries";

const CANCELLABLE = new Set(["registered", "summarizing", "synthesizing", "encoding", "unknown"]);
const prefix = "settings.lark.voiceSummaries";

interface VoiceSummaryRowProps {
  job: LarkVoiceSummaryRecord;
  bordered: boolean;
  pending: boolean;
  refresh: (actionId: string) => Promise<LarkVoiceSummaryRecord>;
  cancel: (actionId: string) => Promise<LarkVoiceSummaryRecord>;
}

function VoiceSummaryRow({ job, bordered, pending, refresh, cancel }: VoiceSummaryRowProps) {
  const { t } = useTranslation();
  const query = useCallback(() => {
    void refresh(job.actionId).catch(() => {});
  }, [job.actionId, refresh]);
  const stop = useCallback(() => {
    void cancel(job.actionId).catch(() => {});
  }, [cancel, job.actionId]);
  return (
    <View style={[settingsStyles.row, bordered ? settingsStyles.rowBorder : undefined]}>
      <Text style={settingsStyles.rowTitle}>{t(`${prefix}.status.${job.status}`)}</Text>
      <Text style={settingsStyles.rowHint}>
        {t(`${prefix}.answer`, { messageId: job.source.answerMessageId })}
      </Text>
      <Text style={settingsStyles.rowHint}>
        {t(`${prefix}.agent`, { agentId: job.source.agentId })}
      </Text>
      <Text style={settingsStyles.rowHint}>
        {t(`${prefix}.turn`, { turnId: job.source.turnId })}
      </Text>
      <Text style={settingsStyles.rowHint}>
        {t(`${prefix}.updatedAt`, {
          time: formatSystemDateTime(job.updatedAt),
        })}
      </Text>
      {job.replyMessageId ? (
        <Text style={settingsStyles.rowHint}>
          {t(`${prefix}.reply`, { messageId: job.replyMessageId })}
        </Text>
      ) : null}
      {job.errorCategory ? (
        <Text style={settingsStyles.rowError}>{t(`${prefix}.failure.${job.errorCategory}`)}</Text>
      ) : null}
      <Button variant="outline" size="sm" disabled={pending} onPress={query}>
        {t(`${prefix}.query`)}
      </Button>
      {CANCELLABLE.has(job.status) ? (
        <Button variant="outline" size="sm" disabled={pending} onPress={stop}>
          {t(`${prefix}.cancel`)}
        </Button>
      ) : null}
    </View>
  );
}

export function LarkVoiceSummarySection({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const voice = useLarkVoiceSummaries(serverId);
  let availability: "unsupported" | "disconnected" | null = null;
  if (!voice.connected) availability = "disconnected";
  if (!voice.supported) availability = "unsupported";
  let errorKey = "error";
  if (voice.error?.message === "not_found_or_forbidden") errorKey = "forbidden";
  if (voice.error?.message === "capability_unavailable") errorKey = "unsupported";
  return (
    <SettingsSection title={t(`${prefix}.title`)}>
      <Text style={settingsStyles.rowHint}>{t(`${prefix}.hint`)}</Text>
      {availability ? (
        <Text style={settingsStyles.rowHint}>{t(`${prefix}.${availability}`)}</Text>
      ) : (
        <>
          {voice.error ? (
            <Text style={settingsStyles.rowError}>{t(`${prefix}.${errorKey}`)}</Text>
          ) : null}
          <View style={settingsStyles.card}>
            {voice.jobs.length ? (
              voice.jobs.map((job, index) => (
                <VoiceSummaryRow
                  key={job.actionId}
                  job={job}
                  bordered={index > 0}
                  pending={voice.isMutating}
                  refresh={voice.refresh}
                  cancel={voice.cancel}
                />
              ))
            ) : (
              <View style={settingsStyles.row}>
                <Text style={settingsStyles.rowHint}>
                  {t(`${prefix}.${voice.isLoading ? "loading" : "empty"}`)}
                </Text>
              </View>
            )}
          </View>
        </>
      )}
    </SettingsSection>
  );
}
