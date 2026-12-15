import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { SettingsSection, SettingsCard, SettingsRow } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { CheckboxRow } from "@/components/ui/checkbox";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField } from "@/components/ui/select-field";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import type { ModelGatewayAction, ModelGatewayStatus } from "@getpaseo/protocol/model-gateway";
import type { ArkAgent, ArkConnection } from "@getpaseo/protocol/ark-models";

const bodyStyle = { padding: 16, gap: 12 };
const actionsStyle = { flexDirection: "row", flexWrap: "wrap", gap: 8 } as const;
const syncDefaultStyle = { paddingLeft: 28 } as const;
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
const agentOptions = (["claude", "codex", "traecli", "opencode"] as const).map((value) => ({
  id: value,
  value,
  label: value,
}));
type Run = (action: ModelGatewayAction) => Promise<void>;

function useGatewayController(serverId: string) {
  const supported = useHostFeature(serverId, "modelGateway");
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
      const result = await client.requestModelGateway(action);
      if (!result.result || result.error) throw new Error(result.error ?? "代理操作失败");
      return result.result;
    },
    [client, connected, supported],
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
  return { supported, connected, open, toggle, state, error, busy, run };
}
export function ModelGatewayPanel({ serverId }: { serverId: string }) {
  return <GatewayPanel key={serverId} serverId={serverId} />;
}
function GatewayPanel({ serverId }: { serverId: string }) {
  const control = useGatewayController(serverId);
  const { config } = useDaemonConfig(serverId);
  const providers = useMemo(() => Object.values(config?.arkConnections ?? {}), [config]);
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
              providers={providers}
              state={control.state}
              busy={control.busy}
              run={control.run}
            />
            <GatewayProfile providers={providers} busy={control.busy} run={control.run} />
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
  const profiles = state?.profilePaths ?? (state?.profilePath ? [state.profilePath] : []);
  return (
    <>
      <Text>
        {stage} · {state?.running ? "运行中" : "已停止"}
      </Text>
      <Text>独立目录：{state?.directory ?? "—"}</Text>
      {profiles.map((file) => (
        <Text key={file} selectable>
          启动文件：{file}
        </Text>
      ))}
      {state?.logs ? <Text selectable>{state.logs}</Text> : null}
      {message ? <Text accessibilityRole="alert">{message}</Text> : null}
    </>
  );
}
function GatewayProvider({
  provider,
  checked,
  toggle,
}: {
  provider: ArkConnection;
  checked: boolean;
  toggle: (id: string) => void;
}) {
  const onToggle = useCallback(() => toggle(provider.id), [toggle, provider.id]);
  const label = provider.providerName ?? provider.id;
  return (
    <CheckboxRow checked={checked} onToggle={onToggle} accessibilityLabel={label}>
      <Text>{label}</Text>
    </CheckboxRow>
  );
}
function GatewayAgent({
  agent,
  checked,
  toggle,
}: {
  agent: ArkAgent;
  checked: boolean;
  toggle: (agent: ArkAgent) => void;
}) {
  const onToggle = useCallback(() => toggle(agent), [toggle, agent]);
  return (
    <CheckboxRow checked={checked} onToggle={onToggle} accessibilityLabel={agent}>
      <Text>{agent}</Text>
    </CheckboxRow>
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
  providers,
  state,
  busy,
  run,
}: {
  providers: ArkConnection[];
  state: ModelGatewayStatus | null;
  busy: boolean;
  run: Run;
}) {
  const [port, setPort] = useState("4000");
  const [ids, setIds] = useState<string[]>([]);
  const seeded = useRef(false);
  useEffect(() => {
    if (!state || seeded.current) return;
    seeded.current = true;
    if (state.port) setPort(String(state.port));
    setIds(state.providerIds);
  }, [state]);
  const toggle = useCallback(
    (id: string) =>
      setIds((previous) =>
        previous.includes(id) ? previous.filter((value) => value !== id) : [...previous, id],
      ),
    [],
  );
  const install = useCallback(
    () => void run({ type: "install", port: Number(port), providerIds: ids }),
    [run, port, ids],
  );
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
      <Text>接入代理的模型提供方</Text>
      {providers.map((provider) => (
        <GatewayProvider
          key={provider.id}
          provider={provider}
          checked={ids.includes(provider.id)}
          toggle={toggle}
        />
      ))}
      {!providers.length ? <Text>请先添加兼容 API 模型提供方和模型。</Text> : null}
      <View style={actionsStyle}>
        <Button
          disabled={disabled || !ids.length || !state?.supported || !validPort}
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
function GatewayProfile({
  providers,
  busy,
  run,
}: {
  providers: ArkConnection[];
  busy: boolean;
  run: Run;
}) {
  const [providerId, setProviderId] = useState("");
  const [agents, setAgents] = useState<ArkAgent[]>([]);
  const [makeDefault, setMakeDefault] = useState(false);
  const options = useMemo(
    () => providers.map((p) => ({ id: p.id, value: p.id, label: p.providerName ?? p.id })),
    [providers],
  );
  const providerDisplay = useMemo(
    () => ({ label: options.find((p) => p.value === providerId)?.label ?? "选择提供方" }),
    [options, providerId],
  );
  useEffect(() => {
    if (!agents.includes("claude")) setMakeDefault(false);
  }, [agents]);
  const toggleAgent = useCallback(
    (value: ArkAgent) =>
      setAgents((previous) =>
        previous.includes(value)
          ? previous.filter((agent) => agent !== value)
          : [...previous, value],
      ),
    [],
  );
  const toggle = useCallback(() => setMakeDefault((previous) => !previous), []);
  const generate = useCallback(
    () => void run({ type: "profile", providerId, agents, makeDefault }),
    [run, providerId, agents, makeDefault],
  );
  return (
    <>
      <Field label="独立 Agent 配置的提供方">
        <SelectField
          value={providerId}
          options={options}
          selectedDisplay={providerDisplay}
          onChange={setProviderId}
          title="选择提供方"
          label="选择提供方"
          placeholder="选择提供方"
          emptyText="请先添加提供方"
          field={false}
        />
      </Field>
      <Text>生成独立启动文件的 Agent</Text>
      {agentOptions.map((option) => (
        <Fragment key={option.value}>
          <GatewayAgent
            agent={option.value}
            checked={agents.includes(option.value)}
            toggle={toggleAgent}
          />
          {option.value === "claude" && agents.includes("claude") ? (
            <CheckboxRow
              checked={makeDefault}
              onToggle={toggle}
              accessibilityLabel="同步为 Claude 默认连接"
              style={syncDefaultStyle}
            >
              <Text>同步为 Claude 默认连接（保留原配置备份）</Text>
            </CheckboxRow>
          ) : null}
        </Fragment>
      ))}
      <Button variant="outline" disabled={busy || !providerId || !agents.length} onPress={generate}>
        生成独立启动文件
      </Button>
    </>
  );
}
