/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- The mode card binds remote address and key inputs directly to the current draft. */
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { SettingsCard } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import {
  MODEL_AGGREGATOR_DEFAULT_PORT,
  MODEL_AGGREGATOR_REMOTE_SECRET_KEY,
  type AggregatorConfig,
  type AggregatorMode,
} from "@getpaseo/protocol/model-aggregator";
import { ChoiceButton } from "./model-aggregator-controls";
import {
  feedbackStyleFor,
  syncAggregatorModelSources,
  useAggregatorStyles,
  type ActionFeedback,
  type AggregatorHostController,
} from "./model-aggregator-host";

function normalizeRemoteAddressInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//iu.test(trimmed) ? trimmed : `http://${trimmed}`;
  return withScheme.replace(/\/+$/u, "");
}

function isValidRemoteUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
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

function displayRemoteAddress(url: string | undefined): string {
  if (!url) return "";
  return url
    .trim()
    .replace(/^http:\/\//iu, "")
    .replace(/\/+$/u, "");
}

function fallbackConfig(status: AggregatorHostController["status"]): AggregatorConfig {
  if (status?.config) return status.config;
  return {
    version: 1,
    name: "Paseo 透明聚合",
    host: "127.0.0.1",
    port: MODEL_AGGREGATOR_DEFAULT_PORT,
    autostart: true,
    targets: [],
    routes: [],
  };
}

type AggregatorStyles = ReturnType<typeof useAggregatorStyles>;

function RemoteAggregatorFields(props: {
  styles: AggregatorStyles;
  remoteAddress: string;
  onAddress: (value: string) => void;
  remoteKey: string;
  onKey: (value: string) => void;
  configured: boolean;
  savedRemoteUrl: string;
  busy: boolean;
  onSave: () => void;
}) {
  const { styles, remoteAddress, onAddress, remoteKey, onKey, configured, savedRemoteUrl } = props;
  return (
    <>
      <Text style={styles.hint}>
        接入远端模型聚合代理需要远端 IP:端口 和密钥。保存后本机仅展示远端地址与密钥。
      </Text>
      <View style={styles.field}>
        <Field label="远端 IP:端口">
          <FormTextInput
            value={remoteAddress}
            onChangeText={onAddress}
            placeholder="例如 10.0.0.2:8791"
            autoCapitalize="none"
            autoCorrect={false}
            testID="aggregator-remote-url"
          />
        </Field>
        <Field label={configured ? "远端密钥（已保存，可修改）" : "远端密钥（必填）"}>
          <FormTextInput
            value={remoteKey}
            onChangeText={onKey}
            placeholder="粘贴远端模型聚合代理密钥"
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            revealable
            testID="aggregator-remote-key"
          />
        </Field>
      </View>
      {savedRemoteUrl ? (
        <Text style={styles.hint} testID="aggregator-remote-summary">
          当前接入远端：{displayRemoteAddress(savedRemoteUrl)} · 密钥
          {configured ? "已保存" : "未配置"}
        </Text>
      ) : null}
      <View style={styles.row}>
        <Button
          size="sm"
          variant="default"
          loading={props.busy}
          onPress={props.onSave}
          testID="aggregator-remote-save"
        >
          保存远端配置
        </Button>
      </View>
    </>
  );
}

function LocalSwitchBack(props: {
  styles: AggregatorStyles;
  savedRemoteUrl: string;
  busy: boolean;
  onSave: () => void;
}) {
  const { styles } = props;
  return (
    <>
      <Text style={styles.hint}>
        当前接入远端：{displayRemoteAddress(props.savedRemoteUrl) || "未配置"}
        。切换回本机将使用本机模型聚合代理。
      </Text>
      <View style={styles.row}>
        <Button
          size="sm"
          variant="default"
          loading={props.busy}
          onPress={props.onSave}
          testID="aggregator-local-save"
        >
          切换回本机
        </Button>
      </View>
    </>
  );
}

export interface ModelAggregatorModeCardProps {
  host: AggregatorHostController;
  serverId: string;
  title?: string;
  onModeChange?: (mode: AggregatorMode) => void;
}

export function ModelAggregatorModeCard({
  host,
  serverId,
  title = "模型聚合代理",
  onModeChange,
}: ModelAggregatorModeCardProps) {
  const styles = useAggregatorStyles();
  const daemonConfig = useDaemonConfig(serverId);
  const status = host.status;
  const savedMode: AggregatorMode = status?.mode ?? status?.config?.mode ?? "local";
  const savedRemoteUrl = status?.config?.remote?.url ?? "";
  const [mode, setMode] = useState<AggregatorMode>(savedMode);
  const [remoteAddress, setRemoteAddress] = useState(displayRemoteAddress(savedRemoteUrl));
  const [remoteKey, setRemoteKey] = useState("");
  const [feedback, setFeedback] = useState<ActionFeedback | null>(null);
  const fetchedRemoteKeyFor = useRef("");
  const actRef = useRef(host.act);

  useEffect(() => {
    actRef.current = host.act;
  }, [host.act]);

  useEffect(() => {
    setMode(savedMode);
    onModeChange?.(savedMode);
  }, [savedMode, onModeChange]);

  useEffect(() => {
    setRemoteAddress(displayRemoteAddress(savedRemoteUrl));
  }, [savedRemoteUrl]);

  useEffect(() => {
    if (savedMode !== "remote" || !status?.remoteSecretConfigured || !savedRemoteUrl) return;
    if (fetchedRemoteKeyFor.current === savedRemoteUrl) return;
    fetchedRemoteKeyFor.current = savedRemoteUrl;
    void (async () => {
      const response = await actRef.current({ type: "remoteKey" }, "remoteKey");
      const key = response.status?.remoteKey;
      if (response.ok && key) setRemoteKey(key);
    })();
  }, [savedMode, savedRemoteUrl, status?.remoteSecretConfigured]);

  const pickLocal = useCallback(() => {
    setMode("local");
    setFeedback(null);
    onModeChange?.("local");
  }, [onModeChange]);
  const pickRemote = useCallback(() => {
    setMode("remote");
    setFeedback(null);
    onModeChange?.("remote");
  }, [onModeChange]);
  const handleAddress = useCallback((value: string) => setRemoteAddress(value), []);
  const handleKey = useCallback((value: string) => setRemoteKey(value), []);

  const saveRemote = useCallback(async () => {
    const url = normalizeRemoteAddressInput(remoteAddress);
    if (!isValidRemoteUrl(url)) {
      setFeedback({
        tone: "error",
        text: "请填写有效的远端模型聚合代理 IP:端口，例如 10.0.0.2:8791。",
      });
      return;
    }
    let key = remoteKey.trim();
    if (!key && status?.remoteSecretConfigured) {
      const keyResponse = await actRef.current({ type: "remoteKey" }, "remoteKey");
      key = keyResponse.status?.remoteKey?.trim() ?? "";
    }
    if (!key) {
      setFeedback({ tone: "error", text: "接入远端模型聚合代理需要密钥，请填写远端密钥。" });
      return;
    }
    const config: AggregatorConfig = {
      ...fallbackConfig(status),
      mode: "remote",
      remote: { url },
    };
    const response = await actRef.current(
      {
        type: "save",
        config,
        secrets: { [MODEL_AGGREGATOR_REMOTE_SECRET_KEY]: key },
      },
      "save",
    );
    if (!response.ok) {
      setFeedback({ tone: "error", text: response.error ?? "保存远端模型聚合代理失败。" });
      return;
    }
    let synced = false;
    try {
      synced = await syncAggregatorModelSources(daemonConfig, { baseUrl: url, apiKey: key });
    } catch {
      synced = false;
    }
    setFeedback({
      tone: "success",
      text: `已接入远端模型聚合代理 ${displayRemoteAddress(url)}。${
        synced ? "已同步 Paseo 模型源地址。" : ""
      }`,
    });
  }, [daemonConfig, remoteAddress, remoteKey, status]);

  const saveLocal = useCallback(async () => {
    const config: AggregatorConfig = { ...fallbackConfig(status), mode: "local" };
    const response = await actRef.current({ type: "save", config }, "save");
    if (!response.ok) {
      setFeedback({ tone: "error", text: response.error ?? "切换本机模型聚合代理失败。" });
      return;
    }
    const saved = response.status?.config ?? config;
    const baseUrl = `http://${saved.host.trim() || "127.0.0.1"}:${
      saved.port || MODEL_AGGREGATOR_DEFAULT_PORT
    }`;
    let synced = false;
    try {
      synced = await syncAggregatorModelSources(daemonConfig, { baseUrl });
    } catch {
      synced = false;
    }
    setFeedback({
      tone: "success",
      text: `已切换为本机模型聚合代理。${synced ? "已同步 Paseo 模型源地址。" : ""}`,
    });
  }, [daemonConfig, status]);

  return (
    <SettingsCard>
      <Text style={styles.cardTitle}>{title}</Text>
      <Text style={styles.hint}>
        选择接入本机模型聚合代理，或接入远端模型聚合代理。Agent 接入统一在「Agent
        与模型」页面配置，可使用当前选择的聚合代理。
      </Text>
      <View style={styles.spacer} />
      <View style={styles.row}>
        <Text style={styles.label}>接入方式</Text>
        <ChoiceButton active={mode === "local"} onPress={pickLocal} testID="aggregator-mode-local">
          接入本机
        </ChoiceButton>
        <ChoiceButton
          active={mode === "remote"}
          onPress={pickRemote}
          testID="aggregator-mode-remote"
        >
          接入远端
        </ChoiceButton>
      </View>
      {mode === "remote" ? (
        <RemoteAggregatorFields
          styles={styles}
          remoteAddress={remoteAddress}
          onAddress={handleAddress}
          remoteKey={remoteKey}
          onKey={handleKey}
          configured={status?.remoteSecretConfigured === true}
          savedRemoteUrl={savedMode === "remote" ? savedRemoteUrl : ""}
          busy={host.busyKey === "save"}
          onSave={() => void saveRemote()}
        />
      ) : null}
      {mode === "local" && savedMode === "remote" ? (
        <LocalSwitchBack
          styles={styles}
          savedRemoteUrl={savedRemoteUrl}
          busy={host.busyKey === "save"}
          onSave={() => void saveLocal()}
        />
      ) : null}
      {feedback ? (
        <Text
          style={[styles.feedback, feedbackStyleFor(feedback.tone, styles)]}
          testID="aggregator-mode-feedback"
        >
          {feedback.text}
        </Text>
      ) : null}
    </SettingsCard>
  );
}
