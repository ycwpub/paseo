/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Task-row actions bind the selected persisted task id. */
import { formatSystemDateTime } from "@/utils/system-clock";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { Pause, Play, RefreshCw, RotateCcw, Trash2 } from "lucide-react-native";
import { StyleSheet } from "react-native-unistyles";
import type {
  AlertTroubleshooterTask,
  AlertTroubleshooterTaskStatus,
} from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { BackHeader } from "@/components/headers/back-header";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useHostFeature } from "@/runtime/host-features";
import { AlertTaskAuthCard } from "./alert-task-auth-card";
import {
  originalAuthorizationTarget,
  type AlertTaskInspectionClient,
} from "./alert-task-auth-card-model";
import {
  isLarkUserOAuthRequiredError,
  LarkUserOAuthErrorAction,
} from "@/screens/settings/channels/lark-user-oauth-error-action";
import {
  isLarkBotPermissionRequiredError,
  LarkBotPermissionErrorAction,
} from "@/screens/settings/channels/lark-bot-permission-error-action";
import { confirmDialog } from "@/utils/confirm-dialog";
import {
  deleteAllAlertTroubleshooterTasks,
  retryAlertTroubleshooterTask,
} from "./alert-troubleshooter-task-actions";
import {
  getAlertTroubleshooterManualScanRangeDefaults,
  parseAlertTroubleshooterManualScanRange,
} from "./alert-troubleshooter-manual-scan-range";

function triggerLabel(task: AlertTroubleshooterTask): string {
  if (task.recordId.startsWith("bamboo-directory:")) {
    return task.trigger === "table" ? "日报目录排查" : "群扫描闭环";
  }
  if (task.uniqueId.startsWith("table_poll:")) return "从日报表轮询认领";
  if (task.uniqueId.startsWith("scan:")) return "扫描飞书群消息";
  if (task.recordId.startsWith("local:") && task.uniqueId.startsWith("message_id:")) {
    return "将监听消息写入日报表";
  }
  if (task.trigger === "message") return "监听到 1 条消息并写入日报表";
  if (task.trigger === "schedule")
    return `扫描到 ${task.matchedCount} 条消息，当前消息已写入日报表`;
  if (task.trigger === "manual") {
    return task.resultId ? "按 result_id 手动调试" : "按 unique_id 手动创建";
  }
  return "从日报表轮询认领";
}

function statusLabel(status: AlertTroubleshooterTaskStatus, error: string | null): string {
  if (status === "queued") return "等待执行";
  if (status === "running") return "执行中";
  if (status === "paused") return "已暂停";
  if (status === "succeeded") return "已完成";
  if (status === "pending") {
    if (error?.startsWith("[authorization]")) return "等待授权";
    if (/existing_processing_records|base_status_processing_remaining/u.test(error ?? "")) {
      return "等待原排查任务完成";
    }
    if (error?.startsWith("[evidence_validation]")) return "等待补充证据";
    if (error?.startsWith("[record_contract]")) return "等待修复记录";
    if (error?.startsWith("[review_rework_exhausted]")) return "等待审核返工";
    return "排查受阻";
  }
  if (status === "not_support") return "暂不支持";
  return "执行失败";
}

const BAMBOO_MAX_AUTOMATIC_RETRIES = 3;

function TaskRunReport({ report }: { report: NonNullable<AlertTroubleshooterTask["report"]> }) {
  const details = [
    ["指标", report.metrics],
    ["产物一致性", report.artifactConsistency],
    ["清理计划（只读）", report.cleanupPlan],
    ["扫描群", report.scanGroups],
    ["日报 Base", report.dailyBases],
    ["业务关闭", report.businessClose],
    ["通知关闭", report.notificationClose],
    ["审计文件", report.auditFiles],
  ].filter((entry): entry is [string, unknown] => entry[1] !== undefined);
  return (
    <View style={styles.report}>
      <Text style={styles.reportTitle}>
        Runner 汇总：{report.readyToReportComplete ? "已清零" : "未清零"}
      </Text>
      <Text selectable style={styles.meta}>
        {report.reason}
      </Text>
      {details.map(([label, value]) => (
        <Text key={label} selectable style={styles.reportJson}>
          {label}：{JSON.stringify(value)}
        </Text>
      ))}
    </View>
  );
}

