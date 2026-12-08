/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-jsx-as-prop -- History rows bind selection and rule actions to their request identity. */
import { formatSystemDateTime } from "@/utils/system-clock";
import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { PressHighlight } from "@/components/ui/press-highlight";
import { StyleSheet } from "react-native-unistyles";
import type {
  SecurityRequestHistoryKind,
  SecurityRequestHistoryRecord,
  SecurityRequestType,
} from "@getpaseo/protocol/messages";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useProjects } from "@/hooks/use-projects";
import { useHostFeature } from "@/runtime/host-features";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import {
  securityRequestProjectLabel,
  securityRequestResult,
  securityRequestTypeLabel,
} from "./security-request-history-model";
import { useSecurityRequestHistory } from "./use-security-request-history";

export interface SecurityRequestHistorySectionProps {
  serverId: string;
  scope: "global" | "project";
  projectId?: string;
  kind: SecurityRequestHistoryKind;
  onAddRule(action: "allow" | "deny", requestType: SecurityRequestType): Promise<void> | void;
}

function formatTimestamp(value: string): string {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : formatSystemDateTime(parsed);
}

function HistoryCheckbox(props: {
  selected: boolean;
  label: string;
  onPress(): void;
  disabled?: boolean;
}) {
  const accessibilityState = useMemo(
    () => ({ checked: props.selected, disabled: props.disabled === true }),
    [props.disabled, props.selected],
  );
  return (
    <PressHighlight
      highlightStyle={styles.pressHighlight}
      accessibilityRole="checkbox"
      accessibilityLabel={props.label}
      accessibilityState={accessibilityState}
      disabled={props.disabled}
      onPress={props.onPress}
      style={[
        styles.checkbox,
        props.selected && styles.checkboxSelected,
        props.disabled && styles.disabled,
      ]}
    >
      {props.selected ? <Text style={styles.checkmark}>✓</Text> : null}
    </PressHighlight>
  );
}

function RequestResult({ allowed, label }: { allowed: boolean; label?: string }) {
  return (
    <Text style={allowed ? styles.allowed : styles.denied}>
      {label ?? (allowed ? "已允许" : "已拦截")}
    </Text>
  );
}

