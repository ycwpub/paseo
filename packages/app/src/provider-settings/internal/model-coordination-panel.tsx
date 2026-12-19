/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- The coordination form binds each input directly to the current draft state. */
import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { SettingsCard } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { Switch } from "@/components/ui/switch";
import { copyToClipboard } from "@/utils/copy-to-clipboard";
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
  remoteSecret: string;
  remoteHostId: string;
  remoteHostUrl: string;
  remoteSecretConfigured: boolean;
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
  remoteSecret: "",
  remoteHostId: "",
  remoteHostUrl: "",
  remoteSecretConfigured: false,
  fallbackLocal: true,
  tpmWaitMs: String(MODEL_COORDINATION_DEFAULT_TPM_WAIT_MS),
  lockWaitMs: String(MODEL_COORDINATION_DEFAULT_LOCK_WAIT_MS),
});

function normalizeCoordinatorUrlInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return /^[a-z][a-z0-9+.-]*:\/\//iu.test(trimmed) ? trimmed : `http://${trimmed}`;
}

function isLoopbackCoordinatorHost(hostname: string): boolean {
  const value = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/gu, "");
  return value === "localhost" || value === "127.0.0.1" || value === "::1";
}

function isRemoteCoordinatorUrl(normalized: string): boolean {
  if (!normalized) return false;
  try {
    return !isLoopbackCoordinatorHost(new URL(normalized).hostname);
  } catch {
    return false;
  }
}

