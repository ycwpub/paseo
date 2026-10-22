import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { EditingTextInput as TextInput } from "@/components/ui/text-input";
import type { ProjectToolAuditDraft } from "./project-call-permissions-model";
import {
  testProjectToolAuditRules,
  type ProjectToolAuditTestResult,
} from "./project-tool-audit-tester";

export function ProjectToolAuditRuleTester({ value }: { value: ProjectToolAuditDraft }) {
  const [provider, setProvider] = useState("traecli");
  const [toolName, setToolName] = useState("Bash");
  const [command, setCommand] = useState("");
  const [result, setResult] = useState<ProjectToolAuditTestResult | null>(null);
  const runTest = useCallback(() => {
    setResult(testProjectToolAuditRules(value, { provider, toolName, command }));
  }, [command, provider, toolName, value]);

  return (
    <View style={styles.container}>
      <Text style={styles.hint}>
        使用当前未保存的黑白名单测试指令。默认按 Trae CLI 的 Bash 工具进行匹配。
      </Text>
      <View style={styles.identityRow}>
        <View style={styles.identityField}>
          <Text style={styles.label}>Provider</Text>
          <TextInput
            value={provider}
            onChangeText={setProvider}
            accessibilityLabel="测试 Provider"
            placeholder="traecli"
          />
        </View>
        <View style={styles.identityField}>
          <Text style={styles.label}>工具名称</Text>
          <TextInput
            value={toolName}
            onChangeText={setToolName}
            accessibilityLabel="测试工具名称"
            placeholder="Bash"
          />
        </View>
      </View>
      <View style={styles.commandRow}>
        <View style={styles.commandField}>
          <Text style={styles.label}>指令</Text>
          <TextInput
            value={command}
            onChangeText={setCommand}
            accessibilityLabel="测试指令"
            placeholder="例如 bytedcli api-test gen-request"
            multiline
          />
        </View>
        <Button
          size="sm"
          disabled={!provider.trim() || !toolName.trim() || !command.trim()}
          onPress={runTest}
        >
          测试是否命中
        </Button>
      </View>
      {result ? (
        <View style={styles.result}>
          <Text style={result.allowed ? styles.allowed : styles.denied}>{result.message}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    gap: theme.spacing[3],
    padding: theme.spacing[3],
  },
  hint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  identityRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[3],
  },
  identityField: {
    flex: 1,
    gap: theme.spacing[2],
    minWidth: 180,
  },
  commandRow: {
    alignItems: "flex-end",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[3],
  },
  commandField: {
    flex: 1,
    gap: theme.spacing[2],
    minWidth: 260,
  },
  label: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  result: {
    paddingVertical: theme.spacing[2],
  },
  allowed: {
    color: theme.colors.success,
    fontSize: theme.fontSize.sm,
  },
  denied: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
  },
}));
