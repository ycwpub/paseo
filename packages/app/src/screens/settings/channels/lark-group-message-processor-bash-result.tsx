import { ScrollView, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { LarkGroupMessageProcessorBashResult as BashResult } from "@getpaseo/protocol/messages";
import { settingsStyles } from "@/styles/settings";

export function LarkGroupMessageProcessorBashResult({ result }: { result: BashResult }) {
  return (
    <View style={styles.content}>
      <Text style={settingsStyles.rowTitle}>
        退出码：{result.exitCode === null ? "未取得" : result.exitCode}
      </Text>
      <Text style={settingsStyles.rowHint}>stdout/stderr 仅为任务日志，不会自动发送到群。</Text>
      <Text style={settingsStyles.rowTitle}>stdout</Text>
      <ScrollView style={styles.output}>
        <Text selectable style={settingsStyles.rowHint} testID="lark-group-processor-stdout">
          {result.stdout || "（空）"}
        </Text>
      </ScrollView>
      <Text style={settingsStyles.rowTitle}>stderr</Text>
      <ScrollView style={styles.output}>
        <Text selectable style={settingsStyles.rowHint} testID="lark-group-processor-stderr">
          {result.stderr || "（空）"}
        </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.spacing[2] },
  output: { maxHeight: 240 },
}));