function TaskAuthorizationActions({
  task,
  serverId,
  onAuthorized,
}: {
  task: AlertTroubleshooterTask;
  serverId: string;
  onAuthorized: (task: AlertTroubleshooterTask) => Promise<void>;
}) {
  const authorization = originalAuthorizationTarget(task.originalAuth);
  const authorized = useCallback(() => onAuthorized(task), [onAuthorized, task]);
  const authorizeUser = useCallback(() => {
    void authorized().catch(() => {});
  }, [authorized]);
  if (!task.error || !authorization) return null;
  if (authorization.channel === "user" && isLarkUserOAuthRequiredError(task.error)) {
    return (
      <View style={styles.authorizationAction}>
        <Text style={styles.meta}>权限链接：</Text>
        <LarkUserOAuthErrorAction
          serverId={serverId}
          appId={authorization.appId}
          errorMessage={task.error}
          onAuthorized={authorizeUser}
        />
      </View>
    );
  }
  if (
    authorization.channel === "bot" &&
    authorization.botId &&
    isLarkBotPermissionRequiredError(task.error)
  ) {
    return (
      <View style={styles.authorizationAction}>
        <Text style={styles.meta}>权限链接：</Text>
        <LarkBotPermissionErrorAction
          serverId={serverId}
          appId={authorization.appId}
          botId={authorization.botId}
          errorMessage={task.error}
          onAuthorized={authorized}
        />
      </View>
    );
  }
  return null;
}

