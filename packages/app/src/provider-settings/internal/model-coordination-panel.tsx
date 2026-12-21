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
  fallbackLocal: boolean;
  tpmWaitMs: string;
  lockWaitMs: string;
}

const defaultFormState = (): CoordinationFormState => ({
  enabled: true,
  host: "127.0.0.1",
  port: String(MODEL_COORDINATION_DEFAULT_PORT),
  nodePath: "",
  autostart: true,
  fallbackLocal: true,
  tpmWaitMs: String(MODEL_COORDINATION_DEFAULT_TPM_WAIT_MS),
  lockWaitMs: String(MODEL_COORDINATION_DEFAULT_LOCK_WAIT_MS),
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
    fallbackLocal: config.fallbackLocal,
    tpmWaitMs: String(config.tpmWaitMs),
    lockWaitMs: String(config.lockWaitMs),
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
    remoteHosts: [],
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
  if (status?.embedded) return status.installed ? "聚合代理未运行" : "聚合代理未安装";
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
  const save = async () => {
    await act({ type: "save", config: buildConfig(current) }, "save");
  };
  const handleTpmWait = (value: string) => patch({ tpmWaitMs: value.replace(/[^0-9]/g, "") });
  const handleLockWait = (value: string) => patch({ lockWaitMs: value.replace(/[^0-9]/g, "") });

  return (
    <SettingsCard>
      <View style={styles.card} testID="model-coordination-panel">
        <View style={styles.row}>
          <Text style={styles.title}>统一模型协调服务</Text>
          <View style={styles.grow} />
          <Text style={status?.running && status.health ? styles.ok : styles.error}>
            {coordinationStateLabel(status)}
          </Text>
        </View>
        <Text style={styles.hint}>
          协调服务由模型聚合代理进程统一提供模型 TPM 令牌桶与任务并发锁，共用模型聚合代理端口并通过
          /model/control
          路径区分，不再单独监听端口。协调服务不再单独保存密钥：本机模式使用模型聚合代理密钥，远端模式使用远端模型聚合代理地址与密钥，跟随模型聚合代理配置。
        </Text>
        {status?.directory ? (
          <Text style={styles.mono} selectable>
            {status.directory}
          </Text>
        ) : null}

        <Text style={styles.hint}>
          关闭后 daemon 与模型聚合代理不再调用协调服务，直接使用本机限流。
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

        <View style={styles.row}>
          <Button
            size="sm"
            onPress={() => void save()}
            disabled={busy !== null}
            loading={busy === "save"}
            testID="coordination-save"
          >
            保存配置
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
      </View>
    </SettingsCard>
  );
}
