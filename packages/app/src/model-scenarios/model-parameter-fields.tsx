import { useCallback } from "react";
import { Text } from "react-native";
import type { ModelScenarioExecutionParameters } from "@getpaseo/protocol/model-scenarios";
import { modelScenarioProviderOptions } from "@getpaseo/protocol/model-scenarios";
import type { AgentOptionControl } from "@getpaseo/protocol/agent-types";
import { useFetchQuery } from "@/data/query";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { settingsStyles } from "@/styles/settings";
import { scenarioOptionDisplay } from "./model-scenario-controls";

export function executionParameterChoices(controls: readonly AgentOptionControl[]) {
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
function parameterVisible(
  hideUnsupported: boolean | undefined,
  choices: readonly SelectFieldOption<string>[],
  value: unknown,
) {
  return !hideUnsupported || choices.length > 0 || value != null;
}
function parameterDisabled(
  disabled: boolean | undefined,
  choices: readonly SelectFieldOption<string>[],
  value: unknown,
) {
  return disabled || (!choices.length && value == null);
}
export function ModelParameterFields(props: {
  serverId: string;
  provider: string | null;
  model: string | null;
  cwd?: string | null;
  value: ModelScenarioExecutionParameters;
  scenarioId?: string | null;
  disabled?: boolean;
  onChange: (value: ModelScenarioExecutionParameters) => void;
  testIDPrefix?: string;
  labelPrefix?: string;
  hideUnsupported?: boolean;
}) {
  const client = useHostRuntimeClient(props.serverId);
  const connected = useHostRuntimeIsConnected(props.serverId);
  const request = {
    provider: props.provider ?? "",
    model: props.model ?? undefined,
    cwd: props.cwd || "~",
    providerOptions: modelScenarioProviderOptions({ ...props.value, provider: props.provider }),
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
  const prefix = props.labelPrefix ?? "";
  const testID = props.testIDPrefix ?? "model-parameter";
  return (
    <>
      {parameterVisible(props.hideUnsupported, choices.speed, parameters.speed) ? (
        <SelectField
          label={`${prefix}速度`}
          placeholder="选择速度"
          emptyText="暂无速度选项"
          value={parameters.speed ?? ""}
          options={speedOptions}
          selectedDisplay={scenarioOptionDisplay(speedOptions, parameters.speed ?? "", label)}
          onChange={speed}
          disabled={parameterDisabled(props.disabled, choices.speed, parameters.speed)}
          hint={choices.speed.length ? undefined : "当前提供方或模型未提供速度选项。"}
          testID={`${testID}-speed`}
        />
      ) : null}
      {parameterVisible(props.hideUnsupported, choices.plan, parameters.planMode) ? (
        <SelectField
          label={`${prefix}计划模式`}
          placeholder="选择计划模式"
          emptyText="暂无计划模式选项"
          value={parameters.planMode == null ? "" : String(parameters.planMode)}
          options={planOptions}
          selectedDisplay={scenarioOptionDisplay(
            planOptions,
            parameters.planMode == null ? "" : String(parameters.planMode),
            label,
          )}
          onChange={plan}
          disabled={parameterDisabled(props.disabled, choices.plan, parameters.planMode)}
          hint={choices.plan.length ? undefined : "当前提供方或模型未提供计划模式。"}
          testID={`${testID}-plan`}
        />
      ) : null}
      {query.isError ? (
        <Text style={settingsStyles.rowError}>模型参数加载失败，请检查主机连接后重试。</Text>
      ) : null}
    </>
  );
}
