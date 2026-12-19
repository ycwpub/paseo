import { useCallback, useEffect, useMemo, useState } from "react";
import { formatSystemDateTime } from "@/utils/system-clock";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type {
  LarkChannelBotStatus,
  LarkSubstituteMode,
  LarkSubstituteTask,
  LarkSubstituteTaskSource,
  LarkSubstituteTaskStatus,
  LarkSubstituteScanJob,
} from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { TokenStatisticsAction } from "@/usage/token-statistics-action";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { settingsStyles } from "@/styles/settings";
import { confirmDialog } from "@/utils/confirm-dialog";
import { LarkTaskMessageContent } from "./lark-task-message-content";
import { LarkTaskSelection } from "./lark-task-selection";
import { LarkTaskWorkspaceAction } from "./lark-task-workspace-action";
import {
  getLarkSubstituteManualScanRangeDefaults,
  parseLarkSubstituteManualScanRange,
} from "./lark-substitute-manual-scan-range";
import {
  larkSubstituteFailureAdvice,
  larkSubstituteFailureStageLabel,
} from "./lark-substitute-task-failure-display";
import {
  isLarkUserOAuthRequiredError,
  LarkUserOAuthErrorAction,
} from "./lark-user-oauth-error-action";
import { useLarkSubstituteTasks } from "./use-lark-substitute-tasks";
import { LarkTaskReplyControls, larkTaskStatusLabel } from "./lark-task-reply-controls";
import { LarkTaskIdentityDetails } from "./lark-task-identity-details";

function formatDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : formatSystemDateTime(date);
}

function sourceLabel(source: LarkSubstituteTaskSource): string {
  switch (source) {
    case "group_listener":
      return "群消息监听";
    case "group_scan":
      return "群消息扫描";
    case "private_scan":
      return "私聊扫描";
  }
}

function statusLabel(status: LarkSubstituteTaskStatus): string {
  switch (status) {
    case "pending":
      return "待执行";
    case "paused":
      return "已暂停";
    case "running":
      return "执行中";
    case "completed":
      return "已完成";
    case "skipped":
      return "已跳过";
    case "failed":
      return "失败";
    default:
      return larkTaskStatusLabel(status);
  }
}

function scanResultMessage(summary: {
  enabledModeCount: number;
  groupScanCount: number;
  privateScanCount: number;
}): string {
  if (summary.groupScanCount + summary.privateScanCount > 0) {
    return `扫描完成：群消息扫描 ${summary.groupScanCount} 个，私聊扫描 ${summary.privateScanCount} 个。`;
  }
  if (summary.enabledModeCount > 0) {
    return "扫描完成，但当前替身模式没有启用可扫描的群或私聊配置。";
  }
  return "当前没有已启用的替身模式。";
}

