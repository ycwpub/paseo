import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { router } from "expo-router";
import { Text, View } from "react-native";
import { SettingsSection, SettingsCard, SettingsRow } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { buildModelGatewaySettingsRoute } from "@/utils/host-feature-routes";
import type {
  ModelGatewayAction,
  ModelGatewayDiagnosticCheck,
  ModelGatewayFailureStage,
  ModelGatewayStatus,
} from "@getpaseo/protocol/model-gateway";
import { copyToClipboard } from "@/utils/copy-to-clipboard";
import { openModelGatewayForm, type ModelGatewayFormState } from "./model-gateway-form";

const bodyStyle = { padding: 16, gap: 12 };
const modelStyle = { gap: 4 };
const actionsStyle = {
  flexDirection: "row",
  flexWrap: "wrap",
  gap: 8,
} as const;
const stages = {
  absent: "未安装",
  python: "准备 Python 环境",
  litellm: "安装 LiteLLM",
  configuration: "生成独立配置",
  autostart: "注册登录自启",
  ready: "安装完成",
  failed: "安装失败",
};
const actionLabels = {
  start: "启动",
  stop: "停止",
  restart: "重启",
  test: "测试",
  logs: "日志",
};
const actionTypes = ["start", "stop", "restart", "test", "logs"] as const;
const failureStages: Record<ModelGatewayFailureStage, string> = {
  python: "Python 环境",
  venv: "Python 虚拟环境",
  pip: "pip 依赖安装",
  litellm: "LiteLLM 验证",
  configuration: "代理配置",
  unit: "登录自启服务",
  start: "服务启动",
  health: "健康检查",
  rollback: "失败恢复",
};
const checkStatusLabels = {
  pass: "通过",
  warn: "警告",
  fail: "失败",
} as const;
const pipOperationLabels = {
  reuse: "复用",
  create: "随 venv 创建",
  bootstrap: "自动引导",
  unavailable: "不可用",
} as const;
const protocolLabels = {
  responses: "Responses",
  messages: "Anthropic Messages",
  chat_completions: "Chat Completions",
};
type GatewayForm = ReturnType<typeof openModelGatewayForm>;
type Run = GatewayForm["run"];

function useGatewayController(serverId: string) {
  const supported = useHostFeature(serverId, "modelGateway");
  const routing = useHostFeature(serverId, "modelGatewayRouting");
  const installPaths = useHostFeature(serverId, "modelGatewayInstallPaths");
  const diagnostics = useHostFeature(serverId, "modelGatewayDiagnostics");
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const request = useCallback(
    async (action: ModelGatewayAction) => {
      if (!client || !connected || !supported) throw new Error("主机未连接或需升级");
      const result = await client.requestModelGateway(action);
      if (!result.result || result.error) throw new Error(result.error ?? "代理操作失败");
      return result.result;
    },
    [client, connected, supported],
  );
  const canManage = supported && connected;
  const canInstall = routing && installPaths && canManage;
  const [form] = useState(() => openModelGatewayForm({ request, canManage, canInstall }));
  const state = useSyncExternalStore(form.subscribe, form.getState, form.getState);
  useEffect(() => {
    form.applyConnection({ request, canManage, canInstall });
  }, [form, request, canManage, canInstall]);
  useEffect(() => () => form.close(), [form]);
  useEffect(() => {
    if (!canManage) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      await form.poll();
      if (active) timer = setTimeout(tick, 2000);
    };
    void tick();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [canManage, form, request]);
  return { form, state, canInstall, diagnostics };
}
function overviewStatus(supported: boolean, state: ModelGatewayFormState): string {
  if (!supported) return "当前主机需要升级才能管理模型协议转换代理。";
  if (state.status) {
    return `${stages[state.status.stage]} · ${state.status.running ? "运行中" : "已停止"}`;
  }
  return state.error ?? "读取状态…";
}

