import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import type { SystemInspection, SystemProcess } from "@getpaseo/protocol/system-processes";
import type { ProcessManagementAction } from "@getpaseo/protocol/process-management";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { settingsStyles } from "@/styles/settings";
import { confirmDialog } from "@/utils/confirm-dialog";
import { formatSystemDateTime } from "@/utils/system-clock";
import { processStyles as styles } from "./styles";

type Action = (action: ProcessManagementAction) => Promise<unknown>;
export type SystemProcessView = "processes" | "ports";
type ProcessClassFilter = "all" | "system" | "user";
const classFilterOptions = [
  { value: "all", label: "全部", testID: "system-class-all" },
  { value: "system", label: "系统自带", testID: "system-class-system" },
  { value: "user", label: "非系统自带", testID: "system-class-user" },
] satisfies { value: ProcessClassFilter; label: string; testID: string }[];
function classFilterSuffix(filter: ProcessClassFilter): string {
  if (filter === "system") return "（系统自带）";
  if (filter === "user") return "（非系统自带）";
  return "";
}
function SystemRow({
  item,
  label,
  index,
  busy,
  kill,
}: {
  item: SystemProcess;
  label?: string;
  index: number;
  busy: boolean;
  kill: (item: SystemProcess, signal: "SIGTERM" | "SIGKILL") => void;
}) {
  const stop = useCallback(() => kill(item, "SIGTERM"), [item, kill]);
  const force = useCallback(() => kill(item, "SIGKILL"), [item, kill]);
  return (
    <View style={settingsStyles.card} testID={`system-row-${item.pid}`}>
      <View style={styles.card}>
        <Text style={styles.heading}>
          {item.application} · PID {item.pid}
        </Text>
        {label && <Text style={styles.text}>{label}</Text>}
        <Text style={styles.muted}>
          {item.system === true ? "系统自带" : "非系统自带"} · 用户 {item.user} · 父进程{" "}
          {item.parentPid} · 状态 {item.state}
        </Text>
        <Text style={styles.text}>
          CPU {item.cpuPercent.toFixed(1)}% · 内存 {(item.memoryBytes / 1048576).toFixed(1)} MiB
        </Text>
        <Text style={styles.muted}>启动于 {formatSystemDateTime(item.startedAt)}</Text>
        <Text selectable style={styles.text}>
          {item.command}
        </Text>
        {item.protectedReason && <Text style={styles.muted}>{item.protectedReason}</Text>}
        <View style={styles.row}>
          <Button
            testID={`system-stop-${item.pid}-${index}`}
            variant="outline"
            disabled={busy || !item.canKill}
            onPress={stop}
          >
            停止
          </Button>
          <Button
            testID={`system-kill-${item.pid}-${index}`}
            variant="outline"
            disabled={busy || !item.canKill}
            onPress={force}
          >
            强制 Kill
          </Button>
        </View>
      </View>
    </View>
  );
}

