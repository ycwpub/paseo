import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { UsageReport, UsageTotals } from "@getpaseo/protocol/usage/usage-messages";
import { filterLabels, observedValue, usageDimensions } from "./usage-model";

export const usageStyles = StyleSheet.create((theme) => ({
  section: { gap: theme.spacing[3], marginBottom: theme.spacing[6] },
  heading: { color: theme.colors.foreground, fontSize: 18, fontWeight: "600" },
  text: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  muted: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  row: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[3] },
  field: { flexGrow: 1, flexBasis: 210, minWidth: 150 },
  bar: { height: 5, backgroundColor: theme.colors.accent, borderRadius: 3 },
}));
const numeric = (value: number, rows: number) => observedValue(value, rows);

function Totals({ value }: { value: UsageTotals }) {
  const coverage = value.coverage;
  return (
    <Text style={usageStyles.text}>
      {`调用: ${value.calls}；输入 tokens: ${numeric(value.inputTokens, coverage.inputTokensRows)}；输出 tokens: ${numeric(value.outputTokens, coverage.outputTokensRows)}；已知 USD: ${numeric(value.totalCostUsd, coverage.pricedRows)}`}
    </Text>
  );
}

export function UsageReportView({ report }: { report: UsageReport }) {
  const { totals, retention } = report;
  const coverage = totals.coverage;
  const tokens = [
    ["输入 tokens", totals.inputTokens, coverage.inputTokensRows],
    ["输出 tokens", totals.outputTokens, coverage.outputTokensRows],
    ["缓存读取 tokens", totals.cachedInputTokens, coverage.cachedInputTokensRows],
    ["缓存写入 tokens", totals.cachedWriteTokens, coverage.cachedWriteTokensRows],
  ] as const;
  const max = Math.max(1, ...tokens.filter(([, , rows]) => rows > 0).map(([, amount]) => amount));
  return (
    <>
      <View style={usageStyles.section}>
        <Text style={usageStyles.heading}>用量汇总</Text>
        <Totals value={totals} />
        <Text style={usageStyles.muted}>
          仅保留的调用尝试；[from,to) UTC。Provider/list/managed
          估算不是实际账单；缺失字段与未知金额不按零处理。
        </Text>
        <Text style={usageStyles.text}>
          {`Provider 已报告 billed USD: ${numeric(totals.billedCostUsd, coverage.billedRows)}；Provider 估算 USD: ${numeric(totals.providerEstimatedCostUsd, coverage.providerEstimatedRows)}；未知定价 USD: ${numeric(totals.unknownPricingCostUsd, coverage.unknownPricingRows)}；未分类 USD: ${numeric(totals.unclassifiedCostUsd, coverage.unclassifiedPriceRows)}`}
        </Text>
      </View>
      <View style={usageStyles.section} testID="usage-trend">
        <Text style={usageStyles.heading}>每日趋势 (UTC)</Text>
        {report.days.length === 0 ? (
          <Text style={usageStyles.muted}>暂无每日记录</Text>
        ) : (
          report.days.slice(-90).map((day) => (
            <View key={day.day}>
              <Text style={usageStyles.text}>{day.day}</Text>
              <Totals value={day.totals} />
            </View>
          ))
        )}
        {report.days.length > 90 && (
          <Text style={usageStyles.muted}>显示最近 90 / {report.days.length} 个有记录的日期</Text>
        )}
      </View>
      <View style={usageStyles.section} testID="usage-tokens">
        <Text style={usageStyles.heading}>Token / 缓存分布</Text>
        {tokens.map(([label, amount, rows]) => (
          <View key={label}>
            <Text style={usageStyles.text}>
              {label}: {numeric(amount, rows)} (已观测行 {rows})
            </Text>
            {rows > 0 && <View style={[usageStyles.bar, { width: `${(amount / max) * 100}%` }]} />}
          </View>
        ))}
        <Text style={usageStyles.muted}>
          各字段按原生口径分别显示；未知 token scope 不推断可相加，不把上下文窗口当消耗。
        </Text>
      </View>
      <View style={usageStyles.section}>
        <Text style={usageStyles.heading}>维度分组</Text>
        {usageDimensions
          .filter((dimension) => report.groups[dimension])
          .map((dimension) => (
            <View key={dimension}>
              <Text style={usageStyles.text}>{filterLabels[dimension]}</Text>
              {report.groups[dimension]!.length === 0 && (
                <Text style={usageStyles.muted}>暂无分组记录</Text>
              )}
              {report.groups[dimension]!.slice(0, 100).map((group) => (
                <View key={JSON.stringify(group.value)}>
                  <Text style={usageStyles.text}>{group.value ?? "未知归属"}</Text>
                  <Totals value={group.totals} />
                </View>
              ))}
              {report.groups[dimension]!.length > 100 && (
                <Text style={usageStyles.muted}>仅显示前 100 个分组，请缩小筛选范围</Text>
              )}
            </View>
          ))}
      </View>
      <View style={usageStyles.section} testID="usage-ranking">
        <Text style={usageStyles.heading}>会话排行 (最多 100)</Text>
        {report.sessions.length === 0 ? (
          <Text style={usageStyles.muted}>暂无会话记录</Text>
        ) : (
          report.sessions.map((session) => (
            <View key={JSON.stringify(session.value)}>
              <Text style={usageStyles.text}>{session.value ?? "未知会话"}</Text>
              <Totals value={session.totals} />
            </View>
          ))
        )}
      </View>
      <View style={usageStyles.section} testID="usage-coverage">
        <Text style={usageStyles.heading}>覆盖范围 / 来源</Text>
        <Text
          style={usageStyles.text}
        >{`保留 ${retention.retainedRows} / ${retention.rowLimit} 行；起点 ${retention.retainedFrom === null ? "未知" : new Date(retention.retainedFrom).toISOString()}；已淘汰 ${retention.evictedRows ?? "未知"} 行；历史覆盖不完整`}</Text>
        <Text
          style={usageStyles.text}
        >{`窗口 ${new Date(report.from).toISOString()} 至 ${new Date(report.to).toISOString()} (右侧不含)`}</Text>
        {Object.entries(coverage)
          .filter(([key]) => key !== "nativeSources" && key !== "provenance")
          .map(([key, value]) => (
            <Text key={key} style={usageStyles.muted}>
              {key}: {String(value)}
            </Text>
          ))}
        <Text style={usageStyles.muted}>
          missing: 缺失字段；partialKnown: 部分已知；mainLoop:
          仅主循环；unknownPrefix/Scope/Pricing/Currency: 未知前缀/范围/价格/币种。
        </Text>
        <Text style={usageStyles.text}>原生来源分布</Text>
        {coverage.nativeSources.length === 0 && (
          <Text style={usageStyles.muted}>暂无原生来源证据</Text>
        )}
        {coverage.nativeSources.slice(0, 100).map((value) => (
          <Text key={value.source} style={usageStyles.text}>
            {value.source}: {value.observations}
          </Text>
        ))}
        <Text style={usageStyles.text}>字段 provenance 分布 ({coverage.provenance.length})</Text>
        {coverage.provenance.length === 0 && (
          <Text style={usageStyles.muted}>暂无字段来源证据</Text>
        )}
        {coverage.provenance.slice(0, 100).map((value) => (
          <Text
            key={JSON.stringify([
              value.source,
              value.field,
              value.basis,
              value.coverage,
              value.pricingKind,
              value.pricingSource,
              value.currency,
            ])}
            style={usageStyles.text}
          >
            {`${value.source} / ${value.field} / ${value.basis} / ${value.coverage} / ${value.pricingKind ?? "未知"} / ${value.pricingSource ?? "未知"} / ${value.currency ?? "未知币种"}: observations=${value.observations}, observed=${value.observed}, prefixUnknown=${value.prefixUnknown}`}
          </Text>
        ))}
        {(coverage.nativeSources.length > 100 || coverage.provenance.length > 100) && (
          <Text style={usageStyles.muted}>
            来源明细仅显示前 100 条；完整明细可用 usage report JSON 查询。
          </Text>
        )}
      </View>
    </>
  );
}
