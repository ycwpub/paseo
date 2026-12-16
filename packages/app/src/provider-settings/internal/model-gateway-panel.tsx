import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { SettingsSection, SettingsCard, SettingsRow } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import type { ModelGatewayAction, ModelGatewayStatus } from "@getpaseo/protocol/model-gateway";

const bodyStyle = { padding: 16, gap: 12 };
const actionsStyle = { flexDirection: "row", flexWrap: "wrap", gap: 8 } as const;
const stages = {
  absent: "未安装",
  python: "准备 Python 环境",
  litellm: "安装 LiteLLM",
  configuration: "生成独立配置",
  autostart: "注册登录自启",
  ready: "安装完成",
  failed: "安装失败",
};
const actionLabels = { start: "启动", stop: "停止", restart: "重启", test: "测试", logs: "日志" };
const actionTypes = ["start", "stop", "restart", "test", "logs"] as const;
type Run = (action: ModelGatewayAction) => Promise<void>;

function useGatewayController(serverId: string) {
  const supported = useHostFeature(serverId, "modelGateway");
  const routing = useHostFeature(serverId, "modelGatewayRouting");
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<ModelGatewayStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const owner = useMemo(
    () => ({ client, connected, active: true, revision: 0, busy: false }),
    [client, connected],
  );
  useEffect(() => {
    owner.active = true;
    return () => {
      owner.active = false;
    };
  }, [owner]);
  const request = useCallback(
    async (action: ModelGatewayAction) => {
      if (!client || !connected || !supported) throw new Error("主机未连接或需升级");
      if (action.type === "install" && !routing)
        throw new Error("升级主机后可安装或更新通用模型代理。");
      const result = await client.requestModelGateway(action);
      if (!result.result || result.error) throw new Error(result.error ?? "代理操作失败");
      return result.result;
    },
    [client, connected, supported, routing],
  );
  useEffect(() => {
    if (!open || !connected || !supported) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      const revision = owner.revision;
      try {
        const result = await request({ type: "status" });
        if (active && owner.active && !owner.busy && owner.revision === revision)
          setState((previous) => ({
            ...result,
            logs: previous?.logs,
            profilePath: previous?.profilePath,
            profilePaths: previous?.profilePaths,
          }));
      } catch (e) {
        if (active && owner.active) setError(e instanceof Error ? e.message : "读取失败");
      }
      if (active && owner.active) timer = setTimeout(tick, 2000);
    };
    void tick();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [open, connected, supported, request, owner]);
  const run = useCallback(
    async (action: ModelGatewayAction) => {
      if (owner.busy) return;
      owner.busy = true;
      setBusy(true);
      setError(null);
      owner.revision++;
      try {
        const result = await request(action);
        if (owner.active) setState(result);
      } catch (e) {
        if (owner.active) setError(e instanceof Error ? e.message : "操作失败");
      } finally {
        owner.busy = false;
        if (owner.active) setBusy(false);
      }
    },
    [request, owner],
  );
  const toggle = useCallback(() => setOpen((previous) => !previous), []);
  return { supported, routing, connected, open, toggle, state, error, busy, run };
}
export function ModelGatewayPanel({ serverId }: { serverId: string }) {
  return <GatewayPanel key={serverId} serverId={serverId} />;
}
function GatewayPanel({ serverId }: { serverId: string }) {
  const control = useGatewayController(serverId);
  if (!control.connected) return null;
  return (
    <SettingsSection title="模型代理" testID="model-gateway-panel">
      <SettingsCard>
        <SettingsRow
          label="独立 LiteLLM 模型代理"
          hint="支持兼容 API 的提供方；关闭或卸载 Paseo 后仍可运行。"
        >
          <Button variant="outline" onPress={control.toggle}>
            {control.open ? "收起" : "管理代理"}
          </Button>
        </SettingsRow>
        {control.open && !control.supported ? (
          <Text>当前主机需要升级才能管理模型代理。</Text>
        ) : null}
        {control.open && control.supported ? (
          <View style={bodyStyle}>
            <GatewayStatus state={control.state} error={control.error} />
            <Text>
              本机安装支持 macOS 与 Linux，优先复用本机 Python 与
              LiteLLM，不满足最低版本时才下载对应版本；登录后自动启动。
            </Text>
            <GatewayInstall
              routing={control.routing}
              state={control.state}
              busy={control.busy}
              run={control.run}
            />
          </View>
        ) : null}
      </SettingsCard>
    </SettingsSection>
  );
}
function GatewayStatus({
  state,
  error,
}: {
  state: ModelGatewayStatus | null;
  error: string | null;
}) {
  const stage = state ? stages[state.stage] : "读取状态…";
  const message = error ?? state?.error;
  return (
    <>
      <Text>
        {stage} · {state?.running ? "运行中" : "已停止"}
      </Text>
      <Text>独立目录：{state?.directory ?? "—"}</Text>
      <Text>已接入模型：{state?.routeCount ?? "—"}</Text>
      {state?.logs ? <Text selectable>{state.logs}</Text> : null}
      {message ? <Text accessibilityRole="alert">{message}</Text> : null}
    </>
  );
}
function GatewayAction({
  type,
  disabled,
  run,
}: {
  type: (typeof actionTypes)[number];
  disabled: boolean;
  run: Run;
}) {
  const onPress = useCallback(() => void run({ type }), [run, type]);
  return (
    <Button variant="outline" disabled={disabled} onPress={onPress}>
      {actionLabels[type]}
    </Button>
  );
}
function GatewayInstall({
  routing,
  state,
  busy,
  run,
}: {
  routing: boolean;
  state: ModelGatewayStatus | null;
  busy: boolean;
  run: Run;
}) {
  const [port, setPort] = useState("4000");
  const seeded = useRef(false);
  useEffect(() => {
    if (!state || seeded.current) return;
    seeded.current = true;
    if (state.port) setPort(String(state.port));
  }, [state]);
  const install = useCallback(() => void run({ type: "install", port: Number(port) }), [run, port]);
  const installing =
    state && ["python", "litellm", "configuration", "autostart"].includes(state.stage);
  const disabled = busy || !!installing;
  const validPort = /^\d+$/.test(port) && Number(port) >= 1024 && Number(port) <= 65535;
  return (
    <>
      <Field label="本地端口">
        <FormTextInput
          value={port}
          onChangeText={setPort}
          keyboardType="numeric"
          testID="model-gateway-port"
        />
      </Field>
      <Text>安装通用代理服务后，请在提供方 → 模型 → Agent 中选择本机代理并接入模型。</Text>
      {!routing ? <Text>升级主机后可安装或更新通用模型代理；现有服务仍可管理。</Text> : null}
      <View style={actionsStyle}>
        <Button
          disabled={disabled || !routing || !state?.supported || !validPort}
          onPress={install}
          testID="model-gateway-install"
        >
          安装 / 更新代理
        </Button>
        {actionTypes.map((type) => (
          <GatewayAction key={type} type={type} disabled={disabled || !state?.port} run={run} />
        ))}
      </View>
    </>
  );
}