function TaskRow({
  serverId,
  botAppId,
  task,
  selected,
  disabled,
  onToggle,
  onRetry,
  onReview,
}: {
  serverId: string;
  botAppId: string | null;
  task: LarkSubstituteTask;
  selected: boolean;
  disabled: boolean;
  onToggle: (taskId: string) => void;
  onRetry: (taskId: string) => void;
  onReview: (
    taskId: string,
    decision: "save" | "send" | "discard",
    body: string,
  ) => Promise<unknown>;
}) {
  const toggle = useCallback(() => onToggle(task.id), [onToggle, task.id]);
  const retry = useCallback(() => onRetry(task.id), [onRetry, task.id]);
  const review = useCallback(
    (decision: "save" | "send" | "discard", body: string) => onReview(task.id, decision, body),
    [onReview, task.id],
  );
  const chat = task.chatName ? `${task.chatName}（${task.chatId}）` : task.chatId;
  const sender = task.senderName
    ? `${task.senderName}${task.senderOpenId ? `（${task.senderOpenId}）` : ""}`
    : (task.senderOpenId ?? "未知发送人");
  return (
    <View style={styles.taskRow}>
      <LarkTaskSelection
        selected={selected}
        disabled={disabled}
        onPress={toggle}
        label={`选择任务 ${task.modeName}`}
      />
      <View style={styles.taskContent}>
        <View style={styles.taskTitleRow}>
          <Text style={settingsStyles.rowTitle}>{task.modeName}</Text>
          <Text style={styles.statusBadge}>
            {task.status === "completed" && task.delivery ? "已发送" : statusLabel(task.status)}
          </Text>
          <Text style={styles.sourceBadge}>{sourceLabel(task.source)}</Text>
        </View>
        <Text style={settingsStyles.rowHint}>
          {chat} · {sender}
        </Text>
        <LarkTaskMessageContent content={task.content} rawMessage={task.rawMessage} />
        <LarkTaskIdentityDetails
          key={`${task.id}:${task.identityDelivery?.requestId ?? ""}`}
          serverId={serverId}
          kind="substitute"
          taskId={task.id}
          identity={task.identity}
          delivery={task.identityDelivery}
        />
        <Text style={styles.metaText}>
          创建：{formatDate(task.createdAt)}
          {task.scheduledAt ? ` · 计划执行：${formatDate(task.scheduledAt)}` : ""}
          {task.agentId ? ` · Agent：${task.agentId}` : ""}
        </Text>
        <LarkTaskWorkspaceAction key={task.agentId} serverId={serverId} agentId={task.agentId} />
        <TokenStatisticsAction serverId={serverId} taskId={task.id} taskType="personal-agent" />
        {task.status === "skipped" && task.error ? (
          <Text style={settingsStyles.rowError}>跳过原因：{task.error}</Text>
        ) : null}
        {task.status !== "skipped" && task.error ? (
          <View style={styles.failureDetails}>
            <Text style={styles.failureStage}>
              失败阶段：{larkSubstituteFailureStageLabel(task.failureStage, task.error)}
            </Text>
            <Text style={settingsStyles.rowError}>错误详情：{task.error}</Text>
            <Text style={styles.failureAdvice}>
              处理建议：{larkSubstituteFailureAdvice(task.failureStage, task.error)}
            </Text>
            {botAppId && isLarkUserOAuthRequiredError(task.error) ? (
              <View style={styles.authorizationAction}>
                <Text style={styles.authorizationLabel}>权限链接：</Text>
                <LarkUserOAuthErrorAction
                  serverId={serverId}
                  appId={botAppId}
                  errorMessage={task.error}
                />
              </View>
            ) : null}
          </View>
        ) : null}
        <LarkTaskReplyControls task={task} disabled={disabled} act={review} />
        {task.status === "failed" && !task.delivery && !task.identityDelivery ? (
          <View style={styles.rowActions}>
            <Button size="sm" variant="outline" disabled={disabled} onPress={retry}>
              重试任务
            </Button>
          </View>
        ) : null}
      </View>
    </View>
  );
}

function ScanCancelButton({
  scanning,
  progress,
  cancel,
}: {
  scanning: boolean;
  progress: LarkSubstituteScanJob | null;
  cancel: () => void;
}) {
  if (!scanning || progress?.status !== "running") return null;
  return (
    <Button size="sm" variant="outline" onPress={cancel}>
      取消扫描
    </Button>
  );
}

function ScanProgress({ progress }: { progress: LarkSubstituteScanJob | null }) {
  if (progress?.status !== "running") return null;
  return (
    <Text style={settingsStyles.rowHint}>
      {progress.stage === "directory" ? "正在读取会话" : "正在扫描消息"}
      {progress.pages ? ` · ${progress.pages} 页` : ""}
      {progress.total > 0 ? ` · ${progress.processed}/${progress.total}` : ""}
      {` · 已用 ${Math.floor(progress.elapsedMs / 1000)} 秒`}
    </Text>
  );
}

function usesPersonalRead(mode: LarkSubstituteMode) {
  return mode.readIdentity?.type === "user";
}

function personalReadAccountId(mode: LarkSubstituteMode) {
  return mode.readIdentity?.type === "user" ? mode.readIdentity.accountId : null;
}

function TaskListMessages({
  actionError,
  scanError,
  error,
  scanMessage,
}: {
  actionError: string | null;
  scanError: Error | null;
  error: Error | null;
  scanMessage: string | null;
}) {
  const message = actionError ?? scanError?.message ?? error?.message;
  return (
    <>
      {message ? <Text style={settingsStyles.rowError}>{message}</Text> : null}
      {scanMessage ? <Text style={styles.scanMessage}>{scanMessage}</Text> : null}
    </>
  );
}

