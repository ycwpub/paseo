import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import type {
  ProcessConfig,
  ProcessManagementAction,
  ProcessManagementResult,
  ProcessSnapshot,
} from "@getpaseo/protocol/process-management";
import { Button } from "@/components/ui/button";
import { settingsStyles } from "@/styles/settings";
import { confirmDialog } from "@/utils/confirm-dialog";
import { formatSystemDateTime } from "@/utils/system-clock";
import { ProcessForm } from "./process-form";
import { ProcessLogs } from "./process-logs";
import { processStyles as styles } from "./styles";

const STATUS_LABELS: Record<string, string> = {
  stopped: "未启动",
  starting: "启动中",
  running: "运行中",
  stopping: "停止中",
  failed: "异常",
  error: "异常",
  unhealthy: "健康检查异常",
  restarting: "等待重启",
  backoff: "等待重启",
  paused: "重启已暂停",
  external: "外部运行",
  unknown: "状态未知",
};
const PORT_LABELS: Record<string, string> = {
  listening: "已监听",
  free: "未监听",
  closed: "未监听",
  occupied: "端口冲突",
  conflict: "端口冲突",
  unknown: "检查失败",
};
const HEALTH_LABELS: Record<string, string> = {
  healthy: "正常",
  unhealthy: "异常",
  unknown: "未知",
  disabled: "未配置",
  unchecked: "未检查",
  skipped: "未配置",
};

function processUptime(item: ProcessSnapshot): string {
  const elapsed = Date.parse(item.checkedAt) - Date.parse(item.startedAt ?? "");
  return Number.isFinite(elapsed) ? ` · 运行 ${Math.max(0, Math.floor(elapsed / 1000))} 秒` : "";
}

async function confirmProcessAction(type: string, external: boolean) {
  if (type === "remove")
    return confirmDialog({
      title: "删除进程配置",
      message: external
        ? "仅移除观察配置，不会停止外部服务。"
        : "将停止该服务并移除其管理配置和登录启动项。",
      confirmLabel: external ? "删除配置" : "停止并删除",
      cancelLabel: "取消",
      destructive: true,
    });
  if (type === "takeover")
    return confirmDialog({
      title: "接管外部服务",
      message: "接管后，Paseo 将可以停止和重启此服务。",
      confirmLabel: "接管管理",
      cancelLabel: "取消",
    });
  return true;
}

function ProcessRow({
  item,
  busy,
  edit,
  action,
}: {
  item: ProcessSnapshot;
  busy: boolean;
  edit: (item: ProcessSnapshot) => void;
  action: (type: "start" | "stop" | "restart" | "remove" | "takeover" | "logs", id: string) => void;
}) {
  const id = item.id;
  const takeover = useCallback(() => action("takeover", id), [action, id]);
  const start = useCallback(() => action("start", id), [action, id]);
  const stop = useCallback(() => action("stop", id), [action, id]);
  const restart = useCallback(() => action("restart", id), [action, id]);
  const logs = useCallback(() => action("logs", id), [action, id]);
  const remove = useCallback(() => action("remove", id), [action, id]);
  const editItem = useCallback(() => edit(item), [edit, item]);
  return (
    <View style={settingsStyles.card} testID={`process-row-${id}`}>
      <View style={styles.card}>
        <View style={styles.row}>
          <Text style={[styles.heading, styles.grow]}>{item.config.name}</Text>
          <Text style={styles.text}>{STATUS_LABELS[item.status] ?? item.status}</Text>
        </View>
        <Text style={styles.muted} selectable>
          {item.config.command}
        </Text>
        <Text style={styles.muted} selectable>{`目录：${item.config.cwd}`}</Text>
        <View style={styles.row}>
          <Text style={styles.text}>{item.pid === null ? "PID —" : `PID ${item.pid}`}</Text>
          <Text
            style={styles.text}
          >{`端口 ${item.config.port} · ${PORT_LABELS[item.portStatus] ?? item.portStatus}`}</Text>
          <Text
            style={styles.text}
          >{`健康：${HEALTH_LABELS[item.healthStatus] ?? item.healthStatus}`}</Text>
          <Text style={styles.text}>{`重启 ${item.restartCount} 次`}</Text>
        </View>
        <Text style={styles.muted}>{`最近检查：${formatSystemDateTime(item.checkedAt)}`}</Text>
        {item.startedAt && (
          <Text
            style={styles.muted}
          >{`启动于：${formatSystemDateTime(item.startedAt)}${processUptime(item)}`}</Text>
        )}
        <Text
          style={styles.muted}
        >{`登录自启：${item.config.autoStart ? "开启" : "关闭"} · 异常重启：${item.config.autoRestart ? "开启" : "关闭"}`}</Text>
        {item.error && (
          <Text accessibilityRole="alert" style={styles.error}>
            {item.error}
          </Text>
        )}
        <View style={styles.row}>
          {item.status === "external" && item.config.kind === "ferry" && (
            <Text style={styles.muted}>已有 Ferry 实例仅观察；使用独立端口创建受管实例。</Text>
          )}
          {item.status === "external" && item.config.kind !== "ferry" && (
            <Button testID={`process-takeover-${id}`} size="sm" disabled={busy} onPress={takeover}>
              接管管理
            </Button>
          )}
          {item.status !== "external" && (
            <>
              <Button
                testID={`process-start-${id}`}
                size="sm"
                disabled={busy || item.status === "running"}
                onPress={start}
              >
                启动
              </Button>
              <Button
                testID={`process-stop-${id}`}
                size="sm"
                variant="outline"
                disabled={busy || item.status === "stopped"}
                onPress={stop}
              >
                停止
              </Button>
              <Button
                testID={`process-restart-${id}`}
                size="sm"
                variant="outline"
                disabled={busy}
                onPress={restart}
              >
                重启
              </Button>
            </>
          )}
          <Button
            testID={`process-edit-${id}`}
            size="sm"
            variant="outline"
            disabled={busy}
            onPress={editItem}
          >
            编辑
          </Button>
          <Button
            testID={`process-logs-${id}`}
            size="sm"
            variant="outline"
            disabled={busy}
            onPress={logs}
          >
            日志与记录
          </Button>
          <Button
            testID={`process-remove-${id}`}
            size="sm"
            variant="ghost"
            disabled={busy}
            onPress={remove}
          >
            删除
          </Button>
        </View>
      </View>
    </View>
  );
}

