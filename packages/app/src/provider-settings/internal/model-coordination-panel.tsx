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

interface RemoteHostDraft {
  id: string;
  name: string;
  url: string;
  secret: string;
  secretConfigured: boolean;
}

interface CoordinationFormState {
  enabled: boolean;
  host: string;
  port: string;
  nodePath: string;
  autostart: boolean;
  coordinatorUrl: string;
  remoteHosts: RemoteHostDraft[];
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
  coordinatorUrl: "",
  remoteHosts: [],
  fallbackLocal: true,
  tpmWaitMs: String(MODEL_COORDINATION_DEFAULT_TPM_WAIT_MS),
  lockWaitMs: String(MODEL_COORDINATION_DEFAULT_LOCK_WAIT_MS),
});

function formFromStatus(status: ModelCoordinationStatus | null): CoordinationFormState {
  const base = defaultFormState();
  const config = status?.config;
  if (!config) return base;
  const configured = new Set(status?.remoteSecretHostIds ?? []);
  return {
    enabled: config.enabled,
    host: config.host,
    port: String(config.port),
    nodePath: config.nodePath ?? "",
    autostart: config.autostart,
    coordinatorUrl: config.coordinatorUrl ?? "",
    remoteHosts: (config.remoteHosts ?? []).map((host) => ({
      id: host.id,
      name: host.name ?? "",
      url: host.url,
      secret: "",
      secretConfigured: configured.has(host.id),
    })),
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
    ...(form.coordinatorUrl.trim() ? { coordinatorUrl: form.coordinatorUrl.trim() } : {}),
    remoteHosts: form.remoteHosts
      .filter((host) => host.id.trim() && host.url.trim())
      .map((host) => {
        const id = host.id.trim();
        const url = host.url.trim();
        const name = host.name.trim();
        return name ? { id, name, url } : { id, url };
      }),
    fallbackLocal: form.fallbackLocal,
    tpmWaitMs: Number.isFinite(tpmWaitMs) ? tpmWaitMs : MODEL_COORDINATION_DEFAULT_TPM_WAIT_MS,
    lockWaitMs: Number.isFinite(lockWaitMs) ? lockWaitMs : MODEL_COORDINATION_DEFAULT_LOCK_WAIT_MS,
  };
}

