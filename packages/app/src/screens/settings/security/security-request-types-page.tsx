/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Type rows bind rule actions to request identities. */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { SecurityRequestType, SecurityRequestTypeSummary } from "@getpaseo/protocol/messages";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { SearchField } from "@/components/ui/search-field";
import { useProjects } from "@/hooks/use-projects";
import { useHostFeature } from "@/runtime/host-features";
import { SettingsGroup } from "@/components/settings/headings/settings-group";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { downloadTextFile } from "@/utils/download-text-file";
import type { ProjectToolAuditRuleDraft } from "@/projects/permissions/project-call-permissions-model";
import {
  createToolRuleFromHistory,
  securityRequestProjectLabel,
} from "./security-request-history-model";
import { SecurityRequestPaginationControls } from "./security-request-pagination-controls";
import { serializeSecurityRequestTypeExport } from "./security-request-type-export";
import { paginateSecurityRequestTypeTree } from "./security-request-type-pagination";
import { applyIgnoredChildNodes, buildSecurityRequestTypeTree } from "./security-request-type-tree";
import { SecurityRequestTypeTreeList } from "./security-request-type-tree-list";
import { SecurityRequestPageHeader } from "./security-request-page-navigation";
import { SecurityToolRuleDialog } from "./security-tool-rule-dialog";
import { useSecurityRequestTypePreferences } from "./use-security-request-type-preferences";
import { useSecurityRequestTypes } from "./use-security-request-types";
import { useSecurityRequestTypeExpansion } from "./use-security-request-type-expansion";

export interface SecurityRequestTypesPageProps {
  serverId: string;
  scope: "global" | "project";
  projectId?: string;
  onBack(): void;
  onAddRule(rule: ProjectToolAuditRuleDraft): Promise<void> | void;
}