export function ModelGatewayPanel({ serverId }: { serverId: string }) {
  return <GatewayPanel key={serverId} serverId={serverId} />;
}
function GatewayPanel({ serverId }: { serverId: string }) {
  const supported = useHostFeature(serverId, "modelGateway");
  const connected = useHostRuntimeIsConnected(serverId);
  const { state } = useGatewayController(serverId);
  const open = useCallback(() => {
    router.push(buildModelGatewaySettingsRoute(serverId));
  }, [serverId]);
  if (!connected && state.status === null) return null;
  const status = overviewStatus(supported, state);
  return (
    <SettingsSection title="模型协议转换代理" testID="model-gateway-panel">
      <SettingsCard>
        <SettingsRow
          label="独立 LiteLLM 模型协议转换代理"
          hint="转换不同模型协议；关闭或卸载 Paseo 后仍可运行。"
        >
          <Button variant="outline" onPress={open}>
            管理代理
          </Button>
        </SettingsRow>
        <Text testID="model-gateway-overview-status">状态：{status}</Text>
      </SettingsCard>
    </SettingsSection>
  );
}
export function ModelGatewayManagement({ serverId }: { serverId: string }) {
  const supported = useHostFeature(serverId, "modelGateway");
  const connected = useHostRuntimeIsConnected(serverId);
  const { form, state, canInstall, diagnostics } = useGatewayController(serverId);
  if (!supported) {
    return (
      <View style={bodyStyle}>
        <Text accessibilityRole="alert">当前主机需要升级才能管理模型协议转换代理。</Text>
      </View>
    );
  }
  if (!connected) {
    return (
      <View style={bodyStyle}>
        <Text accessibilityRole="alert">主机未连接，请连接后管理模型协议转换代理。</Text>
      </View>
    );
  }
  return (
    <View style={bodyStyle}>
      <GatewayStatus state={state.status} error={state.error} />
      <GatewayChecks checks={state.checks} />
      <Text>
        模型协议转换已整合进模型聚合透明代理：新配置请在聚合代理的转发目标中选择上游协议。
        此处保留独立 LiteLLM 安装与旧配置兼容；本机安装支持 macOS 与 Linux，优先复用本机 Python 与
        LiteLLM，不满足最低版本时才下载对应版本，登录后自动启动。
      </Text>
      <GatewayInstall form={form} state={state} canInstall={canInstall} diagnostics={diagnostics} />
    </View>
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
  const diagnostics = state?.diagnostics;
  const copyDiagnostics = useCallback(() => {
    if (diagnostics) void copyToClipboard(diagnostics).catch(() => {});
  }, [diagnostics]);
  return (
    <>
      <Text>
        {stage} · {state?.running ? "运行中" : "已停止"}
      </Text>
      <Text>独立目录：{state?.directory ?? "—"}</Text>
      <GatewayModels state={state} />
      {state?.logs ? <Text selectable>{state.logs}</Text> : null}
      {state?.errorStage ? <Text>失败阶段：{failureStages[state.errorStage]}</Text> : null}
      {message ? <Text accessibilityRole="alert">{message}</Text> : null}
      {diagnostics ? (
        <>
          <Text selectable testID="model-gateway-diagnostics">
            {diagnostics}
          </Text>
          <Button
            variant="outline"
            onPress={copyDiagnostics}
            testID="model-gateway-copy-diagnostics"
          >
            复制诊断信息
          </Button>
        </>
      ) : null}
    </>
  );
}
function GatewayChecks({ checks }: { checks: ModelGatewayDiagnosticCheck[] | null }) {
  if (!checks) return null;
  return (
    <View style={modelStyle} testID="model-gateway-diagnostics-checks">
      <Text>环境诊断</Text>
      {checks.map((check) => (
        <View key={check.id} style={modelStyle}>
          <Text>
            {check.label} · {checkStatusLabels[check.status]}
          </Text>
          <Text selectable>{check.message}</Text>
        </View>
      ))}
    </View>
  );
}
function GatewayModels({ state }: { state: ModelGatewayStatus | null }) {
  if (!state) return <Text>已接入模型：读取中…</Text>;
  if (state.modelsError)
    return (
      <>
        <Text>已接入模型：读取失败</Text>
        <Text accessibilityRole="alert">{state.modelsError}</Text>
      </>
    );
  if (!state.models) {
    const count = state.routeCount ?? (state.stage === "absent" ? "尚未安装" : "未知");
    return (
      <>
        <Text>已接入模型：{count}</Text>
        {state.stage !== "absent" ? <Text>当前主机未提供模型详情，升级主机后可查看。</Text> : null}
      </>
    );
  }
  return (
    <>
      <Text>已接入模型：{state.models.length}</Text>
      {state.models.map((model) => (
        <View key={model.alias} style={modelStyle}>
          <Text selectable>代理模型名：{model.alias}</Text>
          <Text selectable>上游模型 ID：{model.model}</Text>
          <Text selectable>上游地址：{model.baseUrl}</Text>
          <Text>上游协议：{protocolLabels[model.wireApi]}</Text>
        </View>
      ))}
      {state.models.length === 0 ? (
        <Text>尚未接入模型，请在模型的 Agent 配置中选择本机代理并接入。</Text>
      ) : null}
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
function canRunGatewayDiagnosis(
  diagnostics: boolean,
  canInstall: boolean,
  state: ModelGatewayFormState,
): boolean {
  if (!diagnostics || !canInstall || state.disabled || state.portError) return false;
  return state.status?.supported !== false;
}
function gatewayActionDisabled(
  type: (typeof actionTypes)[number],
  state: ModelGatewayFormState,
): boolean {
  if (state.disabled || !state.status?.port || state.status.supported === false) return true;
  const running = state.status.running;
  if (type === "start") return running;
  if (type === "logs") return false;
  return !running;
}
function GatewayInstall({
  form,
  state,
  canInstall,
  diagnostics,
}: {
  form: GatewayForm;
  state: ModelGatewayFormState;
  canInstall: boolean;
  diagnostics: boolean;
}) {
  const editDisabled = state.disabled && state.busy !== "inspect";
  const canDiagnose = canRunGatewayDiagnosis(diagnostics, canInstall, state);
  return (
    <>
      <Field label="本地端口" error={state.portError ?? undefined}>
        <FormTextInput
          value={state.port}
          onChangeText={form.setPort}
          editable={!editDisabled}
          keyboardType="numeric"
          testID="model-gateway-port"
        />
      </Field>
      {canInstall ? (
        <>
          {pathFields.map(({ component, label }) => (
            <GatewayPath
              key={component}
              form={form}
              state={state}
              component={component}
              label={label}
              disabled={editDisabled}
            />
          ))}
          <Text>
            已填入当前生效路径；留空使用目标主机默认路径，支持 ~/，检查环境不会下载或安装。
          </Text>
          {state.installation ? <GatewayPlan installation={state.installation} /> : null}
        </>
      ) : null}
      <Text>安装通用代理服务后，请在提供方 → 模型 → Agent 中选择本机代理并接入模型。</Text>
      {!canInstall ? <Text>升级主机后可安装或更新通用模型代理；现有服务仍可管理。</Text> : null}
      <View style={actionsStyle}>
        {canInstall ? (
          <Button disabled={!state.canCheck} onPress={form.check} testID="model-gateway-check">
            {state.busy === "inspect" ? "检查中…" : "检查环境"}
          </Button>
        ) : null}
        {diagnostics && canInstall ? (
          <Button
            variant="outline"
            disabled={!canDiagnose}
            onPress={form.diagnose}
            testID="model-gateway-diagnose"
          >
            {state.busy === "diagnose" ? "诊断中…" : "诊断"}
          </Button>
        ) : null}
        {state.installation || !canInstall ? (
          <Button
            disabled={!state.canConfirm}
            onPress={form.confirm}
            testID="model-gateway-install"
          >
            {state.busy === "install" ? "安装中…" : "确认安装 / 更新"}
          </Button>
        ) : null}
        {state.installation || state.busy === "inspect" ? (
          <Button variant="outline" disabled={editDisabled} onPress={form.cancel}>
            取消
          </Button>
        ) : null}
        {actionTypes.map((type) => (
          <GatewayAction
            key={type}
            type={type}
            disabled={gatewayActionDisabled(type, state)}
            run={form.run}
          />
        ))}
      </View>
    </>
  );
}
const pathFields = [
  { component: "python", label: "Python 路径" },
  { component: "venv", label: "venv 路径" },
  { component: "litellm", label: "LiteLLM 路径" },
] as const;
function GatewayPath({
  form,
  state,
  component,
  label,
  disabled,
}: {
  form: GatewayForm;
  state: ModelGatewayFormState;
  component: (typeof pathFields)[number]["component"];
  label: string;
  disabled: boolean;
}) {
  const change = useCallback((value: string) => form.setPath(component, value), [form, component]);
  return (
    <Field label={label}>
      <FormTextInput
        value={state.paths[component]}
        onChangeText={change}
        editable={!disabled}
        monospace
        autoCapitalize="none"
        autoCorrect={false}
        testID={`model-gateway-${component}`}
      />
    </Field>
  );
}
const componentLabels = {
  python: "Python",
  venv: "venv",
  litellm: "LiteLLM",
  installer: "安装工具 / 依赖",
};
const operationLabels = {
  reuse: "复用",
  download: "下载",
  create: "创建",
  install: "安装",
  upgrade: "升级",
};
function GatewayPlan({
  installation,
}: {
  installation: NonNullable<ModelGatewayStatus["installation"]>;
}) {
  return (
    <View style={modelStyle} testID="model-gateway-plan">
      <Text>安装计划</Text>
      {pathFields.map(({ component, label }) => (
        <Text selectable key={component}>
          最终{label}：{installation.paths[component]}
        </Text>
      ))}
      {installation.pythonVersion ? <Text>Python 版本：{installation.pythonVersion}</Text> : null}
      {installation.pip ? (
        <View style={modelStyle}>
          <Text>
            pip · {pipOperationLabels[installation.pip.operation]}
            {installation.pip.version ? ` · ${installation.pip.version}` : ""}
          </Text>
          {installation.pip.error ? (
            <Text accessibilityRole="alert">{installation.pip.error}</Text>
          ) : null}
        </View>
      ) : null}
      {installation.items.map((item) => (
        <View
          key={`${item.component}:${item.operation}:${item.path}:${item.version}`}
          style={modelStyle}
        >
          <Text>
            {componentLabels[item.component]} · {operationLabels[item.operation]}
            {item.version ? ` · ${item.version}` : ""}
          </Text>
          <Text selectable>{item.path}</Text>
          {item.error ? <Text accessibilityRole="alert">{item.error}</Text> : null}
        </View>
      ))}
    </View>
  );
}
