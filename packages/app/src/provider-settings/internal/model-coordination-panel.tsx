/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- The coordination form binds each input directly to the current draft state. */
import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { SettingsCard } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { Switch } from "@/components/ui/switch";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import {
  MODEL_COORDINATION_DEFAULT_LOCK_WAIT_MS,
  MODEL_COORDINATION_DEFAULT_PORT,
  MODEL_COORDINATION_DEFAULT_TPM_WAIT_MS,
  type ModelCoordinationAction,
  type ModelCoordinationConfig,
  type ModelCoordinationStatus,
} from "@getpaseo/protocol/model-coordination";

interface PanelProps {
  serverId: string;
}

interface CoordinationFormState {
  enabled: boolean;
  host: string;
  port: string;
  nodePath: string;
  autostart: boolean;
  coordinatorUrl: string;
  fallbackLocal: boolean;
  tpmWaitMs: string;
  lockWaitMs: string;
  secret: string;
}

const defaultFormState = (): CoordinationFormState => ({
  enabled: true,
  host: "127.0.0.1",
  port: String(MODEL_COORDINATION_DEFAULT_PORT),
  nodePath: "",
  autostart: true,
  coordinatorUrl: "",
  fallbackLocal: true,
  tpmWaitMs: String(MODEL_COORDINATION_DEFAULT_TPM_WAIT_MS),
  lockWaitMs: String(MODEL_COORDINATION_DEFAULT_LOCK_WAIT_MS),
  secret: "",
});

function formFromStatus(status: ModelCoordinationStatus | null): CoordinationFormState {
  const base = defaultFormState();
  const config = status?.config;
  if (!config) return base;
  return {
    enabled: config.enabled,
    host: config.host,
    port: String(config.port),
    nodePath: config.nodePath ?? "",
    autostart: config.autostart,
    coordinatorUrl: config.coordinatorUrl ?? "",
    fallbackLocal: config.fallbackLocal,
    tpmWaitMs: String(config.tpmWaitMs),
    lockWaitMs: String(config.lockWaitMs),
    secret: "",
  };
}

function buildConfig(form: CoordinationFormState): ModelCoordinationConfig {
  const port = Number.parseInt(form.port, 10);
  const tpmWaitMs = Number.parseInt(form.tpmWaitMs, 10);
  const lockWaitMs = Number.parseInt(form.lockWaitMs, 10);
  return {
    version: 1,
    enabled: form.enabled,
    host: form.host.trim() || "127.0.0.1",
    port: Number.isFinite(port) ? port : MODEL_COORDINATION_DEFAULT_PORT,
    ...(form.nodePath.trim() ? { nodePath: form.nodePath.trim() } : {}),
    autostart: form.autostart,
    ...(form.coordinatorUrl.trim() ? { coordinatorUrl: form.coordinatorUrl.trim() } : {}),
    fallbackLocal: form.fallbackLocal,
    tpmWaitMs: Number.isFinite(tpmWaitMs) ? tpmWaitMs : MODEL_COORDINATION_DEFAULT_TPM_WAIT_MS,
    lockWaitMs: Number.isFinite(lockWaitMs) ? lockWaitMs : MODEL_COORDINATION_DEFAULT_LOCK_WAIT_MS,
  };
}

const styles = {
  card: { gap: 10 },
  row: {
    flexDirection: "row" as const,
    gap: 12,
    flexWrap: "wrap" as const,
    alignItems: "center" as const,
  },
  grow: { flex: 1 },
  flex1: { flex: 1, minWidth: 160 },
  title: { fontSize: 15, fontWeight: "600" as const },
  hint: { fontSize: 12, opacity: 0.75, lineHeight: 18 },
  mono: { fontSize: 11, fontFamily: "ui-monospace, Menlo, monospace" },
  error: { fontSize: 12, color: "#d33" },
  ok: { fontSize: 12, color: "#1a7f37" },
};

function coordinationStateLabel(status: ModelCoordinationStatus | null): string {
  if (status?.running && status.health) return "运行中";
  return status?.installed ? "未运行" : "未安装";
}