function isValidCoordinatorUrl(normalized: string): boolean {
  if (!normalized) return true;
  try {
    const parsed = new URL(normalized);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      Boolean(parsed.hostname) &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

function derivedRemoteHostId(normalized: string): string {
  try {
    const parsed = new URL(normalized);
    const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
    const slug = `${parsed.hostname}-${port}`
      .replace(/[^a-zA-Z0-9]+/gu, "-")
      .replace(/^-+|-+$/gu, "")
      .slice(0, 100);
    return `remote-${slug || "host"}`;
  } catch {
    return "remote-host";
  }
}

function remoteHostForForm(form: CoordinationFormState): { id: string; url: string } | null {
  const normalized = normalizeCoordinatorUrlInput(form.coordinatorUrl);
  if (!isRemoteCoordinatorUrl(normalized)) return null;
  const id =
    form.remoteHostId && form.remoteHostUrl === normalized
      ? form.remoteHostId
      : derivedRemoteHostId(normalized);
  return { id, url: normalized };
}

function formFromStatus(status: ModelCoordinationStatus | null): CoordinationFormState {
  const base = defaultFormState();
  const config = status?.config;
  if (!config) return base;
  const configured = new Set(status?.remoteSecretHostIds ?? []);
  const normalizedUrl = normalizeCoordinatorUrlInput(config.coordinatorUrl ?? "");
  const existingHost = normalizedUrl
    ? (config.remoteHosts ?? []).find(
        (host) => normalizeCoordinatorUrlInput(host.url) === normalizedUrl,
      )
    : undefined;
  return {
    enabled: config.enabled,
    host: config.host,
    port: String(config.port),
    nodePath: config.nodePath ?? "",
    autostart: config.autostart,
    coordinatorUrl: config.coordinatorUrl ?? "",
    remoteSecret: "",
    remoteHostId: existingHost?.id ?? "",
    remoteHostUrl: existingHost ? normalizedUrl : "",
    remoteSecretConfigured: Boolean(existingHost && configured.has(existingHost.id)),
    fallbackLocal: config.fallbackLocal,
    tpmWaitMs: String(config.tpmWaitMs),
    lockWaitMs: String(config.lockWaitMs),
  };
}

function buildConfig(form: CoordinationFormState): ModelCoordinationConfig {
  const port = Number.parseInt(form.port, 10);
  const tpmWaitMs = Number.parseInt(form.tpmWaitMs, 10);
  const lockWaitMs = Number.parseInt(form.lockWaitMs, 10);
  const normalizedUrl = normalizeCoordinatorUrlInput(form.coordinatorUrl);
  const remoteHost = remoteHostForForm(form);
  return {
    version: 1,
    enabled: form.enabled,
    host: form.host.trim() || "127.0.0.1",
    port: Number.isFinite(port) ? port : MODEL_COORDINATION_DEFAULT_PORT,
    ...(form.nodePath.trim() ? { nodePath: form.nodePath.trim() } : {}),
    autostart: form.autostart,
    ...(normalizedUrl ? { coordinatorUrl: normalizedUrl } : {}),
    remoteHosts: remoteHost ? [remoteHost] : [],
    fallbackLocal: form.fallbackLocal,
    tpmWaitMs: Number.isFinite(tpmWaitMs) ? tpmWaitMs : MODEL_COORDINATION_DEFAULT_TPM_WAIT_MS,
    lockWaitMs: Number.isFinite(lockWaitMs) ? lockWaitMs : MODEL_COORDINATION_DEFAULT_LOCK_WAIT_MS,
  };
}

function remoteSecretsFrom(form: CoordinationFormState): Record<string, string> | undefined {
  const remoteHost = remoteHostForForm(form);
  const secret = form.remoteSecret.trim();
  if (!remoteHost || !secret) return undefined;
  return { [remoteHost.id]: secret };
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

  const copyLocalSecret = useCallback(async () => {
    if (!client || !connected) return;
    setBusy("copySecret");
    setFeedback(null);
    setError(null);
    try {
      const payload = await client.requestModelCoordination({ type: "localSecret" });
      if (payload.error) throw new Error(payload.error);
      const secret = payload.result?.localSecret;
      if (!secret) throw new Error("读取本机协调密钥失败。");
      await copyToClipboard(secret);
      setFeedback("已复制本机协调密钥，可粘贴到其他主机的「其他主机密钥」字段。");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  }, [client, connected]);

  if (!connected && status === null) return null;

  const patch = (value: Partial<CoordinationFormState>) =>
    setForm((current) => ({ ...(current ?? formFromStatus(status)), ...value }));
  const handleCoordinatorUrl = (value: string) =>
    setForm((current) => ({
      ...(current ?? formFromStatus(status)),
      coordinatorUrl: value,
      remoteSecret: "",
    }));

  const current = form ?? formFromStatus(status);
  const normalizedCoordinatorUrl = normalizeCoordinatorUrlInput(current.coordinatorUrl);
  const remoteHost = remoteHostForForm(current);
  const remoteSecretSaved = Boolean(
    remoteHost && current.remoteSecretConfigured && current.remoteHostUrl === remoteHost.url,
  );

  const save = async () => {
    if (!isValidCoordinatorUrl(normalizedCoordinatorUrl)) {
      setFeedback(null);
      setError("协调服务地址格式无效，请填写其他主机的 IP:端口 或 http(s) 地址。");
      return;
    }
    if (remoteHost && !remoteSecretSaved && !current.remoteSecret.trim()) {
      setFeedback(null);
      setError("协调服务地址指向其他主机时，必须填写从对方主机复制的协调密钥。");
      return;
    }
    await act(
      {
        type: "save",
        config: buildConfig(current),
        remoteSecrets: remoteSecretsFrom(current),
      },
      "save",
    );
  };
  const handleTpmWait = (value: string) => patch({ tpmWaitMs: value.replace(/[^0-9]/g, "") });
  const handleLockWait = (value: string) => patch({ lockWaitMs: value.replace(/[^0-9]/g, "") });
  const handlePort = (value: string) => patch({ port: value.replace(/[^0-9]/g, "") });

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
          协调服务由模型聚合代理进程统一提供模型 TPM 令牌桶与任务并发锁。本机共享密钥由 Paseo
          自动生成；需要其他主机共用协调服务时，先在对方主机点击「复制本机密钥」，回到本机直接在协调服务地址填写对方
          IP:端口，并粘贴密钥。
        </Text>
        <View style={styles.row}>
          <Text
            style={status?.secretConfigured ? styles.ok : styles.hint}
            testID="coordination-secret-status"
          >
            {status?.secretConfigured
              ? "本机协调密钥已由 Paseo 自动生成（不回显）。"
              : "保存配置或启动模型聚合代理时，Paseo 会自动生成本机协调密钥。"}
          </Text>
          <View style={styles.grow} />
          <Button
            size="sm"
            variant="outline"
            disabled={busy !== null}
            loading={busy === "copySecret"}
            onPress={() => void copyLocalSecret()}
            testID="coordination-copy-local-secret"
          >
            复制本机密钥
          </Button>
        </View>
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

        <Field label="协调服务地址（留空使用本机；其他主机直接填 IP:端口）">
          <FormTextInput
            value={current.coordinatorUrl}
            onChangeText={handleCoordinatorUrl}
            placeholder="例如 10.0.0.2:8792 或 http://10.0.0.2:8792"
            autoCapitalize="none"
            autoCorrect={false}
            testID="coordination-url"
          />
        </Field>
        {remoteHost ? (
          <>
            <Text style={styles.hint} testID="coordination-remote-hint">
              当前指向其他主机 {remoteHost.url}，必须使用该主机自动生成的协调密钥。
            </Text>
            <Field
              label={
                remoteSecretSaved
                  ? "其他主机密钥（已保存，留空保留）"
                  : "其他主机密钥（必填，从对方主机复制后粘贴）"
              }
            >
              <FormTextInput
                value={current.remoteSecret}
                onChangeText={(value) => patch({ remoteSecret: value })}
                placeholder="粘贴对方主机复制的协调密钥"
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                revealable
                testID="coordination-remote-secret"
              />
            </Field>
          </>
        ) : null}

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