export function LarkSubstituteTaskListPage({
  serverId,
  mode,
  bots = [],
}: {
  serverId: string;
  mode: LarkSubstituteMode;
  bots?: readonly LarkChannelBotStatus[];
}) {
  const tasks = useLarkSubstituteTasks(serverId, mode.id, true, usesPersonalRead(mode));
  const botAppIds = useMemo(() => new Map(bots.map((bot) => [bot.id, bot.appId])), [bots]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [actionError, setActionError] = useState<string | null>(null);
  const [scanMessage, setScanMessage] = useState<string | null>(null);
  const [scanRange, setScanRange] = useState(() => getLarkSubstituteManualScanRangeDefaults(mode));
  const [groupChatIds, setGroupChatIds] = useState("");
  const [privateChatIds, setPrivateChatIds] = useState("");
  const readAccountId = personalReadAccountId(mode);
  const selectedTasks = useMemo(
    () => tasks.tasks.filter((task) => selectedIds.has(task.id)),
    [selectedIds, tasks.tasks],
  );
  const pendingIds = useMemo(
    () => selectedTasks.filter((task) => task.status === "pending").map((task) => task.id),
    [selectedTasks],
  );
  const failedIds = useMemo(
    () =>
      selectedTasks
        .filter((task) => task.status === "failed" && !task.delivery && !task.identityDelivery)
        .map((task) => task.id),
    [selectedTasks],
  );
  const pausedIds = useMemo(
    () => selectedTasks.filter((task) => task.status === "paused").map((task) => task.id),
    [selectedTasks],
  );
  const resumeUnsupported = useMemo(
    () => !tasks.supportsUnifiedTasks || pausedIds.length === 0,
    [tasks.supportsUnifiedTasks, pausedIds.length],
  );
  const isBusy = tasks.isMutating || tasks.isScanning;
  const allSelected = tasks.tasks.length > 0 && selectedTasks.length === tasks.tasks.length;
  useEffect(() => {
    const availableIds = new Set(tasks.tasks.map((task) => task.id));
    setSelectedIds((current) => {
      const retained = new Set([...current].filter((taskId) => availableIds.has(taskId)));
      return retained.size === current.size ? current : retained;
    });
  }, [tasks.tasks]);
  useEffect(() => {
    setScanRange(getLarkSubstituteManualScanRangeDefaults(mode));
  }, [mode]);
  useEffect(() => {
    setGroupChatIds("");
    setPrivateChatIds("");
  }, [mode.id, readAccountId, serverId]);
  const handleToggle = useCallback((taskId: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
  }, []);
  const handleToggleAll = useCallback(() => {
    setSelectedIds((current) =>
      current.size === tasks.tasks.length ? new Set() : new Set(tasks.tasks.map((task) => task.id)),
    );
  }, [tasks.tasks]);
  const handleScanLookbackChange = useCallback((lookbackMinutes: string) => {
    setScanRange((current) => ({ ...current, lookbackMinutes }));
  }, []);
  const handleScanExcludeRecentChange = useCallback((excludeRecentMinutes: string) => {
    setScanRange((current) => ({ ...current, excludeRecentMinutes }));
  }, []);
  const handlePause = useCallback(() => {
    if (pendingIds.length === 0) return;
    setActionError(null);
    void tasks
      .pauseTasks(pendingIds)
      .then(() => setSelectedIds(new Set()))
      .catch((error) => setActionError(error instanceof Error ? error.message : String(error)));
  }, [pendingIds, tasks]);
  const handleRetry = useCallback(
    (taskIds: string[]) => {
      if (taskIds.length === 0) return;
      setActionError(null);
      void tasks
        .retryTasks(taskIds)
        .then(() => setSelectedIds(new Set()))
        .catch((error) => setActionError(error instanceof Error ? error.message : String(error)));
    },
    [tasks],
  );
  const handleRetrySelected = useCallback(() => {
    handleRetry(failedIds);
  }, [failedIds, handleRetry]);
  const handleResumeSelected = useCallback(() => handleRetry(pausedIds), [pausedIds, handleRetry]);
  const handleRetryOne = useCallback(
    (taskId: string) => {
      handleRetry([taskId]);
    },
    [handleRetry],
  );
  const handleScanNow = useCallback(() => {
    setActionError(null);
    setScanMessage(null);
    const parsed = parseLarkSubstituteManualScanRange(scanRange, { groupChatIds, privateChatIds });
    if (!parsed.ok) {
      setActionError(parsed.error);
      return;
    }
    void tasks
      .scanNow(parsed.value)
      .then((summary) => {
        setScanMessage(scanResultMessage(summary));
        return undefined;
      })
      .catch((error) => setActionError(error instanceof Error ? error.message : String(error)));
  }, [scanRange, groupChatIds, privateChatIds, tasks]);
  const handleDelete = useCallback(async () => {
    if (selectedTasks.length === 0) return;
    const confirmed = await confirmDialog({
      title: `删除 ${selectedTasks.length} 个替身任务？`,
      message: "删除后无法恢复；正在等待执行的任务也会被取消。",
      confirmLabel: "删除",
      cancelLabel: "取消",
      destructive: true,
    });
    if (!confirmed) return;
    setActionError(null);
    try {
      await tasks.deleteTasks(selectedTasks.map((task) => task.id));
      setSelectedIds(new Set());
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  }, [selectedTasks, tasks]);

  return (
    <View>
      <View style={styles.scanPanel}>
        <Text style={settingsStyles.rowTitle}>本次手动扫描</Text>
        {usesPersonalRead(mode) ? (
          <View style={styles.scanTargets}>
            <View style={styles.scanControls}>
              <View style={styles.scanTargetField}>
                <Field label="指定群聊会话 ID">
                  <FormTextInput
                    value={groupChatIds}
                    onChangeText={setGroupChatIds}
                    placeholder="多个会话 ID 用逗号分隔"
                    editable={!tasks.isScanning && tasks.supportsScanTargets}
                    testID="lark-substitute-scan-group-ids"
                  />
                </Field>
              </View>
              <View style={styles.scanTargetField}>
                <Field label="指定私聊会话 ID">
                  <FormTextInput
                    value={privateChatIds}
                    onChangeText={setPrivateChatIds}
                    placeholder="填写私聊会话 ID，非用户 ID"
                    editable={!tasks.isScanning && tasks.supportsScanTargets}
                    testID="lark-substitute-scan-private-ids"
                  />
                </Field>
              </View>
            </View>
            <Text style={settingsStyles.rowHint}>
              {tasks.supportsScanTargets
                ? "留空扫描所有符合当前配置的会话；填写后仅扫描指定会话，仍应用已启用来源和回答规则。最多 100 个，支持逗号、空格或换行分隔。"
                : "更新主机后可指定群聊/私聊扫描。"}
            </Text>
          </View>
        ) : null}
        <View style={styles.scanControls}>
          <View style={styles.scanField}>
            <Field label="扫描范围（分钟）">
              <FormTextInput
                value={scanRange.lookbackMinutes}
                onChangeText={handleScanLookbackChange}
                keyboardType="number-pad"
                placeholder="120"
                testID="lark-substitute-scan-lookback"
                editable={!tasks.isScanning}
              />
            </Field>
          </View>
          <View style={styles.scanField}>
            <Field label="排除最近（分钟）">
              <FormTextInput
                value={scanRange.excludeRecentMinutes}
                onChangeText={handleScanExcludeRecentChange}
                keyboardType="number-pad"
                placeholder="1"
                testID="lark-substitute-scan-exclude-recent"
                editable={!tasks.isScanning}
              />
            </Field>
          </View>
          <Button
            size="sm"
            variant="outline"
            loading={tasks.isScanning}
            disabled={isBusy}
            onPress={handleScanNow}
          >
            立刻执行一次扫描
          </Button>
          <ScanCancelButton
            scanning={tasks.isScanning}
            progress={tasks.scanProgress}
            cancel={tasks.cancelScan}
          />
        </View>
        <ScanProgress progress={tasks.scanProgress} />
        <Text style={settingsStyles.rowHint}>
          仅影响本次扫描，同时应用于当前已启用的群聊和私聊扫描，不会修改定时扫描配置。
        </Text>
      </View>
      <View style={styles.toolbar}>
        <View style={styles.selectAll}>
          <LarkTaskSelection
            selected={allSelected}
            disabled={isBusy || tasks.tasks.length === 0}
            onPress={handleToggleAll}
            label="选择全部替身任务"
          />
          <Text style={settingsStyles.rowHint}>
            {selectedIds.size > 0 ? `已选择 ${selectedIds.size} 项` : `共 ${tasks.tasks.length} 项`}
          </Text>
        </View>
        <View style={styles.actions}>
          <Button
            size="sm"
            variant="outline"
            disabled={failedIds.length === 0 || isBusy}
            onPress={handleRetrySelected}
          >
            重试任务
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={pendingIds.length === 0 || isBusy}
            onPress={handlePause}
          >
            暂停任务
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={resumeUnsupported || isBusy}
            onPress={handleResumeSelected}
          >
            恢复任务
          </Button>
          <Button
            size="sm"
            variant="destructive"
            disabled={selectedIds.size === 0 || isBusy}
            onPress={handleDelete}
          >
            删除任务
          </Button>
        </View>
      </View>
      <TaskListMessages
        actionError={actionError}
        scanError={tasks.scanError}
        error={tasks.error}
        scanMessage={scanMessage}
      />
      <View style={settingsStyles.card}>
        {tasks.tasks.length > 0 ? (
          tasks.tasks.map((task) => (
            <TaskRow
              key={task.id}
              serverId={serverId}
              botAppId={botAppIds.get(task.botId) ?? null}
              task={task}
              selected={selectedIds.has(task.id)}
              disabled={isBusy}
              onToggle={handleToggle}
              onRetry={handleRetryOne}
              onReview={tasks.reviewTask}
            />
          ))
        ) : (
          <View style={settingsStyles.row}>
            <Text style={settingsStyles.rowHint}>
              {tasks.isLoading
                ? `正在加载“${mode.name}”的替身任务…`
                : `“${mode.name}”暂无任务。监听或扫描到命中该替身回答规则的消息后，会在这里创建任务。`}
            </Text>
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  scanTargets: { gap: theme.spacing[2] },
  scanTargetField: { flexBasis: 240, flexGrow: 1, minWidth: 180 },
  scanPanel: {
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.md,
    gap: theme.spacing[3],
    marginBottom: theme.spacing[3],
    padding: theme.spacing[4],
  },
  scanControls: {
    alignItems: "flex-end",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[3],
  },
  scanField: {
    flexBasis: 180,
    flexGrow: 1,
    maxWidth: 260,
    minWidth: 160,
  },
  toolbar: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[3],
    justifyContent: "space-between",
    marginBottom: theme.spacing[3],
  },
  selectAll: {
    alignItems: "center",
    flexDirection: "row",
    gap: theme.spacing[2],
  },
  actions: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  taskRow: {
    alignItems: "flex-start",
    borderBottomColor: theme.colors.border,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: theme.spacing[3],
    padding: theme.spacing[4],
  },
  taskContent: {
    flex: 1,
    gap: theme.spacing[1],
    minWidth: 0,
  },
  taskTitleRow: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  statusBadge: {
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.sm,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
  },
  sourceBadge: {
    color: theme.colors.primary,
    fontSize: theme.fontSize.sm,
  },
  metaText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  failureDetails: {
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.md,
    gap: theme.spacing[1],
    marginTop: theme.spacing[1],
    padding: theme.spacing[3],
  },
  failureStage: {
    color: theme.colors.statusDanger,
    fontSize: theme.fontSize.sm,
    fontWeight: "600",
  },
  failureAdvice: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 20,
  },
  authorizationAction: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[1],
  },
  authorizationLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  rowActions: {
    alignItems: "flex-start",
    marginTop: theme.spacing[2],
  },
  scanMessage: {
    color: theme.colors.statusSuccess,
    fontSize: theme.fontSize.sm,
    marginBottom: theme.spacing[3],
  },
}));