export function SecurityRequestHistorySection(props: SecurityRequestHistorySectionProps) {
  const supported = useHostFeature(props.serverId, "securityRequestHistory");
  const { projects } = useProjects({ enabled: props.scope === "global" && supported });
  const projectNames = useMemo(() => {
    const result = new Map<string, string>();
    for (const project of projects) {
      for (const host of project.hosts) {
        if (host.serverId === props.serverId) {
          result.set(host.projectId, host.projectCustomName ?? host.projectName);
        }
      }
    }
    return result;
  }, [projects, props.serverId]);
  const history = useSecurityRequestHistory({
    serverId: props.serverId,
    scope: props.scope,
    ...(props.projectId ? { projectId: props.projectId } : {}),
    kind: props.kind,
    enabled: supported,
  });
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [actionPending, setActionPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const titlePrefix = props.kind === "external_proxy" ? "外部代理" : "工具调用";
  const visibleIds = useMemo(() => history.records.map((record) => record.id), [history.records]);
  const allSelected =
    visibleIds.length > 0 && visibleIds.every((recordId) => selectedIds.has(recordId));

  const toggle = useCallback((recordId: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(recordId)) next.delete(recordId);
      else next.add(recordId);
      return next;
    });
  }, []);

  const toggleAll = useCallback(() => {
    setSelectedIds((current) => {
      if (visibleIds.length > 0 && visibleIds.every((recordId) => current.has(recordId))) {
        return new Set();
      }
      return new Set(visibleIds);
    });
  }, [visibleIds]);

  const addRule = useCallback(
    async (action: "allow" | "deny", requestType: SecurityRequestType) => {
      setActionPending(true);
      setActionError(null);
      setNotice(null);
      try {
        await props.onAddRule(action, requestType);
        setNotice(
          action === "allow" ? "已加入白名单草稿，请保存配置" : "已加入黑名单草稿，请保存配置",
        );
      } catch (error) {
        setActionError(error instanceof Error ? error.message : String(error));
      } finally {
        setActionPending(false);
      }
    },
    [props],
  );

  const deleteSelected = useCallback(async () => {
    if (selectedIds.size === 0) return;
    setActionError(null);
    setNotice(null);
    try {
      const deletedCount = await history.deleteRecords([...selectedIds]);
      setSelectedIds(new Set());
      setNotice(`已删除 ${deletedCount} 条请求历史`);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  }, [history, selectedIds]);

  if (!supported) {
    return (
      <SettingsSection title={`${titlePrefix}请求历史`}>
        <Alert
          variant="warning"
          title="当前 Host 不支持安全请求历史"
          description="请升级 Host 后再查看和管理请求历史。"
        />
      </SettingsSection>
    );
  }

  return (
    <>
      <SettingsSection title={`${titlePrefix}请求类型`} flush>
        {history.summaries.length === 0 ? (
          <Text style={styles.empty}>
            {history.isLoading
              ? "正在加载请求类型…"
              : `最近 ${history.retentionDays} 天暂无请求类型`}
          </Text>
        ) : (
          history.summaries.map((summary) => (
            <View key={securityRequestTypeLabel(summary.requestType)} style={styles.row}>
              <View style={styles.copy}>
                <Text selectable style={settingsStyles.rowTitle}>
                  {securityRequestTypeLabel(summary.requestType)}
                </Text>
                <Text style={settingsStyles.rowHint}>
                  {history.retentionDays} 天内 {summary.count} 次 · 最近{" "}
                  {formatTimestamp(summary.latestTimestamp)}
                  {props.scope === "global"
                    ? ` · ${securityRequestProjectLabel(
                        {
                          projectId: summary.latestProjectId,
                          projectName: summary.latestProjectName,
                        },
                        projectNames,
                      )}`
                    : ""}
                </Text>
              </View>
              <RequestResult allowed={summary.latestAllowed} />
              <View style={styles.actions}>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={actionPending}
                  onPress={() => addRule("allow", summary.requestType)}
                >
                  加入白名单
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={actionPending}
                  onPress={() => addRule("deny", summary.requestType)}
                >
                  加入黑名单
                </Button>
              </View>
            </View>
          ))
        )}
      </SettingsSection>
      <SettingsSection
        title={`${titlePrefix}请求历史`}
        trailing={
          <View style={styles.actions}>
            <Button
              size="sm"
              variant="ghost"
              disabled={history.isRefreshing}
              onPress={history.refresh}
            >
              刷新
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={selectedIds.size === 0 || history.isDeleting}
              loading={history.isDeleting}
              onPress={deleteSelected}
            >
              删除已选（{selectedIds.size}）
            </Button>
          </View>
        }
        flush
      >
        {actionError || history.error ? (
          <Alert
            variant="error"
            title="请求历史操作失败"
            description={actionError ?? history.error ?? "未知错误"}
          />
        ) : null}
        {notice ? <Text style={styles.notice}>{notice}</Text> : null}
        {history.records.length > 0 ? (
          <View style={styles.selectAllRow}>
            <HistoryCheckbox
              selected={allSelected}
              disabled={history.isDeleting}
              label="全选当前页"
              onPress={toggleAll}
            />
            <Text style={settingsStyles.rowHint}>全选当前页</Text>
          </View>
        ) : null}
        {history.records.length === 0 ? (
          <Text style={styles.empty}>
            {history.isLoading
              ? "正在加载请求历史…"
              : `最近 ${history.retentionDays} 天暂无请求历史`}
          </Text>
        ) : (
          history.records.map((record: SecurityRequestHistoryRecord) => {
            const result = securityRequestResult(record);
            return (
              <View key={record.id} style={styles.row}>
                <HistoryCheckbox
                  selected={selectedIds.has(record.id)}
                  disabled={history.isDeleting}
                  label={`选择 ${securityRequestTypeLabel(record.requestType)}`}
                  onPress={() => toggle(record.id)}
                />
                <View style={styles.copy}>
                  <Text selectable style={settingsStyles.rowTitle}>
                    {securityRequestTypeLabel(record.requestType)}
                  </Text>
                  <Text style={settingsStyles.rowHint}>
                    {formatTimestamp(record.timestamp)}
                    {props.scope === "global"
                      ? ` · ${securityRequestProjectLabel(record, projectNames)}`
                      : ""}
                  </Text>
                  <Text selectable style={settingsStyles.rowHint}>
                    {result.reason}
                    {record.deniedLayer ? ` · ${record.deniedLayer}` : ""}
                    {record.matchedRuleId ? ` · ${record.matchedRuleId}` : ""}
                  </Text>
                </View>
                <RequestResult allowed={record.allowed} label={result.label} />
              </View>
            );
          })
        )}
        {history.hasMore ? (
          <View style={styles.loadMore}>
            <Button
              size="sm"
              variant="ghost"
              loading={history.isLoadingMore}
              disabled={history.isLoadingMore}
              onPress={history.loadMore}
            >
              加载更多
            </Button>
          </View>
        ) : null}
      </SettingsSection>
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  pressHighlight: { backgroundColor: theme.colors.interactionHighlight },
  row: {
    alignItems: "center",
    borderTopColor: theme.colors.border,
    borderTopWidth: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[3],
    padding: theme.spacing[3],
  },
  copy: {
    flex: 1,
    gap: theme.spacing[1],
    minWidth: 220,
  },
  actions: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  checkbox: {
    alignItems: "center",
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.sm,
    borderWidth: 1,
    height: 22,
    justifyContent: "center",
    width: 22,
  },
  checkboxSelected: {
    backgroundColor: theme.colors.primary,
    borderColor: theme.colors.primary,
  },
  checkmark: {
    color: theme.colors.primaryForeground,
    fontSize: theme.fontSize.sm,
  },
  disabled: {
    opacity: theme.opacity[50],
  },
  allowed: {
    color: theme.colors.success,
    fontSize: theme.fontSize.sm,
  },
  denied: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
  },
  empty: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    padding: theme.spacing[4],
  },
  notice: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    paddingHorizontal: theme.spacing[4],
    paddingTop: theme.spacing[3],
  },
  selectAllRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: theme.spacing[2],
    padding: theme.spacing[3],
  },
  loadMore: {
    alignItems: "center",
    padding: theme.spacing[3],
  },
}));
