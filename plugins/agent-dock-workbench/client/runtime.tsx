import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View, Text, TextInput, Pressable } from "react-native";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import {
  deferredOptionsRpc,
  keepAwakeRpc,
  runtimeStateRpc,
  autostartStatusRpc,
  autostartSetRpc,
  type RuntimeMetric,
} from "../shared/runtime.js";
import type { z } from "zod";

type RuntimeSnapshot = z.infer<typeof runtimeStateRpc.output>;
type DeferredOptions = z.infer<typeof deferredOptionsRpc.input.shape.options>;

function createStyles(colors: PluginScreenProps["theme"]["colors"]) {
  const button = { padding: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 6 };
  return {
    content: { padding: 20, gap: 16 },
    row: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    group: { gap: 8 },
    button,
    input: { ...button, color: colors.foreground },
    optionsInput: { ...button, color: colors.foreground, minHeight: 100 },
    foreground: { color: colors.foreground },
    title: { color: colors.foreground, fontSize: 22 },
    muted: { color: colors.foregroundMuted },
    error: { color: colors.statusDanger },
  } as const;
}

function parseOptions(text: string): { value: DeferredOptions | null; error: string } {
  try {
    return { value: deferredOptionsRpc.input.shape.options.parse(JSON.parse(text)), error: "" };
  } catch (error) {
    return { value: null, error: error instanceof Error ? error.message : String(error) };
  }
}

function DeferredRow({
  item,
  styles,
  busy,
  cancel,
}: {
  item: RuntimeSnapshot["deferred"][number];
  styles: ReturnType<typeof createStyles>;
  busy: boolean;
  cancel: (agentId: string) => void;
}) {
  const onCancel = useCallback(() => cancel(item.agentId), [cancel, item.agentId]);
  return (
    <View style={styles.group}>
      <Text style={styles.foreground}>
        {item.agentId}：{JSON.stringify(item.options)} {item.error ?? "等待当前轮结束"}
      </Text>
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        style={styles.button}
        onPress={onCancel}
      >
        <Text style={styles.foreground}>取消</Text>
      </Pressable>
    </View>
  );
}

function MetricRow({
  item,
  styles,
}: {
  item: RuntimeMetric;
  styles: ReturnType<typeof createStyles>;
}) {
  return (
    <Text style={styles.foreground}>
      {item.agentId} · {item.ttftMs === null ? "—" : `${item.ttftMs} ms`} /{" "}
      {item.tokensPerSecond === null ? "—" : item.tokensPerSecond.toFixed(1)} token/s
    </Text>
  );
}