export function SystemProcessPanel({
  data,
  busy,
  error,
  onAction,
  view: controlledView,
}: {
  data: SystemInspection;
  busy: boolean;
  error: string | null;
  onAction: Action;
  view?: SystemProcessView;
}) {
  const [localView, setView] = useState<SystemProcessView>("processes");
  const view = controlledView ?? localView;
  const [search, setSearch] = useState("");
  const [classFilter, setClassFilter] = useState<ProcessClassFilter>("all");
  const [pagination, setPagination] = useState({ view, page: 0 });
  const page = pagination.view === view ? pagination.page : 0;
  const [confirming, setConfirming] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const matched = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const processByPid = new Map(data.processes.map((item) => [item.pid, item]));
    const portsByPid = new Map<number, number[]>();
    for (const port of data.ports) {
      const ports = portsByPid.get(port.pid) ?? [];
      ports.push(port.port);
      portsByPid.set(port.pid, ports);
    }
    const candidates =
      view === "processes"
        ? data.processes.map((item) => ({
            pid: item.pid,
            item,
            application: item.application,
            label: undefined as string | undefined,
            system: item.system === true,
          }))
        : data.ports.map((port) => {
            const item = processByPid.get(port.pid);
            return {
              pid: port.pid,
              item,
              application: port.application,
              label: `${port.protocol} · ${port.address}:${port.port}`,
              system: item ? item.system === true : port.system === true,
            };
          });
    return candidates.filter(({ pid, item, label, application }) =>
      [pid, application, item?.user, item?.command, label, ...(portsByPid.get(pid) ?? [])]
        .join(" ")
        .toLowerCase()
        .includes(needle),
    );
  }, [data, search, view]);
  const systemCount = matched.filter((entry) => entry.system).length;
  const userCount = matched.length - systemCount;
  const items = useMemo(
    () =>
      matched.filter(
        (entry) => classFilter === "all" || (classFilter === "system") === entry.system,
      ),
    [matched, classFilter],
  );
  const currentPage = Math.min(page, Math.max(0, Math.ceil(items.length / 50) - 1));
  const changeSearch = useCallback(
    (value: string) => {
      setSearch(value);
      setPagination({ view, page: 0 });
    },
    [view],
  );
  const changeClassFilter = useCallback(
    (value: ProcessClassFilter) => {
      setClassFilter(value);
      setPagination({ view, page: 0 });
    },
    [view],
  );
  const showProcesses = useCallback(() => {
    setView("processes");
    setPagination({ view: "processes", page: 0 });
  }, []);
  const showPorts = useCallback(() => {
    setView("ports");
    setPagination({ view: "ports", page: 0 });
  }, []);
  const previous = useCallback(
    () => setPagination({ view, page: Math.max(0, currentPage - 1) }),
    [currentPage, view],
  );
  const next = useCallback(
    () => setPagination({ view, page: currentPage + 1 }),
    [currentPage, view],
  );
  const refresh = useCallback(() => {
    setLocalError(null);
    void onAction({ type: "system-list" }).catch((failure) =>
      setLocalError(failure instanceof Error ? failure.message : String(failure)),
    );
  }, [onAction]);
  const kill = useCallback(
    (item: SystemProcess, signal: "SIGTERM" | "SIGKILL") => {
      if (busy || confirming || !item.canKill) return;
      setConfirming(true);
      void (async () => {
        try {
          const accepted = await confirmDialog({
            title: signal === "SIGKILL" ? "强制终止进程" : "停止进程",
            message: `${item.application} · PID ${item.pid}\n${item.command}\n${signal === "SIGKILL" ? "强制终止可能丢失尚未保存的数据。" : "将发送正常停止信号。"} 有自动重启配置的应用可能再次启动。`,
            confirmLabel: signal === "SIGKILL" ? "强制 Kill" : "停止",
            cancelLabel: "取消",
            destructive: true,
          });
          if (accepted) {
            setLocalError(null);
            await onAction({
              type: "system-kill",
              pid: item.pid,
              identityToken: item.identityToken,
              signal,
            });
          }
        } catch (failure) {
          setLocalError(failure instanceof Error ? failure.message : String(failure));
        } finally {
          setConfirming(false);
        }
      })();
    },
    [busy, confirming, onAction],
  );
  return (
    <View style={styles.section}>
      <View style={styles.row}>
        <Text style={[styles.heading, styles.grow]}>系统进程与端口</Text>
        <Button
          testID="system-refresh"
          variant="outline"
          disabled={busy || confirming}
          onPress={refresh}
        >
          刷新
        </Button>
      </View>
      <Text style={styles.muted}>
        主机上的运行进程、TCP 监听端口与 UDP 绑定。每 5 秒刷新；只终止所选 PID。
      </Text>
      {controlledView === undefined && (
        <View style={styles.row}>
          <Button
            testID="system-view-processes"
            variant={view === "processes" ? "default" : "outline"}
            onPress={showProcesses}
          >
            运行进程 ({data.processes.length})
          </Button>
          <Button
            testID="system-view-ports"
            variant={view === "ports" ? "default" : "outline"}
            onPress={showPorts}
          >
            监听端口 ({data.ports.length})
          </Button>
        </View>
      )}
      <SegmentedControl
        options={classFilterOptions}
        value={classFilter}
        onValueChange={changeClassFilter}
        size="sm"
      />
      <FormTextInput
        testID="system-search"
        accessibilityLabel="搜索进程和端口"
        value={search}
        onChangeText={changeSearch}
        placeholder="搜索应用、命令、用户、PID 或端口"
        autoCapitalize="none"
        autoCorrect={false}
      />
      <Text style={styles.muted}>
        检查时间 {formatSystemDateTime(data.checkedAt)} · 匹配 {items.length} 项（系统自带{" "}
        {systemCount} · 非系统自带 {userCount}） · 第 {currentPage + 1} 页
      </Text>
      {(error || localError) && (
        <Text accessibilityRole="alert" style={styles.error}>
          {error || localError}
        </Text>
      )}
      {data.portError && (
        <Text accessibilityRole="alert" style={styles.error}>
          {data.portError}
        </Text>
      )}
      {data.processError && (
        <Text accessibilityRole="alert" style={styles.error}>
          {data.processError}
        </Text>
      )}
      {data.killResult && (
        <Text style={styles.muted}>
          已向 PID {data.killResult.pid} 发送 {data.killResult.signal}，以刷新后的进程状态为准。
        </Text>
      )}
      {items.length === 0 && !data.processError && (
        <Text style={styles.muted}>
          没有匹配的{view === "ports" ? "端口" : "进程"}
          {classFilterSuffix(classFilter)}。
        </Text>
      )}
      {items
        .slice(currentPage * 50, (currentPage + 1) * 50)
        .map(({ pid, item, label, application, system }, index) =>
          item ? (
            <SystemRow
              key={`${pid}-${label ?? "process"}`}
              item={item}
              label={label}
              index={index}
              busy={busy || confirming}
              kill={kill}
            />
          ) : (
            <View key={`${pid}-${label}`} style={settingsStyles.card}>
              <View style={styles.card}>
                <Text style={styles.heading}>
                  {application} · PID {pid}
                </Text>
                <Text style={styles.text}>{label}</Text>
                <Text style={styles.muted}>
                  {system ? "系统自带" : "非系统自带"} · 进程详情不可用，请刷新。
                </Text>
              </View>
            </View>
          ),
        )}
      <View style={styles.row}>
        <Button variant="outline" disabled={currentPage === 0} onPress={previous}>
          上一页
        </Button>
        <Button variant="outline" disabled={(currentPage + 1) * 50 >= items.length} onPress={next}>
          下一页
        </Button>
      </View>
    </View>
  );
}
