import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import type { UsageScopeQuery } from "@getpaseo/protocol/usage/usage-scope-messages";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { useUsageBinding, type UsageBinding } from "./usage-binding";
import { useUsageScopes } from "./use-usage-scopes";
import { usageStyles as styles } from "./usage-report-view";
import { UsageScopeReportView } from "./usage-scope-report";
import { PeriodChoice, ScopeChoice, UsageScopeFilters } from "./usage-scope-controls";
import {
  dateText,
  localDateRange,
  parseScopeDateRange,
  periods,
  scopeLabels,
  type Scope,
  type ScopeFilters,
} from "./usage-scope-model";

const noFilters: ScopeFilters = {};
function ConnectedScopeScreen({
  binding,
  initialFilters,
  initialScope,
}: {
  binding: UsageBinding;
  initialFilters: ScopeFilters;
  initialScope: Scope;
}) {
  const [query, setQuery] = useState<UsageScopeQuery>(() => ({
    ...localDateRange("7d"),
    scope: initialScope,
    ...initialFilters,
    rankBy: "inputTokens",
  }));
  const [from, setFrom] = useState(() => dateText(query.from));
  const [to, setTo] = useState(() => dateText(query.to - 1));
  const [validation, setValidation] = useState("");
  const report = useUsageScopes(binding, query);
  const change = useCallback(
    (patch: Partial<UsageScopeQuery>) => setQuery((q) => ({ ...q, ...patch })),
    [],
  );
  const clear = useCallback(
    () => setQuery((q) => ({ from: q.from, to: q.to, scope: q.scope, rankBy: q.rankBy })),
    [],
  );
  const custom = useCallback(() => {
    try {
      const range = parseScopeDateRange(from, to);
      change(range);
      setValidation("");
    } catch (e) {
      setValidation(e instanceof Error ? e.message : String(e));
    }
  }, [from, to, change]);
  const periodChange = useCallback(
    (period: keyof typeof periods) => {
      const range = localDateRange(period);
      change(range);
      setFrom(dateText(range.from));
      setTo(dateText(range.to - 1));
      setValidation("");
    },
    [change],
  );
  const refresh = useCallback(() => {
    void report.refetch();
  }, [report]);
  return (
    <View style={styles.section} testID="usage-scope-screen">
      <Text style={styles.heading}>Token 统计</Text>
      <View style={styles.row}>
        {(Object.keys(scopeLabels) as Scope[]).map((scope) => (
          <ScopeChoice key={scope} scope={scope} current={query.scope} change={change} />
        ))}
      </View>
      <View style={styles.row}>
        {(Object.keys(periods) as (keyof typeof periods)[]).map((period) => (
          <PeriodChoice key={period} period={period} onSelect={periodChange} />
        ))}
      </View>
      <Text style={styles.muted}>
        按本地日历统计，开始和结束日期均包含；当前范围 {dateText(query.from)} 至{" "}
        {dateText(query.to - 1)}。
      </Text>
      <View style={styles.row}>
        <View style={styles.field}>
          <Field label="开始日期">
            <FormTextInput
              accessibilityLabel="开始日期"
              value={from}
              onChangeText={setFrom}
              placeholder="YYYY-MM-DD"
            />
          </Field>
        </View>
        <View style={styles.field}>
          <Field label="结束日期">
            <FormTextInput
              accessibilityLabel="结束日期"
              value={to}
              onChangeText={setTo}
              placeholder="YYYY-MM-DD"
            />
          </Field>
        </View>
      </View>
      <Button size="sm" variant="outline" onPress={custom}>
        应用自定义日期
      </Button>
      {validation !== "" && (
        <Text style={styles.text} accessibilityRole="alert">
          {validation}
        </Text>
      )}
      <UsageScopeFilters query={query} objects={report.data?.objects} change={change} />
      <View style={styles.row}>
        <Button size="sm" variant="outline" onPress={clear}>
          清除全部筛选
        </Button>
        <Button size="sm" variant="outline" onPress={refresh}>
          刷新
        </Button>
      </View>
      {report.isPending && <Text style={styles.muted}>统计加载中</Text>}
      {report.isFetching && !report.isPending && <Text style={styles.muted}>正在刷新</Text>}
      {report.error && (
        <Text style={styles.text} accessibilityRole="alert">
          {report.error.message}
        </Text>
      )}
      {report.data && <UsageScopeReportView report={report.data} onFilter={change} />}
    </View>
  );
}
export function UsageScopeScreen({
  serverId,
  initialFilters = noFilters,
  initialScope = "project",
}: {
  serverId: string;
  initialFilters?: ScopeFilters;
  initialScope?: Scope;
}) {
  const { binding, supported } = useUsageBinding(serverId, "usageScopes");
  if (!supported)
    return (
      <Text style={styles.muted}>
        当前主机不支持 Project、机器人、任务 Token 统计，请升级主机。
      </Text>
    );
  if (!binding) return <Text style={styles.muted}>主机未连接，请连接后重试。</Text>;
  return (
    <ConnectedScopeScreen
      key={`${binding.key}:${JSON.stringify(initialFilters)}:${initialScope}`}
      binding={binding}
      initialFilters={initialFilters}
      initialScope={initialScope}
    />
  );
}
