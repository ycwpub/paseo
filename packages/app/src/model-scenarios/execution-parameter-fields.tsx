import { useCallback, useMemo } from "react";
import { Text } from "react-native";
import type { ModelScenarioExecutionParameters } from "@getpaseo/protocol/model-scenarios";
import type { AgentOptionControl as OptionControl } from "@getpaseo/protocol/agent-types";
import { modelScenarioProviderOptions } from "@getpaseo/protocol/model-scenarios";
import { useFetchQuery } from "@/data/query";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { SelectField } from "@/components/ui/select-field";
import type { SelectFieldOption } from "@/components/ui/select-field";
import { settingsStyles } from "@/styles/settings";
import { scenarioOptionDisplay } from "./model-scenario-controls";
import { ModelCandidatesFields } from "./model-candidates-fields";
import { useModelScenario } from "./model-scenario-field";

export interface ExecutionParameterFieldsProps {
  serverId: string;
  provider: string | null;
  model: string | null;
  cwd?: string | null;
  value: ModelScenarioExecutionParameters;
  scenarioId?: string | null;
  disabled?: boolean;
  onChange: (value: ModelScenarioExecutionParameters) => void;
}
export function executionParameterChoices(controls: readonly OptionControl[]) {
  const speed = controls.find(
    (control) => control.key === "service_tier" || control.key === "fast_mode",
  );
  let speedChoices: SelectFieldOption<string>[] = [];
  if (speed?.type === "select")
    speedChoices = speed.choices.map((choice) => ({
      id: choice.value,
      value: choice.value,
      label: choice.value === "default" ? "普通" : choice.label,
    }));
  else if (speed)
    speedChoices = [
      { id: "default", value: "default", label: "普通" },
      { id: "fast", value: "fast", label: "快速" },
    ];
  return {
    speed: speedChoices,
    plan: controls.some((control) => control.key === "plan_mode")
      ? [
          { id: "on", value: "true", label: "开启" },
          { id: "off", value: "false", label: "关闭" },
        ]
      : [],
  };
}
export function useExecutionParameterFields({
  serverId,
  target,
  onChange,
}: {
  serverId: string;
  target: ModelScenarioExecutionParameters & {
    cwd?: string | null;
    modelScenarioId?: string | null;
  };
  onChange: ExecutionParameterFieldsProps["onChange"];
}) {
  const { models, speed, planMode, cwd, modelScenarioId } = target;
  return useMemo(
    () => ({
      serverId,
      cwd,
      scenarioId: modelScenarioId,
      value: { models, speed, planMode },
      onChange,
    }),
    [serverId, cwd, modelScenarioId, models, speed, planMode, onChange],
  );
}
export function ExecutionParameterFields(props: ExecutionParameterFieldsProps) {
  const client = useHostRuntimeClient(props.serverId);
  const connected = useHostRuntimeIsConnected(props.serverId);
  const options = modelScenarioProviderOptions({ ...props.value, provider: props.provider });
  const request = {
    provider: props.provider ?? "",
    model: props.model ?? undefined,
    cwd: props.cwd || "~",
    providerOptions: options,
  };
  const query = useFetchQuery({
    queryKey: ["modelScenarioExecutionControls", props.serverId, request],
    dataShape: "value",
    enabled: Boolean(client && connected && props.provider && props.model),
    retry: false,
    staleTimeMs: 5 * 60 * 1000,
    queryFn: async () => {
      if (!client) throw new Error("主机未连接");
      const response = await client.listProviderControls(request);
      if (response.error) throw new Error(response.error);
      return response.controls ?? [];
    },
  });
  const choices = executionParameterChoices(query.data ?? []);
  const label = props.scenarioId ? "继承场景" : "默认（沿用提供方）";
  const empty = { id: "inherit", value: "", label };
  const speedOptions = [empty, ...choices.speed];
  const planOptions = [empty, ...choices.plan];
  const { onChange, value: parameters } = props;
  const speed = useCallback(
    (value: string) => onChange({ ...parameters, speed: value || null }),
    [onChange, parameters],
  );
  const plan = useCallback(
    (value: string) =>
      onChange({ ...parameters, planMode: value === "" ? null : value === "true" }),
    [onChange, parameters],
  );
  return (
    <>
      <ExecutionCandidateFields {...props} />
      <SelectField
        label="速度"
        placeholder="选择速度"
        emptyText="暂无速度选项"
        value={props.value.speed ?? ""}
        options={speedOptions}
        selectedDisplay={scenarioOptionDisplay(speedOptions, props.value.speed ?? "", label)}
        onChange={speed}
        disabled={props.disabled || (!choices.speed.length && props.value.speed == null)}
        hint={choices.speed.length ? "设置任务处理速度。" : "当前提供方或模型未提供速度选项。"}
        testID="model-parameter-speed"
      />
      <SelectField
        label="计划模式"
        placeholder="选择计划模式"
        emptyText="暂无计划模式选项"
        value={props.value.planMode == null ? "" : String(props.value.planMode)}
        options={planOptions}
        selectedDisplay={scenarioOptionDisplay(
          planOptions,
          props.value.planMode == null ? "" : String(props.value.planMode),
          label,
        )}
        onChange={plan}
        disabled={props.disabled || (!choices.plan.length && props.value.planMode == null)}
        hint={choices.plan.length ? "开启后先规划任务。" : "当前提供方或模型未提供计划模式。"}
        testID="model-parameter-plan"
      />
      {query.isError ? (
        <Text style={settingsStyles.rowError}>模型参数加载失败，请检查主机连接后重试。</Text>
      ) : null}
    </>
  );
}
function ExecutionCandidateFields(props: ExecutionParameterFieldsProps) {
  const { onChange, value } = props;
  const scene = useModelScenario(props.serverId, props.scenarioId);
  const change = useCallback(
    (models: ModelScenarioExecutionParameters["models"]) =>
      onChange({ ...value, models: models ? [...models] : null }),
    [onChange, value],
  );
  return (
    <ModelCandidatesFields
      serverId={props.serverId}
      models={props.scenarioId ? scene?.models : value.models}
      provider={props.provider}
      model={props.model}
      disabled={props.disabled}
      inherited={Boolean(props.scenarioId)}
      onChange={change}
    />
  );
}
export function OptionalExecutionParameterFields({
  serverId,
  parameters,
  provider,
  model,
  scenarioId,
  disabled,
}: {
  serverId?: string;
  parameters?: Omit<
    ExecutionParameterFieldsProps,
    "serverId" | "provider" | "model" | "scenarioId"
  >;
  provider: string | null;
  model: string | null;
  scenarioId?: string | null;
  disabled?: boolean;
}) {
  if (!serverId || !parameters) return null;
  return (
    <ExecutionParameterFields
      {...parameters}
      serverId={serverId}
      provider={provider}
      model={model}
      scenarioId={scenarioId}
      disabled={disabled}
    />
  );
}
