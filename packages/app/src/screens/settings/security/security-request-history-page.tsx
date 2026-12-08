/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- History rows bind selection to record identities. */
import { formatSystemDateTime } from "@/utils/system-clock";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { PressHighlight } from "@/components/ui/press-highlight";
import { StyleSheet } from "react-native-unistyles";
import type {
  SecurityRequestHistoryKind,
  SecurityRequestHistoryRecord,
} from "@getpaseo/protocol/messages";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { SearchField } from "@/components/ui/search-field";
import { useProjects } from "@/hooks/use-projects";
import { useHostFeature } from "@/runtime/host-features";
import { SettingsGroup } from "@/components/settings/headings/settings-group";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { SecurityRequestHistoryContextFilters } from "./security-request-history-context-filters";
import {
  buildSecurityHistoryContextDirectory,
  securityHistoryContextLabel,
} from "./security-request-history-context-model";
import {
  parseSecurityHistoryTimeRange,
  securityRequestProjectLabel,
  securityRequestResult,
  securityRequestTypeLabel,
} from "./security-request-history-model";
import { SecurityRequestPaginationControls } from "./security-request-pagination-controls";
import { SecurityRequestPageHeader } from "./security-request-page-navigation";
import { useSecurityRequestHistoryPage } from "./use-security-request-history-page";
import { SecurityHttpRequestContent } from "./security-http-request-content";

export interface SecurityRequestHistoryPageProps {
  serverId: string;
  scope: "global" | "project";
  projectId?: string;
  kind?: SecurityRequestHistoryKind;
  onBack(): void;
}

function formatTimestamp(value: string): string {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : formatSystemDateTime(parsed);
}

