import { useCallback, useState, type Dispatch, type SetStateAction } from "react";
import { Text, View } from "react-native";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { useUsageBinding, type UsageBinding } from "./usage-binding";
import { useUsage } from "./use-usage";
import {
  filterLabels,
  initialUsageForm,
  parseUsageForm,
  usageDimensions,
  type UsageForm,
} from "./usage-model";
import { UsageReportView, usageStyles as styles } from "./usage-report-view";
import { UsageBudgetSection } from "./usage-budget-section";

function UsageFilterField({
  field,
  label,
  hint,
  value,
  setForm,
}: {
  field: keyof UsageForm;
  label: string;
  hint: string;
  value: string;
  setForm: Dispatch<SetStateAction<UsageForm>>;
}) {
  const change = useCallback(
    (next: string) => {
      setForm((previous) => ({ ...previous, [field]: next }));
    },
    [field, setForm],
  );
  return (
    <View style={styles.field}>
      <Field label={label} hint={hint}>
        <FormTextInput
          testID={`usage-${field}`}
          accessibilityLabel={label}
          autoCapitalize="none"
          value={value}
          onChangeText={change}
        />
      </Field>
    </View>
  );
}

function ConnectedUsageScreen({ binding }: { binding: UsageBinding }) {
  const [form, setForm] = useState(initialUsageForm);
  const [query, setQuery] = useState(() => parseUsageForm(form));
  const [validation, setValidation] = useState("");
  const usage = useUsage(binding, query);
  const submit = useCallback(() => {
    try {
      setQuery(parseUsageForm(form));
      setValidation("");
    } catch (error) {
      setValidation(error instanceof Error ? error.message : String(error));
    }
  }, [form]);
  const { refresh: refreshUsage } = usage;
  const refresh = useCallback(() => {
    void refreshUsage().catch(() => {});
  }, [refreshUsage]);
  const fields = [
    ["from", "起始 UTC", "ISO 时间，例如 2026-12-01T00:00:00Z"],
    ["to", "截止 UTC (不含)", "ISO 时间 (Z)"],
    ...usageDimensions.map((key) => [key, filterLabels[key], "留空表示全部归属"]),
    ["groupBy", "分组维度", "逗号分隔: provider,model,botId,userId,workspaceId,agentId,sessionId"],
    ["rankBy", "会话排行指标", "totalCostUsd / inputTokens / outputTokens / calls"],
    ["rankLimit", "会话排行数量", "1 至 100"],
  ] as const;
  return (
    <View testID="usage-screen" style={styles.section}>
      <Text style={styles.heading}>用量统计与预算</Text>
      <View style={styles.row}>
        {fields.map(([key, label, hint]) => (
          <UsageFilterField
            key={key}
            field={key as keyof UsageForm}
            label={label}
            hint={hint}
            value={form[key as keyof UsageForm]}
            setForm={setForm}
          />
        ))}
      </View>
      <View style={styles.row}>
        <Button onPress={submit}>查询</Button>
        <Button variant="outline" onPress={refresh}>
          重试
        </Button>
      </View>
      {validation !== "" && (
        <Text accessibilityRole="alert" style={styles.text}>
          {validation}
        </Text>
      )}
      {usage.report.isPending && <Text style={styles.muted}>用量加载中</Text>}
      {usage.report.isFetching && !usage.report.isPending && (
        <Text style={styles.muted}>正在刷新</Text>
      )}
      {usage.report.error && (
        <Text accessibilityRole="alert" style={styles.text}>
          {usage.report.error.message}
        </Text>
      )}
      {usage.report.data && <UsageReportView report={usage.report.data} />}
      <UsageBudgetSection usage={usage} />
    </View>
  );
}

export function UsageScreen({ serverId }: { serverId: string }) {
  const { binding, supported } = useUsageBinding(serverId);
  if (!supported)
    return (
      <Text style={styles.muted}>
        当前主机不支持用量统计 (usageAnalytics)，请升级 daemon；不使用旧接口替代。
      </Text>
    );
  if (!binding) return <Text style={styles.muted}>主机未连接，请连接后重试。</Text>;
  return <ConnectedUsageScreen key={binding.key} binding={binding} />;
}
