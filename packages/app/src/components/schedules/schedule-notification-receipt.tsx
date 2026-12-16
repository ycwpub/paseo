import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { ScrollableCodeSurface } from "@/components/ui/scrollable-code-surface";
import type { ScheduleNotificationReceipt } from "@getpaseo/protocol/schedule/result-notifications";

const LABELS = {
  sending: "发送中",
  sent: "已发送",
  skipped: "已跳过",
  failed: "发送失败",
  unknown: "结果未知",
};
export function ScheduleNotificationReceiptDetails({
  receipt,
}: {
  receipt: ScheduleNotificationReceipt;
}) {
  const destination = receipt.destination;
  let identity: string;
  if (destination.channel === "wecom") identity = `企业微信机器人 · ${destination.botId}`;
  else if (destination.identity.type === "user")
    identity = `飞书用户 · ${destination.identity.accountId}`;
  else identity = `飞书机器人 · ${destination.identity.botId}`;
  return (
    <View style={styles.section} testID="schedule-run-notification">
      <Text style={styles.title}>结果通知 · {LABELS[receipt.status]}</Text>
      <Text selectable style={styles.text}>
        {identity}
        {"\n"}接收对象：{destination.label || destination.chatId}
        {"\n"}接收 ID：{destination.chatId}
      </Text>
      {receipt.reason ? (
        <Text selectable style={styles.text}>
          {receipt.reason}
        </Text>
      ) : null}
      {receipt.messageId ? (
        <Text selectable style={styles.text}>
          消息 ID：{receipt.messageId}
        </Text>
      ) : null}
      {receipt.text ? (
        <ScrollableCodeSurface maxHeight={180}>{receipt.text}</ScrollableCodeSurface>
      ) : null}
    </View>
  );
}
const styles = StyleSheet.create((theme) => ({
  section: { gap: 8 },
  title: { fontSize: 13, fontWeight: "600", color: theme.colors.foreground },
  text: { fontSize: 12, color: theme.colors.foregroundMuted },
}));