function TaskRow({
  task,
  busy,
  pluginId,
  serverId,
  inspectionSupported,
  onInspect,
  onPause,
  onDelete,
  onRetry,
  onAuthorized,
}: {
  task: AlertTroubleshooterTask;
  busy: boolean;
  pluginId: string;
  serverId: string;
  inspectionSupported: boolean;
  onInspect: (taskId: string) => void;
  onPause: (taskId: string) => void;
  onDelete: (taskId: string) => void;
  onRetry: (task: AlertTroubleshooterTask) => Promise<void>;
  onAuthorized: (task: AlertTroubleshooterTask) => Promise<void>;
}) {
  const canPause =
    task.status === "queued" || task.status === "running" || Boolean(task.nextRetryAt);
  const canRetry = ["failed", "paused", "pending"].includes(task.status);
  return (
    <View style={styles.taskCard}>
      <View style={styles.rowBetween}>
        <View style={styles.flex}>
          <Text style={styles.taskTitle}>{triggerLabel(task)}</Text>
          <Text selectable style={styles.meta}>
            unique_id：{task.uniqueId}
          </Text>
          {task.resultId ? (
            <Text selectable style={styles.meta}>
              result_id：{task.resultId}
            </Text>
          ) : null}
          <Text selectable style={styles.meta}>
            日报：{task.tableDate} · 状态：{statusLabel(task.status, task.error)} · 尝试：
            {task.attempts}
          </Text>
          {task.nextRetryAt ? (
            <Text selectable style={styles.meta}>
              下次自动重试：
              {formatSystemDateTime(task.nextRetryAt, {}, "zh-CN")}
            </Text>
          ) : null}
          {pluginId === "bamboo-reconciliation-troubleshooter" &&
          task.status === "failed" &&
          !task.nextRetryAt &&
          task.attempts > BAMBOO_MAX_AUTOMATIC_RETRIES ? (
            <Text selectable style={styles.meta}>
              已达到自动重试上限（{BAMBOO_MAX_AUTOMATIC_RETRIES} 次）
            </Text>
          ) : null}
          {task.agentId ? (
            <Text selectable style={styles.meta}>
              Agent：{task.agentId}
            </Text>
          ) : null}
          {task.error ? (
            <View style={styles.failure}>
              <Text selectable style={styles.error}>
                {task.error}
              </Text>
              <TaskAuthorizationActions
                task={task}
                serverId={serverId}
                onAuthorized={onAuthorized}
              />
            </View>
          ) : null}
          {task.report ? <TaskRunReport report={task.report} /> : null}
        </View>
        <View style={styles.actions}>
          {inspectionSupported ? (
            <Button size="sm" variant="outline" onPress={() => onInspect(task.id)}>
              查看任务接入
            </Button>
          ) : null}
          {canRetry ? (
            <Button
              size="sm"
              variant="outline"
              leftIcon={RotateCcw}
              disabled={busy}
              onPress={() => void onRetry(task)}
            >
              {task.status === "pending" ? "继续原任务" : "重新执行"}
            </Button>
          ) : null}
          {canPause ? (
            <Button
              size="sm"
              variant="outline"
              leftIcon={Pause}
              disabled={busy}
              onPress={() => onPause(task.id)}
            >
              暂停
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            leftIcon={Trash2}
            disabled={busy}
            onPress={() => onDelete(task.id)}
          >
            删除
          </Button>
        </View>
      </View>
      <Text style={styles.time}>更新时间：{formatSystemDateTime(task.updatedAt, {}, "zh-CN")}</Text>
    </View>
  );
}

function SelectedTaskAuthCard({
  active,
  supported,
  client,
  taskId,
  serverId,
  pluginId,
  appId,
  projectId,
  tasks,
}: {
  active: boolean;
  supported: boolean;
  client: AlertTaskInspectionClient | null;
  taskId: string | null;
  serverId: string;
  pluginId: string;
  appId: string;
  projectId: string;
  tasks: AlertTroubleshooterTask[];
}) {
  if (!active || !supported || !client || !taskId || !tasks.some((task) => task.id === taskId))
    return null;
  return (
    <AlertTaskAuthCard
      key={`${serverId}:${pluginId}:${appId}:${projectId}:${taskId}`}
      client={client}
      serverId={serverId}
      pluginId={pluginId}
      appId={appId}
      projectId={projectId}
      taskId={taskId}
    />
  );
}

export function AlertTroubleshooterTaskListPage({
  active,
  serverId,
  pluginId,
  appId,
  larkAppId,
  larkBotId,
  projectId,
  projectName,
  manualScanLookbackMinutes,
  manualScanExcludeRecentMinutes,
  manualScanSupported,
  onBack,
}: {
  active: boolean;
  serverId: string;
  pluginId: string;
  appId: string;
  larkAppId: string;
  larkBotId: string;
  projectId: string;
  projectName: string;
  manualScanLookbackMinutes: number;
  manualScanExcludeRecentMinutes: number;
  manualScanSupported: boolean;
  onBack: () => void;
}) {
  const client = useHostRuntimeClient(serverId);
  const inspectionSupported = useHostFeature(serverId, "alertTroubleshooterTaskInspection");
  const inspectionScope = JSON.stringify([serverId, pluginId, appId, projectId]);
  const [inspectionSelection, setInspectionSelection] = useState<{
    scope: string;
    taskId: string;
  } | null>(null);
  const inspectionTaskId =
    inspectionSelection?.scope === inspectionScope ? inspectionSelection.taskId : null;
  const [tasks, setTasks] = useState<AlertTroubleshooterTask[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [deletingAll, setDeletingAll] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanMessage, setScanMessage] = useState<string | null>(null);
  const [scanRange, setScanRange] = useState(() =>
    getAlertTroubleshooterManualScanRangeDefaults({
      lookbackMinutes: manualScanLookbackMinutes,
      excludeRecentMinutes: manualScanExcludeRecentMinutes,
    }),
  );
  const [error, setError] = useState<string | null>(null);
  const [showCurrentConfigAuthorization, setShowCurrentConfigAuthorization] = useState(false);
  const request = useMemo(() => ({ pluginId, appId, projectId }), [appId, pluginId, projectId]);
  useEffect(() => {
    setInspectionSelection(null);
  }, [serverId, pluginId, appId, projectId, active]);
  const inspectTask = useCallback(
    (taskId: string) => {
      setInspectionSelection((current) =>
        current?.scope === inspectionScope && current.taskId === taskId
          ? null
          : { scope: inspectionScope, taskId },
      );
    },
    [inspectionScope],
  );

  const refresh = useCallback(async () => {
    if (!client || !active) return;
    setLoading(true);
    setError(null);
    try {
      const response = await client.listAlertTroubleshooterTasks(request);
      if (response.error) throw new Error(response.error);
      setTasks(response.tasks);
    } catch (loadError) {
      setShowCurrentConfigAuthorization(true);
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    } finally {
      setLoading(false);
    }
  }, [active, client, request]);

  useEffect(() => {
    void refresh();
    if (!active) return;
    const timer = setInterval(() => void refresh(), 5_000);
    return () => clearInterval(timer);
  }, [active, refresh]);

  useEffect(() => {
    setScanRange(
      getAlertTroubleshooterManualScanRangeDefaults({
        lookbackMinutes: manualScanLookbackMinutes,
        excludeRecentMinutes: manualScanExcludeRecentMinutes,
      }),
    );
  }, [manualScanExcludeRecentMinutes, manualScanLookbackMinutes]);

  const changeScanLookback = useCallback((lookbackMinutes: string) => {
    setScanRange((current) => ({ ...current, lookbackMinutes }));
  }, []);

  const changeScanExcludeRecent = useCallback((excludeRecentMinutes: string) => {
    setScanRange((current) => ({ ...current, excludeRecentMinutes }));
  }, []);

  const scanNow = useCallback(async () => {
    if (!client) return;
    setError(null);
    setScanMessage(null);
    const parsed = parseAlertTroubleshooterManualScanRange(scanRange);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setScanning(true);
    try {
      const response = await client.scanAlertTroubleshooterNow({
        ...request,
        ...parsed.value,
      });
      if (response.error) throw new Error(response.error);
      setTasks(response.tasks);
      const audit = response.auditFile ? ` 审计文件：${response.auditFile}` : "";
      setScanMessage(
        `扫描完成：匹配 ${response.matchedCount} 条，失败 ${response.failureCount} 条。${audit}`,
      );
    } catch (scanError) {
      setShowCurrentConfigAuthorization(true);
      setError(scanError instanceof Error ? scanError.message : String(scanError));
    } finally {
      setScanning(false);
    }
  }, [client, request, scanRange]);

  const pauseTask = useCallback(
    async (taskId: string) => {
      if (!client) return;
      setBusyTaskId(taskId);
      setError(null);
      try {
        const response = await client.pauseAlertTroubleshooterTasks({
          ...request,
          taskIds: [taskId],
        });
        if (response.error) throw new Error(response.error);
        setTasks(response.tasks);
      } catch (pauseError) {
        setShowCurrentConfigAuthorization(false);
        setError(pauseError instanceof Error ? pauseError.message : String(pauseError));
      } finally {
        setBusyTaskId(null);
      }
    },
    [client, request],
  );

  const deleteTask = useCallback(
    async (taskId: string) => {
      if (!client) return;
      setBusyTaskId(taskId);
      setError(null);
      try {
        const response = await client.deleteAlertTroubleshooterTasks({
          ...request,
          taskIds: [taskId],
        });
        if (response.error) throw new Error(response.error);
        setTasks(response.tasks);
      } catch (deleteError) {
        setShowCurrentConfigAuthorization(false);
        setError(deleteError instanceof Error ? deleteError.message : String(deleteError));
      } finally {
        setBusyTaskId(null);
      }
    },
    [client, request],
  );

  const retryTask = useCallback(
    async (task: AlertTroubleshooterTask) => {
      if (!client) throw new Error("当前主机未连接，无法重新执行任务");
      setBusyTaskId(task.id);
      setError(null);
      try {
        setTasks(await retryAlertTroubleshooterTask(client, request, task));
      } catch (retryError) {
        setShowCurrentConfigAuthorization(false);
        const message = retryError instanceof Error ? retryError.message : String(retryError);
        setError(message);
        throw retryError;
      } finally {
        setBusyTaskId(null);
      }
    },
    [client, request],
  );

  const deleteAllTasks = useCallback(async () => {
    if (!client || tasks.length === 0) return;
    const confirmed = await confirmDialog({
      title: `删除全部 ${tasks.length} 条执行记录？`,
      message: "删除后无法恢复；正在执行或等待执行的任务也会停止。",
      confirmLabel: "删除全部",
      cancelLabel: "取消",
      destructive: true,
    });
    if (!confirmed) return;
    setDeletingAll(true);
    setError(null);
    try {
      setTasks(await deleteAllAlertTroubleshooterTasks(client, request, tasks));
    } catch (deleteError) {
      const message = deleteError instanceof Error ? deleteError.message : String(deleteError);
      await refresh();
      setShowCurrentConfigAuthorization(false);
      setError(message);
    } finally {
      setDeletingAll(false);
    }
  }, [client, refresh, request, tasks]);

  return (
    <View style={styles.root}>
      <BackHeader title={`${projectName} · 任务执行记录`} onBack={onBack} />
      {manualScanSupported ? (
        <View style={styles.scanPanel}>
          <Text style={styles.taskTitle}>本次手动扫描</Text>
          <View style={styles.scanControls}>
            <View style={styles.scanField}>
              <Field label="扫描范围（分钟）">
                <FormTextInput
                  value={scanRange.lookbackMinutes}
                  onChangeText={changeScanLookback}
                  keyboardType="number-pad"
                  placeholder="120"
                  testID="alert-troubleshooter-scan-lookback"
                />
              </Field>
            </View>
            <View style={styles.scanField}>
              <Field label="排除最近（分钟）">
                <FormTextInput
                  value={scanRange.excludeRecentMinutes}
                  onChangeText={changeScanExcludeRecent}
                  keyboardType="number-pad"
                  placeholder="1"
                  testID="alert-troubleshooter-scan-exclude-recent"
                />
              </Field>
            </View>
            <Button
              size="sm"
              variant="outline"
              leftIcon={Play}
              loading={scanning}
              disabled={scanning || deletingAll || busyTaskId !== null}
              onPress={scanNow}
            >
              立刻执行一次扫描
            </Button>
          </View>
          <Text style={styles.description}>仅影响本次扫描，不会修改定时扫描配置。</Text>
          {scanMessage ? (
            <Text selectable style={styles.scanMessage}>
              {scanMessage}
            </Text>
          ) : null}
        </View>
      ) : (
        <View style={styles.scanPanel}>
          <Text style={styles.description}>当前 Host 版本不支持手动扫描，请更新 Host。</Text>
        </View>
      )}
      <View style={styles.toolbar}>
        <Text style={styles.description}>
          查看监听、扫描、日报入表及 Agent 排查状态；失败原因会直接显示在对应任务中。
        </Text>
        <View style={styles.actions}>
          <Button
            size="sm"
            variant="outline"
            leftIcon={RefreshCw}
            loading={loading}
            disabled={deletingAll}
            onPress={refresh}
          >
            刷新
          </Button>
          <Button
            size="sm"
            variant="destructive"
            leftIcon={Trash2}
            loading={deletingAll}
            disabled={tasks.length === 0 || deletingAll || busyTaskId !== null}
            onPress={() => void deleteAllTasks()}
          >
            删除全部
          </Button>
        </View>
      </View>
      {error ? (
        <View style={styles.failure}>
          <Text style={styles.error}>{error}</Text>
          {showCurrentConfigAuthorization && larkAppId && isLarkUserOAuthRequiredError(error) ? (
            <View style={styles.authorizationAction}>
              <Text style={styles.meta}>权限链接：</Text>
              <LarkUserOAuthErrorAction
                serverId={serverId}
                appId={larkAppId}
                errorMessage={error}
                onAuthorized={refresh}
              />
            </View>
          ) : null}
          {showCurrentConfigAuthorization &&
          larkAppId &&
          larkBotId &&
          isLarkBotPermissionRequiredError(error) ? (
            <View style={styles.authorizationAction}>
              <Text style={styles.meta}>权限链接：</Text>
              <LarkBotPermissionErrorAction
                serverId={serverId}
                appId={larkAppId}
                botId={larkBotId}
                errorMessage={error}
                onAuthorized={refresh}
              />
            </View>
          ) : null}
        </View>
      ) : null}
      {tasks.length === 0 && !loading ? (
        <View style={styles.empty}>
          <Text style={styles.taskTitle}>暂无任务执行记录</Text>
          <Text style={styles.description}>监听或扫描到匹配消息后，任务会显示在这里。</Text>
        </View>
      ) : null}
      <SelectedTaskAuthCard
        active={active}
        supported={inspectionSupported}
        client={client}
        taskId={inspectionTaskId}
        serverId={serverId}
        {...request}
        tasks={tasks}
      />
      {tasks.map((task) => (
        <TaskRow
          key={task.id}
          task={task}
          busy={deletingAll || busyTaskId === task.id}
          pluginId={pluginId}
          serverId={serverId}
          inspectionSupported={inspectionSupported}
          onInspect={inspectTask}
          onPause={pauseTask}
          onDelete={deleteTask}
          onRetry={retryTask}
          onAuthorized={retryTask}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: {
    gap: theme.spacing[4],
  },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[3],
  },
  scanPanel: {
    gap: theme.spacing[3],
    padding: theme.spacing[4],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
  },
  scanControls: {
    flexDirection: "row",
    alignItems: "flex-end",
    flexWrap: "wrap",
    gap: theme.spacing[3],
  },
  scanField: {
    flexBasis: 180,
    flexGrow: 1,
    minWidth: 160,
    maxWidth: 260,
  },
  scanMessage: {
    color: theme.colors.success,
    fontSize: theme.fontSize.sm,
  },
  taskCard: {
    gap: theme.spacing[2],
    padding: theme.spacing[4],
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface1,
  },
  rowBetween: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: theme.spacing[3],
  },
  flex: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  taskTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
  },
  description: {
    flex: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  meta: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  time: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  error: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
  },
  failure: {
    gap: theme.spacing[1],
  },
  report: {
    gap: theme.spacing[1],
    padding: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
  },
  reportTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  reportJson: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  authorizationAction: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.spacing[1],
  },
  empty: {
    gap: theme.spacing[2],
    padding: theme.spacing[6],
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface1,
  },
}));