function shouldIncludeRequestContent(kind: SecurityRequestHistoryKind, supported: boolean) {
  return supported && kind === "external_proxy";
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

export function SecurityRequestHistoryPage(props: SecurityRequestHistoryPageProps) {
  const kind = props.kind ?? "tool_audit";
  const title = kind === "external_proxy" ? "外部代理请求历史" : "工具调用请求历史";
  const supported = useHostFeature(props.serverId, "securityRequestHistory");
  const contextSupported = useHostFeature(props.serverId, "securityRequestHistoryContextFilters");
  const contentSupported = useHostFeature(props.serverId, "securityRequestHistoryContent");
  const { projects } = useProjects({ enabled: supported });
  const contextDirectory = useMemo(
    () => buildSecurityHistoryContextDirectory(projects, props.serverId),
    [projects, props.serverId],
  );
  const projectNames = useMemo(
    () => new Map(contextDirectory.projects.map((project) => [project.id, project.label])),
    [contextDirectory.projects],
  );
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState("");
  const projectFilterId = props.scope === "project" ? (props.projectId ?? "") : selectedProjectId;
  const changeProject = useCallback(
    (projectId: string) => {
      if (projectId === selectedProjectId) return;
      setSelectedProjectId(projectId);
      setSelectedWorkspaceId("");
    },
    [selectedProjectId],
  );
  const [queryText, setQueryText] = useState("");
  const [fromText, setFromText] = useState("");
  const [toText, setToText] = useState("");
  const [filters, setFilters] = useState<{
    projectId?: string;
    workspaceId?: string;
    query?: string;
    fromTimestamp?: string;
    toTimestamp?: string;
  }>({});
  const [pageSize, setPageSize] = useState(10);
  const [cursorStack, setCursorStack] = useState<Array<string | undefined>>([undefined]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [filterError, setFilterError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const cursor = cursorStack.at(-1);
  let queryProjectId = contextSupported ? filters.projectId : undefined;
  if (props.scope === "project") queryProjectId = props.projectId;
  const history = useSecurityRequestHistoryPage({
    serverId: props.serverId,
    scope: props.scope,
    kind,
    view: "history",
    ...filters,
    projectId: queryProjectId,
    workspaceId: contextSupported ? filters.workspaceId : undefined,
    ...(cursor ? { cursor } : {}),
    limit: pageSize,
    enabled: supported,
    includeHttpRequestContent: shouldIncludeRequestContent(kind, contentSupported),
  });
  const visibleIds = useMemo(() => history.records.map((record) => record.id), [history.records]);
  const allSelected =
    visibleIds.length > 0 && visibleIds.every((recordId) => selectedIds.has(recordId));

  useEffect(() => {
    setSelectedIds(new Set());
  }, [cursor, filters, pageSize]);

  const applyFilters = useCallback(() => {
    setFilterError(null);
    setNotice(null);
    try {
      const range = parseSecurityHistoryTimeRange({ from: fromText, to: toText });
      const query = queryText.trim();
      setFilters({
        ...(contextSupported && props.scope === "global" && selectedProjectId
          ? { projectId: selectedProjectId }
          : {}),
        ...(contextSupported && selectedWorkspaceId ? { workspaceId: selectedWorkspaceId } : {}),
        ...(query ? { query } : {}),
        ...range,
      });
      setCursorStack([undefined]);
    } catch (error) {
      setFilterError(error instanceof Error ? error.message : String(error));
    }
  }, [
    contextSupported,
    fromText,
    props.scope,
    queryText,
    selectedProjectId,
    selectedWorkspaceId,
    toText,
  ]);
  const changePageSize = useCallback((nextPageSize: number) => {
    setPageSize(nextPageSize);
    setCursorStack([undefined]);
  }, []);
  const goPrevious = useCallback(() => {
    setCursorStack((current) => (current.length > 1 ? current.slice(0, -1) : current));
  }, []);
  const goNext = useCallback(() => {
    if (!history.nextCursor) return;
    setCursorStack((current) => [...current, history.nextCursor ?? undefined]);
  }, [history.nextCursor]);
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
  const deleteSelected = useCallback(async () => {
    if (selectedIds.size === 0) return;
    setNotice(null);
    try {
      const deletedCount = await history.deleteRecords([...selectedIds]);
      setSelectedIds(new Set());
      setNotice(`已删除 ${deletedCount} 条请求历史`);
    } catch {
      // The mutation error remains visible through history.error for retry.
    }
  }, [history, selectedIds]);
  const historyActions = useMemo(
    () => (
      <View style={styles.actions}>
        <Button size="sm" variant="ghost" disabled={history.isRefreshing} onPress={history.refresh}>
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
    ),
    [deleteSelected, history.isDeleting, history.isRefreshing, history.refresh, selectedIds.size],
  );

  return (
    <>
      <SecurityRequestPageHeader title={title} onBack={props.onBack} />
      <SettingsGroup
        title={title}
        info={`保留最近 ${history.retentionDays} 天记录，可按 Project、Workspace、时间范围和请求类型查询。`}
      >
        {!supported ? (
          <SettingsSection title="功能不可用">
            <Alert
              variant="warning"
              title="当前 Host 不支持安全请求历史"
              description="请升级 Host 后再查看和管理请求历史。"
            />
          </SettingsSection>
        ) : (
          <>
            <SettingsSection title="查询条件">
              {!contextSupported ? (
                <Alert
                  variant="warning"
                  title="当前 Host 不支持 Project / Workspace 筛选"
                  description="请升级 Host 后使用归属筛选；仍可按请求类型和时间查询历史。"
                />
              ) : null}
              <View style={styles.filters}>
                {contextSupported ? (
                  <SecurityRequestHistoryContextFilters
                    directory={contextDirectory}
                    scope={props.scope}
                    projectId={projectFilterId}
                    workspaceId={selectedWorkspaceId}
                    onProjectChange={changeProject}
                    onWorkspaceChange={setSelectedWorkspaceId}
                  />
                ) : null}
                <View style={styles.filterField}>
                  <Text style={settingsStyles.rowHint}>请求类型</Text>
                  <SearchField
                    fullWidth
                    clearAccessibilityLabel="清除请求类型"
                    value={queryText}
                    onChangeText={setQueryText}
                    placeholder={
                      kind === "external_proxy" ? "方法、主机、路径或解密失败" : "工具名或指令参数"
                    }
                    accessibilityLabel="请求类型"
                  />
                </View>
                <View style={styles.filterField}>
                  <Text style={settingsStyles.rowHint}>开始时间</Text>
                  <FormTextInput
                    value={fromText}
                    onChangeText={setFromText}
                    placeholder="YYYY-MM-DD HH:mm"
                    accessibilityLabel="开始时间"
                  />
                </View>
                <View style={styles.filterField}>
                  <Text style={settingsStyles.rowHint}>结束时间</Text>
                  <FormTextInput
                    value={toText}
                    onChangeText={setToText}
                    placeholder="YYYY-MM-DD HH:mm"
                    accessibilityLabel="结束时间"
                  />
                </View>
                <Button size="sm" onPress={applyFilters}>
                  查询
                </Button>
              </View>
              {filterError ? (
                <Alert variant="error" title="查询条件无效" description={filterError} />
              ) : null}
            </SettingsSection>
            <SettingsSection title="请求历史" trailing={historyActions} flush>
              {history.error ? (
                <Alert variant="error" title="请求历史操作失败" description={history.error} />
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
                  {history.isLoading ? "正在加载请求历史…" : "当前查询条件下暂无请求历史"}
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
                          {` · Workspace：${securityHistoryContextLabel(
                            record.workspaceId,
                            contextDirectory.workspaces,
                            "未关联 Workspace",
                          )}`}
                        </Text>
                        <Text selectable style={settingsStyles.rowHint}>
                          {result.reason}
                          {record.deniedLayer ? ` · ${record.deniedLayer}` : ""}
                          {record.matchedRuleId ? ` · ${record.matchedRuleId}` : ""}
                        </Text>
                        <SecurityHttpRequestContent record={record} />
                      </View>
                      <Text style={record.allowed ? styles.allowed : styles.denied}>
                        {result.label}
                      </Text>
                    </View>
                  );
                })
              )}
              <SecurityRequestPaginationControls
                page={cursorStack.length}
                pageSize={pageSize}
                hasNext={history.nextCursor !== null}
                disabled={history.isRefreshing}
                onPrevious={goPrevious}
                onNext={goNext}
                onPageSizeChange={changePageSize}
              />
            </SettingsSection>
          </>
        )}
      </SettingsGroup>
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  pressHighlight: { backgroundColor: theme.colors.interactionHighlight },
  filters: {
    alignItems: "flex-end",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[3],
    padding: theme.spacing[3],
  },
  filterField: {
    flex: 1,
    gap: theme.spacing[1],
    minWidth: 190,
  },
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
  empty: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    padding: theme.spacing[4],
  },
  notice: {
    color: theme.colors.success,
    fontSize: theme.fontSize.sm,
    padding: theme.spacing[3],
  },
  selectAllRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: theme.spacing[2],
    padding: theme.spacing[3],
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
    fontWeight: "700",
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
}));
