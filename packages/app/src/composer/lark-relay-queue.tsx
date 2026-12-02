import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { useLarkChannelStatus } from "@/data/use-lark-channel-status";
import { useSessionStore } from "@/stores/session-store";

export function LarkRelayQueue({ serverId, agentId }: { serverId: string; agentId: string }) {
  const { t } = useTranslation();
  const supportsLark = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.larkChannel === true,
  );
  const query = useLarkChannelStatus(serverId, supportsLark);
  // COMPAT(larkRelayQueue): added in v0.7.0, remove once daemon floor includes queue snapshots.
  const messages = (query.data?.queuedMessages ?? []).filter((item) => item.agentId === agentId);
  if (!supportsLark || messages.length === 0) return null;
  return (
    <View style={styles.track} testID="composer-lark-relay-queue">
      {messages.map((message) => (
        <View
          key={`${message.botId}:${message.messageId}`}
          style={styles.item}
          testID={`lark-queued-message-${message.messageId}`}
        >
          <Text style={styles.text} numberOfLines={2} ellipsizeMode="tail">
            {message.text}
          </Text>
          <Text style={styles.source}>{t("composer.queue.larkPending")}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  track: { flexDirection: "column", gap: theme.spacing[2] },
  item: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    gap: theme.spacing[2],
  },
  text: { flex: 1, color: theme.colors.foreground, fontSize: theme.fontSize.base },
  source: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
