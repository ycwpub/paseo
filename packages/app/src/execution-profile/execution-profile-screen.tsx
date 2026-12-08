import { useCallback } from "react";
import { StyleSheet } from "react-native-unistyles";
import { Text, View } from "react-native";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useExecutionProfile } from "./use-execution-profile";

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.spacing[3], marginBottom: theme.spacing[6] },
  heading: { color: theme.colors.foreground, fontSize: 18, fontWeight: "600" },
  text: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  muted: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[3],
  },
  label: { gap: theme.spacing[1], flex: 1 },
}));

export function ExecutionProfileScreen({ serverId }: { serverId: string }) {
  const { supported, connected, loading, saving, error, zeroInjection, reload, save } =
    useExecutionProfile(serverId);
  const handleToggle = useCallback(
    (value: boolean) => {
      void save(value);
    },
    [save],
  );
  const handleRetry = useCallback(() => {
    void reload();
  }, [reload]);

  if (!supported) {
    return (
      <Text style={styles.muted}>当前主机不支持执行配置 (executionProfile)，请升级 daemon。</Text>
    );
  }
  if (!connected) {
    return <Text style={styles.muted}>主机未连接，请连接后重试。</Text>;
  }

  return (
    <View style={styles.section} testID="execution-profile-screen">
      <Text style={styles.heading}>执行配置</Text>
      {loading && <Text style={styles.muted}>正在加载执行配置…</Text>}
      {error !== null && (
        <View style={styles.section}>
          <Text accessibilityRole="alert" style={styles.text}>
            {error}
          </Text>
          <Button onPress={handleRetry}>重试</Button>
        </View>
      )}
      <View style={styles.row}>
        <View style={styles.label}>
          <Text style={styles.text}>零额外注入</Text>
          <Text style={styles.muted}>跳过所有可选注入与组合，仅保留强制规范与宿主权限机制。</Text>
        </View>
        <Switch
          value={zeroInjection}
          onValueChange={handleToggle}
          disabled={loading || saving}
          accessibilityLabel="零额外注入"
          testID="execution-profile-zero-injection"
        />
      </View>
      {saving && <Text style={styles.muted}>正在保存…</Text>}
    </View>
  );
}