// oxlint-disable-next-line complexity
export function ModelCoordinationPanel({ serverId }: PanelProps) {
  const connected = useHostRuntimeIsConnected(serverId);
  const client = useHostRuntimeClient(serverId);
  const [status, setStatus] = useState<ModelCoordinationStatus | null>(null);
  const [form, setForm] = useState<CoordinationFormState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showLogs, setShowLogs] = useState(false);

  const refresh = useCallback(async () => {
    if (!client || !connected) return;
    try {
      const payload = await client.requestModelCoordination({ type: "status" });
      if (payload.result) {
        setStatus(payload.result);
        setForm((current) => current ?? formFromStatus(payload.result));
        setError(payload.error);
      } else {
        setError(payload.error ?? "读取协调服务状态失败。");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [client, connected]);

  useEffect(() => {
    if (!connected) return;
    void refresh();
    const timer = setInterval(() => void refresh(), 3000);
    return () => clearInterval(timer);
  }, [connected, refresh]);

  const act = useCallback(
    async (action: ModelCoordinationAction, key: string) => {
      if (!client) return;
      setBusy(key);
      setFeedback(null);
      setError(null);
      try {
        const payload = await client.requestModelCoordination(action);
        if (payload.result) {
          setStatus(payload.result);
          setForm(formFromStatus(payload.result));
        }
        if (payload.error) setError(payload.error);
        else setFeedback("操作完成");
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setBusy(null);
      }
    },
    [client],
  );

  if (!connected && status === null) return null;

  const patch = (value: Partial<CoordinationFormState>) =>
    setForm((current) => ({ ...(current ?? formFromStatus(status)), ...value }));

  const current = form ?? formFromStatus(status);
  const config = () => buildConfig(current);
  const secret = current.secret.trim() ? current.secret : undefined;

  const save = () => void act({ type: "save", config: config(), secret }, "save");
  const install = () =>
    void act(
      { type: "install", config: config(), secret, nodePath: current.nodePath.trim() || undefined },
      "install",
    );
  const start = () => void act({ type: "start" }, "start");
  const stop = () => void act({ type: "stop" }, "stop");
  const restart = () => void act({ type: "restart" }, "restart");
  const uninstall = () => void act({ type: "uninstallService" }, "uninstallService");
  const logs = () => {
    setShowLogs((value) => !value);
    void act({ type: "logs", lines: 200 }, "logs");
  };
  const handleTpmWait = (value: string) => patch({ tpmWaitMs: value.replace(/[^0-9]/g, "") });
  const handleLockWait = (value: string) => patch({ lockWaitMs: value.replace(/[^0-9]/g, "") });
  const handlePort = (value: string) => patch({ port: value.replace(/[^0-9]/g, "") });

  return (
    <SettingsCard>
      <View style={styles.card}>
        <View style={styles.row}>
          <Text style={styles.title}>统一模型协调服务</Text>
          <View style={styles.grow} />
          <Text style={status?.running && status.health ? styles.ok : styles.error}>
            {coordinationStateLabel(status)}
          </Text>
        </View>
        <Text style={styles.hint}>
          独立 Paseo 常驻协调服务，统一提供模型 TPM 令牌桶与任务并发锁，支持 macOS 与 Linux。 多个
          Paseo / 开发机可指向同一协调服务，共享同一限流 Key。留空密钥时保留已有密钥。
        </Text>
        {status?.directory ? (
          <Text style={styles.mono} selectable>
            {status.directory}
          </Text>
        ) : null}

        <Text style={styles.hint}>
          关闭后 daemon 与聚合代理不再调用协调服务，直接使用本机限流。
        </Text>
        <View style={styles.row}>
          <Text>启用协调服务</Text>
          <Switch value={current.enabled} onValueChange={(value) => patch({ enabled: value })} />
          <Text>开机自启</Text>
          <Switch
            value={current.autostart}
            onValueChange={(value) => patch({ autostart: value })}
          />
          <Text>不可达时退回本地限流</Text>
          <Switch
            value={current.fallbackLocal}
            onValueChange={(value) => patch({ fallbackLocal: value })}
          />
        </View>

        <View style={styles.row}>
          <View style={styles.flex1}>
            <Field label="监听地址">
              <FormTextInput
                value={current.host}
                onChangeText={(value) => patch({ host: value })}
                testID="coordination-host"
              />
            </Field>
          </View>
          <View style={styles.flex1}>
            <Field label="监听端口">
              <FormTextInput
                value={current.port}
                onChangeText={handlePort}
                keyboardType="number-pad"
                testID="coordination-port"
              />
            </Field>
          </View>
        </View>

        <Field label="协调服务地址（客户端指向，留空使用本机服务地址）">
          <FormTextInput
            value={current.coordinatorUrl}
            onChangeText={(value) => patch({ coordinatorUrl: value })}
            placeholder="http://127.0.0.1:8792"
            autoCapitalize="none"
            autoCorrect={false}
            testID="coordination-url"
          />
        </Field>

        <Field label="共享密钥（写入后不回显，留空保留已有密钥）">
          <FormTextInput
            value={current.secret}
            onChangeText={(value) => patch({ secret: value })}
            autoCapitalize="none"
            autoCorrect={false}
            testID="coordination-secret"
          />
        </Field>

        <View style={styles.row}>
          <View style={styles.flex1}>
            <Field label="TPM 等待上限（毫秒，默认 24 小时）">
              <FormTextInput
                value={current.tpmWaitMs}
                onChangeText={handleTpmWait}
                keyboardType="number-pad"
                testID="coordination-tpm-wait"
              />
            </Field>
          </View>
          <View style={styles.flex1}>
            <Field label="并发锁等待上限（毫秒，0 为一直等待，默认 24 小时）">
              <FormTextInput
                value={current.lockWaitMs}
                onChangeText={handleLockWait}
                keyboardType="number-pad"
                testID="coordination-lock-wait"
              />
            </Field>
          </View>
        </View>

        <Field label="Node 可执行路径（可选）">
          <FormTextInput
            value={current.nodePath}
            onChangeText={(value) => patch({ nodePath: value })}
            placeholder={status?.nodePath ?? "/usr/local/bin/node"}
            autoCapitalize="none"
            autoCorrect={false}
            testID="coordination-node-path"
          />
        </Field>

        <View style={styles.row}>
          <Button
            size="sm"
            onPress={save}
            disabled={busy !== null}
            loading={busy === "save"}
            testID="coordination-save"
          >
            保存配置
          </Button>
          <Button
            size="sm"
            variant="outline"
            onPress={install}
            disabled={busy !== null}
            loading={busy === "install"}
            testID="coordination-install"
          >
            安装并启动服务
          </Button>
          <Button
            size="sm"
            variant="outline"
            onPress={start}
            disabled={busy !== null}
            testID="coordination-start"
          >
            启动
          </Button>
          <Button
            size="sm"
            variant="outline"
            onPress={stop}
            disabled={busy !== null}
            testID="coordination-stop"
          >
            停止
          </Button>
          <Button
            size="sm"
            variant="outline"
            onPress={restart}
            disabled={busy !== null}
            testID="coordination-restart"
          >
            重启
          </Button>
          <Button
            size="sm"
            variant="outline"
            onPress={logs}
            disabled={busy !== null}
            testID="coordination-logs"
          >
            {showLogs ? "隐藏日志" : "查看日志"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onPress={uninstall}
            disabled={busy !== null}
            testID="coordination-uninstall"
          >
            卸载服务
          </Button>
        </View>

        {feedback ? <Text style={styles.ok}>{feedback}</Text> : null}
        {error ? <Text style={styles.error}>{error}</Text> : null}
        {status?.checks?.length ? (
          <View style={styles.card}>
            {status.checks.map((check) => (
              <Text key={check.id} style={check.status === "fail" ? styles.error : styles.hint}>
                {check.label}：{check.message}
              </Text>
            ))}
          </View>
        ) : null}
        {showLogs && status?.logs ? (
          <Text style={styles.mono} selectable>
            {status.logs}
          </Text>
        ) : null}
      </View>
    </SettingsCard>
  );
}