function remoteSecretsFrom(form: CoordinationFormState): Record<string, string> | undefined {
  const entries = form.remoteHosts
    .filter((host) => host.id.trim() && host.secret.trim())
    .map((host) => [host.id.trim(), host.secret.trim()] as const);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

let remoteHostCounter = 0;
function newRemoteHostId(): string {
  remoteHostCounter += 1;
  return `host-${Date.now().toString(36)}-${remoteHostCounter}`;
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
  hostBlock: {
    borderWidth: 1,
    borderColor: "rgba(128,128,128,0.25)",
    borderRadius: 8,
    padding: 10,
    gap: 8,
  },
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

  const patchRemoteHost = (index: number, value: Partial<RemoteHostDraft>) =>
    setForm((current) => {
      const base = current ?? formFromStatus(status);
      const remoteHosts = base.remoteHosts.map((host, hostIndex) =>
        hostIndex === index ? { ...host, ...value } : host,
      );
      return { ...base, remoteHosts };
    });

  const addRemoteHost = () =>
    setForm((current) => {
      const base = current ?? formFromStatus(status);
      return {
        ...base,
        remoteHosts: [
          ...base.remoteHosts,
          {
            id: newRemoteHostId(),
            name: "",
            url: "",
            secret: "",
            secretConfigured: false,
          },
        ],
      };
    });

  const removeRemoteHost = (index: number) =>
    setForm((current) => {
      const base = current ?? formFromStatus(status);
      return {
        ...base,
        remoteHosts: base.remoteHosts.filter((_, hostIndex) => hostIndex !== index),
      };
    });

  const current = form ?? formFromStatus(status);
  const config = () => buildConfig(current);
  const remoteSecrets = () => remoteSecretsFrom(current);

  const save = () =>
    void act({ type: "save", config: config(), remoteSecrets: remoteSecrets() }, "save");
  const install = () =>
    void act(
      {
        type: "install",
        config: config(),
        remoteSecrets: remoteSecrets(),
        nodePath: current.nodePath.trim() || undefined,
      },
      "install",
    );
  const start = () => void act({ type: "start" }, "start");
  const stop = () => void act({ type: "stop" }, "stop");
  const restart = () => void act({ type: "restart" }, "restart");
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
          协调服务已整合进模型聚合透明代理，由聚合代理进程统一提供模型 TPM 令牌桶与任务并发锁。
          本机共享密钥由 Paseo
          自动生成，无需手动配置；请求本机时直接使用本机密钥，指向其他主机时使用下方为该主机保存的密钥。
        </Text>
        <Text
          style={status?.secretConfigured ? styles.ok : styles.hint}
          testID="coordination-secret-status"
        >
          {status?.secretConfigured
            ? "本机协调密钥已由 Paseo 自动生成（不回显）。"
            : "保存配置或启动聚合代理时，Paseo 会自动生成本机协调密钥。"}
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
            <Field label="本机监听地址">
              <FormTextInput
                value={current.host}
                onChangeText={(value) => patch({ host: value })}
                testID="coordination-host"
              />
            </Field>
          </View>
          <View style={styles.flex1}>
            <Field label="本机监听端口">
              <FormTextInput
                value={current.port}
                onChangeText={handlePort}
                keyboardType="number-pad"
                testID="coordination-port"
              />
            </Field>
          </View>
        </View>

        <Field label="协调服务地址（客户端指向，留空使用本机聚合代理地址）">
          <FormTextInput
            value={current.coordinatorUrl}
            onChangeText={(value) => patch({ coordinatorUrl: value })}
            placeholder="http://127.0.0.1:8792"
            autoCapitalize="none"
            autoCorrect={false}
            testID="coordination-url"
          />
        </Field>

        <View style={styles.row}>
          <Text style={styles.title}>其他主机</Text>
          <View style={styles.grow} />
          <Button
            size="sm"
            variant="outline"
            onPress={addRemoteHost}
            testID="coordination-add-host"
          >
            添加主机
          </Button>
        </View>
        <Text style={styles.hint}>
          为每台其他 Paseo
          主机保存协调服务地址和对应密钥；地址需与上方“协调服务地址”一致才会被使用。
        </Text>
        {current.remoteHosts.map((host, index) => (
          <View key={host.id} style={styles.hostBlock} testID={`coordination-remote-host-${index}`}>
            <View style={styles.row}>
              <Text style={styles.mono}>{host.id}</Text>
              <View style={styles.grow} />
              <Button
                size="sm"
                variant="outline"
                onPress={() => removeRemoteHost(index)}
                testID={`coordination-remove-host-${index}`}
              >
                移除
              </Button>
            </View>
            <Field label="主机名称（可选）">
              <FormTextInput
                value={host.name}
                onChangeText={(value) => patchRemoteHost(index, { name: value })}
                placeholder="例如：开发机 B"
                autoCapitalize="none"
                autoCorrect={false}
                testID={`coordination-host-name-${index}`}
              />
            </Field>
            <Field label="协调服务地址">
              <FormTextInput
                value={host.url}
                onChangeText={(value) => patchRemoteHost(index, { url: value })}
                placeholder="http://10.0.0.2:8792"
                autoCapitalize="none"
                autoCorrect={false}
                testID={`coordination-host-url-${index}`}
              />
            </Field>
            <Field
              label={
                host.secretConfigured
                  ? "主机密钥（已保存，写入后不回显；留空保留）"
                  : "主机密钥（写入后不回显）"
              }
            >
              <FormTextInput
                value={host.secret}
                onChangeText={(value) => patchRemoteHost(index, { secret: value })}
                autoCapitalize="none"
                autoCorrect={false}
                testID={`coordination-host-secret-${index}`}
              />
            </Field>
          </View>
        ))}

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
            保存并清理旧版独立服务
          </Button>
          <Button
            size="sm"
            variant="outline"
            onPress={start}
            disabled={busy !== null}
            testID="coordination-start"
          >
            启动聚合代理
          </Button>
          <Button
            size="sm"
            variant="outline"
            onPress={stop}
            disabled={busy !== null}
            testID="coordination-stop"
          >
            停止聚合代理
          </Button>
          <Button
            size="sm"
            variant="outline"
            onPress={restart}
            disabled={busy !== null}
            testID="coordination-restart"
          >
            重启聚合代理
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
