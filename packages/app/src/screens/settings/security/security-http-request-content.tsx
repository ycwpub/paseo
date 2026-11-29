import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { SecurityRequestHistoryRecord } from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { settingsStyles } from "@/styles/settings";

const statusLabels = {
  empty: "请求没有正文",
  binary: "二进制或文件内容未采集",
  encoded: "压缩或编码内容未采集",
  unavailable: "该请求正文无法采集",
  encrypted: "此条 CONNECT 只记录主机和端口。若采集到 HTTPS 路径，会另列为 GET、POST 等请求。",
};

export function SecurityHttpRequestContent({ record }: { record: SecurityRequestHistoryRecord }) {
  const [expanded, setExpanded] = useState(false);
  const toggle = useCallback(() => setExpanded((current) => !current), []);
  if (record.kind !== "external_proxy") return null;
  const content = record.httpRequestContent;
  return (
    <View style={styles.container}>
      <Button
        size="sm"
        variant="ghost"
        onPress={toggle}
        accessibilityLabel={`${expanded ? "收起" : "查看"}请求内容 ${record.id}`}
      >
        {expanded ? "收起请求内容" : "查看请求内容"}
      </Button>
      {expanded ? (
        <View style={styles.details}>
          {!content ? (
            <Text style={settingsStyles.rowHint}>此历史记录未采集请求内容</Text>
          ) : (
            <>
              {content.contentType ? (
                <Text selectable style={settingsStyles.rowHint}>
                  内容类型：{content.contentType}
                </Text>
              ) : null}
              {content.bodyBytes !== null ? (
                <Text style={settingsStyles.rowHint}>正文大小：{content.bodyBytes} 字节</Text>
              ) : null}
              {content.truncated ? (
                <Text style={settingsStyles.rowHint}>内容过长，仅展示已采集的片段</Text>
              ) : null}
              {content.redacted ? <Text style={settingsStyles.rowHint}>敏感字段已脱敏</Text> : null}
              <Text style={styles.label}>查询参数</Text>
              <Text selectable style={styles.code}>
                {content.query || "无查询参数"}
              </Text>
              <Text style={styles.label}>请求正文</Text>
              <Text selectable style={styles.code}>
                {content.bodyStatus === "captured"
                  ? content.body
                  : statusLabels[content.bodyStatus]}
              </Text>
            </>
          )}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: { alignSelf: "stretch", gap: theme.spacing[2] },
  details: {
    alignSelf: "stretch",
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.md,
  },
  label: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  code: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
    flexShrink: 1,
  },
}));
