import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { ScrollableCodeSurface } from "@/components/ui/scrollable-code-surface";
import type {
  ScheduleNotificationDestination,
  ScheduleNotificationReceipt,
  ScheduleNotificationTargetReceipt,
} from "@getpaseo/protocol/schedule/result-notifications";

const LABELS = {
  sending: "发送中",
  sent: "已发送",
  skipped: "已跳过",
  failed: "发送失败",
  unknown: "结果未知",
};
function destinationIdentity(destination: ScheduleNotificationDestination): string {
  if (destination.channel === "wecom") return `企业微信机器人 · ${destination.botId}`;
  if (destination.identity.type === "user") return `飞书用户 · ${destination.identity.accountId}`;
  return `飞书机器人 · ${destination.identity.botId}`;
}
function destinationTarget(destination: ScheduleNotificationDestination): string {
  let kind = "";
  if (destination.chatType === "private") kind = "私聊 · ";
  if (destination.chatType === "group") kind = "群聊 · ";
  const place = destination.label || destination.chatId;
  const mentions = destination.mentions?.length
    ? ` · @ ${destination.mentions.map((mention) => mention.name).join("、")}`
    : "";
  return `${kind}${place}${mentions}`;
}
function targetText(target: ScheduleNotificationTargetReceipt): string {
  const lines = [
    `${destinationTarget(target.destination)} · ${LABELS[target.status]}`,
    `接收 ID：${target.destination.chatId}`,
  ];
  if (target.reason) lines.push(`原因：${target.reason}`);
  if (target.messageId) lines.push(`消息 ID：${target.messageId}`);
  return lines.join("\n");
}
export function ScheduleNotificationReceiptDetails({
  receipt,
}: {
  receipt: ScheduleNotificationReceipt;
}) {
  const destination = receipt.destination;
  return (
    <View style={styles.section} testID="schedule-run-notification">
      <Text style={styles.title}>结果通知 · {LABELS[receipt.status]}</Text>
      <Text selectable style={styles.text}>
        {destinationIdentity(destination)}
      </Text>
      {receipt.targets?.length ? (
        receipt.targets.map((target, index) => (
          <Text
            key={target.destination.chatId}
            selectable
            style={styles.text}
            testID={`schedule-run-notification-target-${index}`}
          >
            {"\n"}通知方 {index + 1}：{targetText(target)}
          </Text>
        ))
      ) : (
        <Text selectable style={styles.text}>
          {"\n"}接收对象：{destination.label || destination.chatId}
          {"\n"}接收 ID：{destination.chatId}
        </Text>
      )}
      {receipt.reason ? (
        <Text selectable style={styles.text}>
          {receipt.reason}
        </Text>
      ) : null}
      {!receipt.targets?.length && receipt.messageId ? (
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
