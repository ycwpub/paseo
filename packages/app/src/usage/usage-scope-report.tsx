import { useCallback } from "react";
import { Text, View } from "react-native";
import type {
  UsageScopeReport,
  UsageScopeTotals,
} from "@getpaseo/protocol/usage/usage-scope-messages";
import { Button } from "@/components/ui/button";
import { observedValue } from "./usage-model";
import { usageStyles as styles } from "./usage-report-view";
import { objectLabel, scopeLabels, type ScopeFilters } from "./usage-scope-model";

function Totals({ totals: t }: { totals: UsageScopeTotals }) {
  const c = t.coverage;
  const amountLabel = (amount: number, rows: number) =>
    `${observedValue(amount, rows)}${rows > 0 && rows < t.calls ? `（部分已知 ${rows}/${t.calls} 次）` : ""}`;
  const values = [
    ["输入", amountLabel(t.inputTokens, c.inputTokensRows)],
    ["输出", amountLabel(t.outputTokens, c.outputTokensRows)],
    ["缓存读取", amountLabel(t.cachedInputTokens, c.cachedInputTokensRows)],
    ["缓存写入", amountLabel(t.cachedWriteTokens, c.cachedWriteTokensRows)],
    [
      "原生总 Token",
      t.totalTokens === null
        ? "未知"
        : `${t.totalTokens.toLocaleString()}（覆盖 ${t.totalTokensRows}/${t.calls} 次）`,
    ],
    ["调用次数", String(t.calls)],
    ["已知 USD", amountLabel(t.totalCostUsd, c.pricedRows)],
  ];
  return (
    <View style={styles.row}>
      {values.map(([label, value]) => (
        <View key={label} style={styles.field}>
          <Text style={styles.muted}>{label}</Text>
          <Text style={styles.text}>{value}</Text>
        </View>
      ))}
    </View>
  );
}

function ScopeGroup({
  group: g,
  scope,
  onFilter,
}: {
  group: UsageScopeReport["groups"][number];
  scope: UsageScopeReport["scope"];
  onFilter: (filters: ScopeFilters) => void;
}) {
  const filter = useCallback(() => {
    if (scope === "project") onFilter({ projectId: g.id });
    else if (scope === "bot") onFilter({ botId: g.id });
    else onFilter({ taskId: g.id, taskType: g.taskType ?? undefined });
  }, [g, scope, onFilter]);
  return (
    <View style={styles.section}>
      <Text style={styles.text}>{objectLabel(g)}</Text>
      {g.name && g.id && (
        <Text style={styles.muted} selectable>
          {g.id}
        </Text>
      )}
      <Totals totals={g.totals} />
      <Button size="sm" variant="outline" onPress={filter}>
        筛选此{scopeLabels[scope]}
      </Button>
    </View>
  );
}

export function UsageScopeReportView({
  report,
  onFilter,
}: {
  report: UsageScopeReport;
  onFilter: (filters: ScopeFilters) => void;
}) {
  return (
    <View style={styles.section} testID="usage-scope-report">
      <Text style={styles.heading}>用量汇总</Text>
      <Totals totals={report.totals} />
      <Text style={styles.muted}>
        三个视图来自同一调用账本，不能相加；重试按同一任务合并展示，每次调用仍计入消耗。缓存单独展示，不重复加到原生总
        Token。
      </Text>
      <Text style={styles.heading}>{scopeLabels[report.scope]} 排行</Text>
      {report.groups.length === 0 && <Text style={styles.muted}>当前筛选暂无调用记录</Text>}
      {report.groups.slice(0, 100).map((g) => (
        <ScopeGroup
          key={JSON.stringify([g.id, g.taskType])}
          group={g}
          scope={report.scope}
          onFilter={onFilter}
        />
      ))}
      {report.groups.length > 100 && (
        <Text style={styles.muted}>
          显示前 100 / {report.groups.length} 个对象，请缩小筛选范围。
        </Text>
      )}
      <Text style={styles.heading}>覆盖范围</Text>
      <Text style={styles.text}>
        未知归属调用：Project {report.attribution.projectUnknownRows} · 机器人{" "}
        {report.attribution.botUnknownRows} · 任务 {report.attribution.taskUnknownRows}
      </Text>
      <Text style={styles.muted}>
        保留 {report.retention.retainedRows} / {report.retention.rowLimit} 行；已淘汰{" "}
        {report.retention.evictedRows ?? "未知"}{" "}
        行；历史覆盖不完整。归属从调用时开始记录，历史缺失归属不推断。
      </Text>
      <Text style={styles.muted}>
        最早保留：
        {report.retention.retainedFrom === null
          ? "未知"
          : new Date(report.retention.retainedFrom).toLocaleString()}
        。金额包含 Provider 已报告金额和估算，缺失字段显示未知。
      </Text>
    </View>
  );
}