export function ProcessManagementPanel({
  data,
  busy,
  error,
  onAction,
}: {
  data: ProcessManagementResult;
  busy: string | null;
  error: string | null;
  onAction: (action: ProcessManagementAction) => Promise<ProcessManagementResult>;
}) {
  const [form, setForm] = useState<{
    config?: ProcessConfig;
    preset: "command" | "ferry";
    key: string;
  } | null>(null);
  const [detail, setDetail] = useState<{ id: string; result: ProcessManagementResult } | null>(
    null,
  );
  const [localError, setLocalError] = useState<string | null>(null);
  const selection = useRef({ revision: 0, active: true });
  useEffect(() => {
    const current = selection.current;
    current.active = true;
    return () => {
      current.active = false;
      current.revision++;
    };
  }, []);
  const run = useCallback(
    async (type: "start" | "stop" | "restart" | "remove" | "takeover" | "logs", id: string) => {
      const revision = type === "logs" ? ++selection.current.revision : selection.current.revision;
      try {
        const external = data.processes.find((item) => item.id === id)?.status === "external";
        if (!(await confirmProcessAction(type, external))) return;
        setLocalError(null);
        if (type === "remove") selection.current.revision++;
        const result = await onAction({ type, id });
        if (!selection.current.active) return;
        if (type === "logs" && revision === selection.current.revision) setDetail({ id, result });
        if (type === "remove" && detail?.id === id) setDetail(null);
      } catch (e) {
        if (
          !selection.current.active ||
          (type === "logs" && revision !== selection.current.revision)
        )
          return;
        setLocalError(e instanceof Error ? e.message : String(e));
      }
    },
    [data.processes, detail?.id, onAction],
  );
  const action = useCallback(
    (type: Parameters<typeof run>[0], id: string) => {
      void run(type, id);
    },
    [run],
  );
  const save = useCallback(
    async (config: ProcessConfig) => {
      await onAction({ type: "save", config });
      setForm(null);
    },
    [onAction],
  );
  const refresh = useCallback(() => {
    void onAction({ type: "list" }).catch((e) =>
      setLocalError(e instanceof Error ? e.message : String(e)),
    );
  }, [onAction]);
  const add = useCallback(() => setForm({ preset: "command", key: "new" }), []);
  const addFerry = useCallback(() => setForm({ preset: "ferry", key: "ferry" }), []);
  const closeForm = useCallback(() => setForm(null), []);
  const closeDetail = useCallback(() => {
    selection.current.revision++;
    setDetail(null);
  }, []);
  const edit = useCallback((item: ProcessSnapshot) => {
    setForm({ config: item.config, preset: item.config.kind, key: item.id });
  }, []);
  return (
    <View style={styles.section} testID="process-management-panel">
      <View style={styles.row}>
        <Text style={[styles.heading, styles.grow]}>进程管理</Text>
        <Button
          testID="process-refresh"
          variant="outline"
          disabled={Boolean(busy)}
          onPress={refresh}
        >
          刷新
        </Button>
        <Button testID="process-add" disabled={Boolean(busy)} onPress={add}>
          新增进程
        </Button>
        <Button
          testID="process-add-ferry"
          variant="outline"
          disabled={Boolean(busy)}
          onPress={addFerry}
        >
          接入 Ferry
        </Button>
      </View>
      <Text style={styles.muted}>
        同时核对进程、端口和健康状态。服务在主机运行，关闭此窗口不代表停止服务。
      </Text>
      {(error || localError) && (
        <Text accessibilityRole="alert" style={styles.error}>
          {error || localError}
        </Text>
      )}
      {busy && <Text style={styles.muted}>正在执行操作…</Text>}
      {form && (
        <ProcessForm
          key={form.key}
          config={form.config}
          preset={form.preset}
          autoStartSupported={data.capabilities.autoStart}
          ferryCapabilities={data.capabilities.ferry}
          busy={Boolean(busy)}
          onSave={save}
          onCancel={closeForm}
        />
      )}
      {data.processes.length === 0 && (
        <Text style={styles.muted}>暂无进程配置。添加启动指令和端口，或使用 Ferry 预设。</Text>
      )}
      {data.processes.map((item) => (
        <ProcessRow key={item.id} item={item} busy={Boolean(busy)} edit={edit} action={action} />
      ))}
      {detail && (
        <ProcessLogs
          key={detail.id}
          id={detail.id}
          initial={detail.result}
          busy={Boolean(busy)}
          onAction={onAction}
          onClose={closeDetail}
        />
      )}
    </View>
  );
}
