import { useCallback } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { LarkChannelBotStatus } from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { settingsStyles } from "@/styles/settings";
import { LarkBotConsoleAction } from "./lark-bot-console-action";
import { TokenStatisticsAction } from "@/usage/token-statistics-action";

export function LarkBotListRow({
  serverId,
  bot,
  title,
  description,
  isFirst,
  onEdit,
}: {
  serverId: string;
  bot: Pick<LarkChannelBotStatus, "id" | "appId" | "domain">;
  title: string;
  description: string;
  isFirst: boolean;
  onEdit: (botId: string) => void;
}) {
  const handleEdit = useCallback(() => onEdit(bot.id), [bot.id, onEdit]);
  return (
    <View
      style={[settingsStyles.row, !isFirst && settingsStyles.rowBorder, styles.row]}
      testID={`host-page-lark-bot-row-${bot.id}`}
    >
      <View style={[settingsStyles.rowContent, styles.content]}>
        <Text style={settingsStyles.rowTitle}>{title}</Text>
        <Text style={settingsStyles.rowHint}>{description}</Text>
      </View>
      <View style={styles.actions}>
        <TokenStatisticsAction serverId={serverId} botId={bot.id} />
        <LarkBotConsoleAction key={`${bot.appId}:${bot.domain}`} bot={bot} />
        <Button
          size="sm"
          variant="outline"
          onPress={handleEdit}
          testID={`host-page-lark-bot-edit-${bot.id}`}
        >
          编辑
        </Button>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: { flexWrap: "wrap", gap: theme.spacing[3] },
  content: { flexBasis: 160, minWidth: 0 },
  actions: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: theme.spacing[2],
    maxWidth: "100%",
  },
}));