function KeepAwakeControls({
  state,
  busy,
  styles,
  onKeepAwake,
  onKeepDisplay,
}: {
  state: RuntimeSnapshot | null;
  busy: boolean;
  styles: ReturnType<typeof createStyles>;
  onKeepAwake: () => void;
  onKeepDisplay: () => void;
}) {
  return (
    <View style={styles.group}>
      <Text style={styles.foreground}>
        macOS 防休眠：{state?.keepAwakeActive ? "运行中" : "关闭"}
      </Text>
      {state?.keepAwakeSupported && (
        <View style={styles.row}>
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            style={styles.button}
            onPress={onKeepAwake}
          >
            <Text style={styles.foreground}>
              {state.keepAwakeActive ? "关闭防休眠" : "启用防休眠"}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            style={styles.button}
            onPress={onKeepDisplay}
          >
            <Text style={styles.foreground}>
              屏幕常亮：{state.keepAwake.keepDisplay ? "开" : "关"}
            </Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

function AutostartControls({
  status,
  entrypoint,
  busy,
  styles,
  onEntrypoint,
  onAutostart,
}: {
  status: z.infer<typeof autostartStatusRpc.output> | null;
  entrypoint: string;
  busy: boolean;
  styles: ReturnType<typeof createStyles>;
  onEntrypoint: (value: string) => void;
  onAutostart: () => void;
}) {
  return (
    <View style={styles.group}>
      <Text style={styles.foreground}>
        登录自启：{status?.enabled ? "已开启" : "关闭"} {status?.reason ?? ""}
      </Text>
      {status?.supported && (
        <View style={styles.group}>
          <TextInput
            accessibilityLabel="Paseo CLI 入口"
            placeholder="Paseo CLI 的绝对入口路径"
            value={entrypoint}
            onChangeText={onEntrypoint}
            editable={!busy}
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.input}
          />
          <Pressable
            accessibilityRole="button"
            disabled={busy || (!status.enabled && !entrypoint.trim().startsWith("/"))}
            style={styles.button}
            onPress={onAutostart}
          >
            <Text style={styles.foreground}>
              {status.enabled ? "关闭登录自启" : "开启登录自启"}
            </Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

export function RuntimePanel({ theme }: PluginScreenProps) {
  const load = useRpc(runtimeStateRpc);
  const keepAwake = useRpc(keepAwakeRpc);
  const defer = useRpc(deferredOptionsRpc);
  const loadAutostart = useRpc(autostartStatusRpc);
  const saveAutostart = useRpc(autostartSetRpc);
  const [autostart, setAutostart] = useState<z.infer<typeof autostartStatusRpc.output> | null>(
    null,
  );
  const [entrypoint, setEntrypoint] = useState("");
  const [state, setState] = useState<RuntimeSnapshot | null>(null);
  const [agentId, setAgentId] = useState("");
  const [options, setOptions] = useState('{"model":""}');
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const running = useRef(true);
  const mounted = useRef(false);
  const styles = useMemo(() => createStyles(theme.colors), [theme.colors]);
  const parsedOptions = useMemo(() => parseOptions(options), [options]);
  const metrics = useMemo(() => state?.metrics.slice(-30).toReversed() ?? [], [state?.metrics]);

  const isMounted = useCallback(() => mounted.current, []);
  const refresh = useCallback(
    async (isCurrent: () => boolean) => {
      const results = await Promise.allSettled([load({}), loadAutostart({})]);
      if (!isCurrent()) return;
      const [runtimeResult, autostartResult] = results;
      if (runtimeResult.status === "fulfilled") setState(runtimeResult.value);
      if (autostartResult.status === "fulfilled") setAutostart(autostartResult.value);
      const failed = results.find((result) => result.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
    },
    [load, loadAutostart],
  );

  const run = useCallback(
    (work?: () => Promise<unknown>) => {
      if (running.current || !mounted.current) return;
      running.current = true;
      setBusy(true);
      setError("");
      const execute = async () => {
        try {
          await work?.();
          await refresh(isMounted);
        } catch (failure) {
          if (mounted.current)
            setError(failure instanceof Error ? failure.message : String(failure));
        } finally {
          running.current = false;
          if (mounted.current) setBusy(false);
        }
      };
      void execute();
    },
    [isMounted, refresh],
  );

  useEffect(() => {
    mounted.current = true;
    let live = true;
    const initialize = async () => {
      try {
        await refresh(() => live);
      } catch (failure) {
        if (live) setError(failure instanceof Error ? failure.message : String(failure));
      } finally {
        if (live) {
          running.current = false;
          setBusy(false);
        }
      }
    };
    void initialize();
    return () => {
      live = false;
      mounted.current = false;
    };
  }, [refresh]);

  const onRefresh = useCallback(() => run(), [run]);
  const onKeepAwake = useCallback(() => {
    if (!state?.keepAwakeSupported) return;
    run(() =>
      keepAwake({ enabled: !state.keepAwakeActive, keepDisplay: state.keepAwake.keepDisplay }),
    );
  }, [keepAwake, run, state]);
  const onKeepDisplay = useCallback(() => {
    if (!state?.keepAwakeSupported) return;
    run(() =>
      keepAwake({ enabled: state.keepAwake.enabled, keepDisplay: !state.keepAwake.keepDisplay }),
    );
  }, [keepAwake, run, state]);
  const onAutostart = useCallback(() => {
    if (!autostart?.supported) return;
    run(async () => {
      const value = await saveAutostart({
        enabled: !autostart.enabled,
        entrypoint: entrypoint.trim() || undefined,
      });
      if (mounted.current) setAutostart(value);
    });
  }, [autostart, entrypoint, run, saveAutostart]);
  const onModelChange = useCallback(
    (model: string) => {
      if (parsedOptions.value)
        setOptions(JSON.stringify({ ...parsedOptions.value, model }, null, 2));
    },
    [parsedOptions.value],
  );
  const onSaveOptions = useCallback(() => {
    const value = parsedOptions.value;
    if (!agentId.trim() || !value) return;
    run(() => defer({ agentId: agentId.trim(), options: value, action: "set" }));
  }, [agentId, defer, parsedOptions.value, run]);
  const onCancel = useCallback(
    (id: string) => {
      run(() => defer({ agentId: id, options: {}, action: "cancel" }));
    },
    [defer, run],
  );

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.title}>运行工具</Text>
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        style={styles.button}
        onPress={onRefresh}
      >
        <Text style={styles.foreground}>{busy ? "处理中…" : "刷新"}</Text>
      </Pressable>
      <KeepAwakeControls
        state={state}
        busy={busy}
        styles={styles}
        onKeepAwake={onKeepAwake}
        onKeepDisplay={onKeepDisplay}
      />
      <AutostartControls
        status={autostart}
        entrypoint={entrypoint}
        busy={busy}
        styles={styles}
        onEntrypoint={setEntrypoint}
        onAutostart={onAutostart}
      />
      <Text style={styles.foreground}>在当前轮完成后应用配置</Text>
      <TextInput
        accessibilityLabel="会话 ID"
        placeholder="会话 ID"
        value={agentId}
        onChangeText={setAgentId}
        editable={!busy}
        autoCapitalize="none"
        autoCorrect={false}
        style={styles.input}
      />
      <TextInput
        accessibilityLabel="延迟模型"
        placeholder="模型 ID（其他选项保留在 JSON 中）"
        value={typeof parsedOptions.value?.model === "string" ? parsedOptions.value.model : ""}
        onChangeText={onModelChange}
        editable={!busy && parsedOptions.value !== null}
        autoCapitalize="none"
        autoCorrect={false}
        style={styles.input}
      />
      <TextInput
        accessibilityLabel="模型配置 JSON"
        multiline
        value={options}
        onChangeText={setOptions}
        editable={!busy}
        autoCapitalize="none"
        autoCorrect={false}
        style={styles.optionsInput}
      />
      {parsedOptions.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {parsedOptions.error}
        </Text>
      ) : null}
      <Pressable
        accessibilityRole="button"
        disabled={busy || !agentId.trim() || !parsedOptions.value}
        style={styles.button}
        onPress={onSaveOptions}
      >
        <Text style={styles.foreground}>保存延迟配置</Text>
      </Pressable>
      {state?.deferred.map((item) => (
        <DeferredRow key={item.agentId} item={item} styles={styles} busy={busy} cancel={onCancel} />
      ))}
      <Text style={styles.foreground}>最近轮次 · TTFT / TPS</Text>
      {metrics.map((item) => (
        <MetricRow
          key={JSON.stringify([item.agentId, item.turnId, item.startedAt, item.finishedAt])}
          item={item}
          styles={styles}
        />
      ))}
      <Text style={styles.muted}>隔离开发：paseo dev up / run / env / down</Text>
    </ScrollView>
  );
}
