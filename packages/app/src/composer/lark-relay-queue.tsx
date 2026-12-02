import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { QueuedMessageList } from "./queued-message-list";
import type { useLarkRelayQueueActions } from "./use-lark-relay-queue-actions";

export function LarkRelayQueueView({
  queue,
}: {
  queue: ReturnType<typeof useLarkRelayQueueActions>;
}) {
  const { t } = useTranslation();
  if (!queue.messages.length && !queue.error) return null;
  return (
    <View style={styles.track} testID="composer-lark-relay-queue">
      <QueuedMessageList
        messages={queue.messages}
        disabled={queue.disabled}
        readOnly={!queue.supported}
        onEdit={queue.onEdit}
        onRemove={queue.onRemove}
        onMove={queue.onMove}
        onReorder={queue.onReorder}
        onSteer={queue.onSteer}
      />
      {!queue.supported ? (
        <Text style={styles.source}>{t("composer.queue.larkUpgrade")}</Text>
      ) : null}
      {queue.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {queue.error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  track: { flexDirection: "column", gap: theme.spacing[2] },
  source: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  error: { color: theme.colors.statusDanger, fontSize: theme.fontSize.sm },
}));
