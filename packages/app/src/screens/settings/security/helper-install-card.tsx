import React, { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import TerminalEmulator from "./helper-authorization-emulator";
import { LINUX_HELPER_INSTALL_PATH } from "@getpaseo/protocol/security/helper-install-rpc-schemas";
import type { TerminalEmulatorHandle } from "@/components/terminal-emulator-contract";
import { Button } from "@/components/ui/button";
import { useHosts } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { settingsStyles } from "@/styles/settings";
import type { TerminalRendererReadyChange } from "@/utils/terminal-renderer-readiness";
import type { useHelperInstall } from "./use-helper-install";

const phases = {
  preparing: "正在准备 helper…",
  awaiting_authorization: "等待管理员授权",
  installing: "正在授权并安装 helper…",
  succeeded: "安装成功",
  failed: "安装失败",
  cancelled: "安装已取消",
};

function HelperAuthorizationTerminal({
  helper,
  taskId,
  serverId,
}: {
  helper: DaemonClient["helperInstall"];
  taskId: string;
  serverId: string;
}) {
  const characterWidths = useSessionStore((state) =>
    state.sessions[serverId]?.serverInfo?.features?.["terminal-grapheme-widths"] === true
      ? "graphemes"
      : "legacy",
  );
  const terminal = useRef<TerminalEmulatorHandle>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const streamKey = `helper-authorization:${taskId}`;
  const onReady = useCallback(
    (change: TerminalRendererReadyChange) => {
      if (change.streamKey === streamKey) setReady(change.isReady);
    },
    [streamKey],
  );
  useEffect(() => {
    if (!ready) return;
    const renderer = terminal.current;
    const remove = helper.onOutput(taskId, (data) => terminal.current?.writeOutput(data));
    void helper
      .subscribe(taskId)
      .then((response) => {
        if (response.error) setError(response.error);
        return undefined;
      })
      .catch(() => setError("授权连接已断开，请重试"));
    return () => {
      remove();
      renderer?.clear();
    };
  }, [helper, ready, taskId]);
  const onInput = useCallback((data: string) => helper.input(taskId, data), [helper, taskId]);
  const onResize = useCallback(
    ({ cols, rows }: { cols: number; rows: number }) => {
      helper.resize(taskId, cols, rows);
    },
    [helper, taskId],
  );
  return (
    <View>
      <View style={styles.terminal}>
        <TerminalEmulator
          ref={terminal}
          streamKey={streamKey}
          supportsTerminalInputModeReplay={false}
          characterWidths={characterWidths}
          scrollbackLines={0}
          onInput={onInput}
          onResize={onResize}
          onRendererReadyChange={onReady}
          testId="helper-authorization-terminal"
        />
      </View>
      {error ? <Text style={settingsStyles.rowError}>{error}</Text> : null}
    </View>
  );
}

type InstallController = ReturnType<typeof useHelperInstall>;

function statusHint({ connected, advertised, state }: InstallController): string {
  if (!connected) return "Host 已断开，授权任务已取消";
  if (!advertised) return "请升级目标 Host 的 Paseo CLI，升级后可在这里安装 helper。";
  if (state?.ready) return "helper 已就绪。开启代理后，新启动的任务生效。";
  return state?.reason || "正在检查目标 Host 的 helper…";
}

function HelperInstallDetails({ controller }: { controller: InstallController }) {
  const { state, error } = controller;
  const task = state?.task;
  const message = error || task?.error;
  return (
    <View>
      {state?.supported ? (
        <Text style={settingsStyles.rowHint}>
          仅点击安装时申请目标 Host 的管理员权限。sudo 如需密码，请在下方授权终端输入；密码不回显。
          安装成功后可手动开启代理，无需重启 Host。
        </Text>
      ) : null}
      <Text style={settingsStyles.rowHint}>安装路径：{LINUX_HELPER_INSTALL_PATH}</Text>
      {state?.path ? <Text style={settingsStyles.rowHint}>检查路径：{state.path}</Text> : null}
      {state?.installationBlockedReason ? (
        <Text style={settingsStyles.rowError}>{state.installationBlockedReason}</Text>
      ) : null}
      {task ? <Text style={settingsStyles.rowHint}>{phases[task.phase]}</Text> : null}
      {message ? <Text style={settingsStyles.rowError}>{message}</Text> : null}
    </View>
  );
}

function HelperInstallActions({ controller }: { controller: InstallController }) {
  const { state, busy, advertised, connected, start, cancel, refresh, running } = controller;
  const canInstall =
    advertised && state?.supported && !state.ready && !running && !state.installationBlockedReason;
  const retry = state?.task?.phase === "failed" || state?.task?.phase === "cancelled";
  const disabled = !connected || busy;
  return (
    <View style={styles.actions}>
      {canInstall ? (
        <Button onPress={start} loading={busy} disabled={disabled}>
          {retry ? "重试安装" : "安装 helper"}
        </Button>
      ) : null}
      {running ? (
        <Button onPress={cancel} disabled={disabled}>
          取消安装
        </Button>
      ) : null}
      {advertised ? (
        <Button variant="ghost" onPress={refresh} disabled={disabled}>
          刷新状态
        </Button>
      ) : null}
    </View>
  );
}

export function HelperInstallCard({
  serverId,
  controller,
}: {
  serverId: string;
  controller: ReturnType<typeof useHelperInstall>;
}) {
  const host = useHosts().find((entry) => entry.serverId === serverId);
  const { state, helper } = controller;
  const task = state?.task;
  const [terminalTaskId, setTerminalTaskId] = useState<string | null>(null);
  useEffect(() => {
    if (!task || task.phase === "succeeded" || task.phase === "preparing") setTerminalTaskId(null);
    else if (task.phase === "awaiting_authorization" || task.phase === "installing")
      setTerminalTaskId(task.id);
  }, [task]);
  const terminalVisible = task && terminalTaskId === task.id && helper;
  return (
    <View style={styles.card} testID="linux-helper-install-card">
      <Text style={settingsStyles.rowTitle}>网络 helper · {host?.label ?? serverId}</Text>
      <Text style={settingsStyles.rowHint}>{statusHint(controller)}</Text>
      <HelperInstallDetails controller={controller} />
      <HelperInstallActions controller={controller} />
      {terminalVisible ? (
        <HelperAuthorizationTerminal
          key={task.id}
          serverId={serverId}
          helper={helper}
          taskId={task.id}
        />
      ) : null}
      <Text style={settingsStyles.rowHint}>
        手动安装：在目标 Host 用 cc 编译随 Paseo server 包提供的 network-helper C 源码，
        然后由管理员安装到上述固定路径，设置 root:root 和 4755；父目录须归 root
        所有且不可由其他用户写入。 缺少编译器时，请先安装 build-essential。
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: { gap: theme.spacing[2], padding: theme.spacing[4] },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
  terminal: { height: 240, overflow: "hidden" },
}));
