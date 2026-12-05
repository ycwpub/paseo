import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { SecurityRequestHistoryKind } from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";

export function SecurityRequestHistoryLinks(props: {
  kind?: SecurityRequestHistoryKind;
  onOpenHistory(): void;
  onOpenTypes(): void;
}) {
  const externalProxy = props.kind === "external_proxy";
  return (
    <SettingsSection title={externalProxy ? "外部代理请求记录" : "工具调用请求记录"} flush>
      <View style={styles.row}>
        <View style={styles.copy}>
          <Text style={settingsStyles.rowTitle}>
            {externalProxy ? "外部代理请求历史" : "工具调用请求历史"}
          </Text>
          <Text style={settingsStyles.rowHint}>
            按时间范围和请求类型查询，分页查看并批量删除历史记录。
          </Text>
        </View>
        <Button size="sm" variant="outline" onPress={props.onOpenHistory}>
          查看请求历史
        </Button>
      </View>
      <View style={styles.row}>
        <View style={styles.copy}>
          <Text style={settingsStyles.rowTitle}>
            {externalProxy ? "外部代理请求类型" : "工具调用请求类型"}
          </Text>
          <Text style={settingsStyles.rowHint}>
            按请求类型查询并分页查看，可将类型加入白名单或黑名单草稿。
          </Text>
        </View>
        <Button size="sm" variant="outline" onPress={props.onOpenTypes}>
          查看请求类型
        </Button>
      </View>
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    alignItems: "center",
    borderTopColor: theme.colors.border,
    borderTopWidth: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[3],
    justifyContent: "space-between",
    padding: theme.spacing[4],
  },
  copy: {
    flex: 1,
    gap: theme.spacing[1],
    minWidth: 220,
  },
}));
