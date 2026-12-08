import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import type { useUsage } from "./use-usage";
import { parseBudgetForm } from "./usage-model";
import { usageStyles as styles } from "./usage-report-view";

export function UsageBudgetSection({ usage }: { usage: ReturnType<typeof useUsage> }) {
  const [amount, setAmount] = useState("");
  const [thresholds, setThresholds] = useState("80,100");
  const [message, setMessage] = useState("");
  const value = usage.budget.data;
  const config = value?.config;
  const configuredAmount = config?.amountUsd;
  const serializedThresholds = config?.thresholds.join(",");
  useEffect(() => {
    setAmount(configuredAmount === undefined ? "" : String(configuredAmount));
    setThresholds(serializedThresholds ?? "80,100");
  }, [configuredAmount, serializedThresholds]);
  const { mutateAsync } = usage.mutation;
  const { isCurrent } = usage;
  const update = useCallback(
    async (clear: boolean) => {
      setMessage("");
      try {
        const budget = clear ? null : parseBudgetForm(amount, thresholds);
        await mutateAsync(budget);
        if (isCurrent()) setMessage(clear ? "预算已清除" : "预算已保存");
      } catch (error) {
        if (isCurrent()) setMessage(error instanceof Error ? error.message : String(error));
      }
    },
    [amount, thresholds, mutateAsync, isCurrent],
  );
  const save = useCallback(() => {
    void update(false);
  }, [update]);
  const clear = useCallback(() => {
    void update(true);
  }, [update]);
  return (
    <View style={styles.section}>
      <Text style={styles.heading}>月度预算 (UTC / USD)</Text>
      <Text style={styles.muted}>
        预算仅提醒，不承诺硬停；已知金额包含 Provider 估算，不是实际账单。未知金额不纳入已知金额。
      </Text>
      {usage.budget.isPending && <Text style={styles.muted}>预算加载中</Text>}
      {usage.budget.error && <Text style={styles.text}>{usage.budget.error.message}</Text>}
      {value && (
        <>
          <Text
            style={styles.text}
          >{`${value.period} UTC 已知 USD: ${value.coverage.pricedRows > 0 ? value.actualCostUsd : "未知"}；预算 ${config ? `$${config.amountUsd}` : "未设置"}`}</Text>
          <Text
            style={styles.muted}
          >{`跟踪起点 ${new Date(value.coverage.trackingStartedAt).toISOString()}；保留起点 ${value.coverage.retainedFrom === null ? "未知" : new Date(value.coverage.retainedFrom).toISOString()}；历史完整 ${value.coverage.historicalCoverageComplete}；价格完整 ${value.coverage.costCoverageComplete}；priced=${value.coverage.pricedRows}, unpriced=${value.coverage.unpricedRows}, unknown=${value.coverage.unknownRows}`}</Text>
        </>
      )}
      <View style={styles.row}>
        <View style={styles.field}>
          <Field label="月度预算 USD">
            <FormTextInput
              testID="usage-amountUsd"
              accessibilityLabel="月度预算 USD"
              value={amount}
              onChangeText={setAmount}
              keyboardType="decimal-pad"
            />
          </Field>
        </View>
        <View style={styles.field}>
          <Field label="提醒阈值 %" hint="逗号分隔；最多 16 个不同的正有限数；可留空">
            <FormTextInput
              testID="usage-thresholds"
              accessibilityLabel="提醒阈值 %"
              value={thresholds}
              onChangeText={setThresholds}
            />
          </Field>
        </View>
      </View>
      <View style={styles.row}>
        <Button disabled={usage.mutation.isPending} onPress={save}>
          保存预算
        </Button>
        <Button variant="outline" disabled={usage.mutation.isPending} onPress={clear}>
          清除预算
        </Button>
      </View>
      {message !== "" && (
        <Text accessibilityRole="alert" style={styles.text}>
          {message}
        </Text>
      )}
      <Text style={styles.heading}>提醒历史</Text>
      {usage.alerts.isPending && <Text style={styles.muted}>提醒历史加载中</Text>}
      {usage.alerts.error && <Text style={styles.text}>{usage.alerts.error.message}</Text>}
      <View testID="usage-alert-history">
        {usage.alerts.data?.length === 0 && <Text style={styles.muted}>暂无预算提醒</Text>}
        {usage.alerts.data?.map((alert) => (
          <View key={alert.id}>
            <Text
              style={styles.text}
            >{`${alert.id} / ${alert.period} UTC / ${alert.threshold}% / ${alert.status}`}</Text>
            <Text
              style={styles.muted}
            >{`已知 USD ${alert.actualCostUsd} / 预算 ${alert.amountUsd} / ${new Date(alert.createdAt).toISOString()}`}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}