export function SecurityRequestTypesPage(props: SecurityRequestTypesPageProps) {
  const expansion = useSecurityRequestTypeExpansion();
  const supported = useHostFeature(props.serverId, "securityRequestHistory");
  const commandModesSupported = useHostFeature(props.serverId, "toolCommandMatchModes");
  const preferences = useSecurityRequestTypePreferences({
    serverId: props.serverId,
    scope: props.scope,
    ...(props.projectId ? { projectId: props.projectId } : {}),
  });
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
  const [queryText, setQueryText] = useState("");
  const [query, setQuery] = useState<string | undefined>();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [actionPending, setActionPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [downloadPending, setDownloadPending] = useState(false);
  const [pendingRule, setPendingRule] = useState<ProjectToolAuditRuleDraft | null>(null);
  const requestTypes = useSecurityRequestTypes({
    serverId: props.serverId,
    scope: props.scope,
    ...(props.projectId ? { projectId: props.projectId } : {}),
    ...(query ? { query } : {}),
    enabled: supported,
  });
  const completeRequestTypeTree = useMemo(
    () => buildSecurityRequestTypeTree(requestTypes.summaries),
    [requestTypes.summaries],
  );
  const requestTypeTree = useMemo(
    () => applyIgnoredChildNodes(completeRequestTypeTree, preferences.ignoredNodeIds),
    [completeRequestTypeTree, preferences.ignoredNodeIds],
  );
  const pagination = useMemo(
    () => paginateSecurityRequestTypeTree(requestTypeTree, page, pageSize),
    [page, pageSize, requestTypeTree],
  );
  useEffect(() => {
    if (page !== pagination.page) setPage(pagination.page);
  }, [page, pagination.page]);
  const projectLabel = useCallback(
    (summary: SecurityRequestTypeSummary) =>
      props.scope === "global"
        ? securityRequestProjectLabel(
            {
              projectId: summary.latestProjectId,
              projectName: summary.latestProjectName,
            },
            projectNames,
          )
        : null,
    [projectNames, props.scope],
  );
  const applyFilter = useCallback(() => {
    setQuery(queryText.trim() || undefined);
    setPage(1);
  }, [queryText]);
  const changePageSize = useCallback((nextPageSize: number) => {
    setPageSize(nextPageSize);
    setPage(1);
  }, []);
  const goPrevious = useCallback(() => {
    setPage((current) => Math.max(1, current - 1));
  }, []);
  const goNext = useCallback(() => {
    setPage((current) => Math.min(pagination.totalPages, current + 1));
  }, [pagination.totalPages]);
  const setIgnoreChildren = useCallback(
    (nodeId: string, ignored: boolean) => {
      void preferences.setIgnoreChildren(nodeId, ignored).catch(() => undefined);
    },
    [preferences],
  );
  const openRuleDialog = useCallback(
    (action: "allow" | "deny", requestType: SecurityRequestType) => {
      setActionError(null);
      setNotice(null);
      if (!commandModesSupported) {
        setActionError("当前 Host 不支持严格/宽松命令匹配，请升级 Host 后再添加规则。");
        return;
      }
      if (requestType.kind !== "tool") {
        setActionError("工具调用请求类型无效");
        return;
      }
      setPendingRule(
        createToolRuleFromHistory(
          requestType,
          action,
          `history-tool-${action}-${Date.now().toString(36)}`,
        ),
      );
    },
    [commandModesSupported],
  );
  const closeRuleDialog = useCallback(() => setPendingRule(null), []);
  const confirmRule = useCallback(
    async (rule: ProjectToolAuditRuleDraft) => {
      setActionPending(true);
      setActionError(null);
      setNotice(null);
      try {
        await props.onAddRule(rule);
        setNotice(
          rule.action === "allow" ? "已加入白名单草稿，请保存配置" : "已加入黑名单草稿，请保存配置",
        );
        setPendingRule(null);
      } catch (error) {
        setActionError(error instanceof Error ? error.message : String(error));
      } finally {
        setActionPending(false);
      }
    },
    [props],
  );
  const downloadRequestTypes = useCallback(async () => {
    setDownloadPending(true);
    setActionError(null);
    setNotice(null);
    try {
      const exportedAt = new Date().toISOString();
      await downloadTextFile({
        fileName: `paseo-tool-request-types-${exportedAt.slice(0, 10)}.json`,
        mimeType: "application/json",
        content: serializeSecurityRequestTypeExport({
          exportedAt,
          scope: props.scope,
          ...(props.projectId ? { projectId: props.projectId } : {}),
          ...(query ? { query } : {}),
          retentionDays: requestTypes.retentionDays,
          summaries: requestTypes.summaries,
        }),
      });
      setNotice(`已导出 ${requestTypes.summaries.length} 个工具调用请求类型`);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setDownloadPending(false);
    }
  }, [props.projectId, props.scope, query, requestTypes.retentionDays, requestTypes.summaries]);
  const refreshAction = useMemo(
    () => (
      <View style={styles.headerActions}>
        <Button size="sm" variant="ghost" onPress={expansion.expandAll}>
          全部展开
        </Button>
        <Button size="sm" variant="ghost" onPress={expansion.collapseAll}>
          全部折叠
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={requestTypes.isRefreshing}
          onPress={requestTypes.refresh}
        >
          刷新
        </Button>
        <Button
          size="sm"
          variant="ghost"
          loading={downloadPending}
          disabled={downloadPending || requestTypes.isLoading}
          onPress={downloadRequestTypes}
        >
          下载
        </Button>
      </View>
    ),
    [
      expansion.expandAll,
      expansion.collapseAll,
      downloadPending,
      downloadRequestTypes,
      requestTypes.isLoading,
      requestTypes.isRefreshing,
      requestTypes.refresh,
    ],
  );

  return (
    <>
      <SecurityRequestPageHeader title="工具调用请求类型" onBack={props.onBack} />
      <SettingsGroup
        title="工具调用请求类型"
        info={`汇总最近 ${requestTypes.retentionDays} 天的工具调用请求类型。`}
      >
        {!supported ? (
          <SettingsSection title="功能不可用">
            <Alert
              variant="warning"
              title="当前 Host 不支持安全请求历史"
              description="请升级 Host 后再查看请求类型。"
            />
          </SettingsSection>
        ) : (
          <>
            <SettingsSection title="查询条件">
              <View style={styles.filters}>
                <View style={styles.filterField}>
                  <Text style={settingsStyles.rowHint}>请求类型</Text>
                  <SearchField
                    fullWidth
                    clearAccessibilityLabel="清除请求类型"
                    value={queryText}
                    onChangeText={setQueryText}
                    placeholder="工具名或指令参数"
                    accessibilityLabel="请求类型"
                  />
                </View>
                <Button size="sm" onPress={applyFilter}>
                  查询
                </Button>
              </View>
            </SettingsSection>
            <SettingsSection title="请求类型" trailing={refreshAction} flush>
              {actionError || requestTypes.error || preferences.error ? (
                <Alert
                  variant="error"
                  title="请求类型操作失败"
                  description={actionError ?? requestTypes.error ?? preferences.error ?? "未知错误"}
                />
              ) : null}
              {!commandModesSupported ? (
                <Alert
                  variant="warning"
                  title="当前 Host 不支持命令匹配模式"
                  description="请升级 Host 后再从请求类型添加白名单或黑名单规则。"
                />
              ) : null}
              {notice ? <Text style={styles.notice}>{notice}</Text> : null}
              {requestTypes.summaries.length === 0 ? (
                <Text style={styles.empty}>
                  {requestTypes.isLoading ? "正在加载请求类型…" : "当前查询条件下暂无请求类型"}
                </Text>
              ) : (
                <SecurityRequestTypeTreeList
                  tree={pagination.tree}
                  expansion={expansion}
                  actionDisabled={actionPending || !commandModesSupported}
                  ignoredNodeIds={preferences.ignoredNodeIds}
                  ignoreChildrenDisabled={!preferences.isLoaded || preferences.isSaving}
                  projectLabel={projectLabel}
                  onAddRule={openRuleDialog}
                  onSetIgnoreChildren={setIgnoreChildren}
                />
              )}
              <SecurityRequestPaginationControls
                page={pagination.page}
                pageSize={pageSize}
                hasNext={pagination.page < pagination.totalPages}
                disabled={requestTypes.isRefreshing}
                onPrevious={goPrevious}
                onNext={goNext}
                onPageSizeChange={changePageSize}
              />
            </SettingsSection>
          </>
        )}
      </SettingsGroup>
      <SecurityToolRuleDialog
        rule={pendingRule}
        error={actionError}
        saving={actionPending}
        onClose={closeRuleDialog}
        onConfirm={confirmRule}
      />
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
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
    minWidth: 220,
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
  headerActions: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    flexShrink: 1,
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
}));
