import { Text } from "react-native";
import { useCallback, useMemo } from "react";
import { SelectField } from "@/components/ui/select-field";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useHostFeature } from "@/runtime/host-features";
import {
  orderedModelCandidates,
  type ModelScenario,
  type ModelCandidate,
} from "@getpaseo/protocol/model-scenarios";
import { settingsStyles } from "@/styles/settings";
import { modelScenarioParameters, scenarioOptionDisplay } from "./model-scenario-controls";
export type { ModelScenario } from "@getpaseo/protocol/model-scenarios";

export function useModelScenario(serverId: string, id?: string | null) {
  const { config } = useDaemonConfig(serverId);
  return config?.modelScenarios?.find((item) => item.id === id) ?? null;
}
export function useModelScenarioParameters(
  serverId: string,
  target: {
    provider: string | null;
    model: string | null;
    modelScenarioId?: string | null;
    models?: readonly ModelCandidate[] | null;
  },
) {
  return modelScenarioParameters(useModelScenario(serverId, target.modelScenarioId), target);
}
export function OptionalModelScenarioField({
  serverId,
  value,
  disabled,
  onChange,
}: {
  serverId?: string;
  value?: string | null;
  disabled?: boolean;
  onChange?: (id: string | null) => void;
}) {
  const change = useCallback(
    (scene: ModelScenario | null) => onChange?.(scene?.id ?? null),
    [onChange],
  );
  if (!serverId || !onChange) return null;
  return (
    <ModelScenarioField serverId={serverId} value={value} disabled={disabled} onChange={change} />
  );
}

export function ModelScenarioField({
  serverId,
  value,
  onChange,
  disabled,
}: {
  serverId: string;
  value?: string | null;
  onChange: (scenario: ModelScenario | null) => void;
  disabled?: boolean;
}) {
  const { config, isLoading } = useDaemonConfig(serverId);
  const supported = useHostFeature(serverId, "modelScenarios");
  const scenarios = useMemo(() => config?.modelScenarios ?? [], [config?.modelScenarios]);
  const selected = scenarios.find((item) => item.id === value);
  let planLabel = "默认";
  if (selected?.planMode != null) planLabel = selected.planMode ? "开启" : "关闭";
  const options = useMemo(
    () => [
      { id: "custom", value: "", label: "自定义参数" },
      ...scenarios.map((item) => ({
        id: item.id,
        value: item.id,
        label: item.name,
        description: orderedModelCandidates(item)
          .map((candidate) => `${candidate.provider} · ${candidate.model}（${candidate.priority}）`)
          .join(" → "),
      })),
    ],
    [scenarios],
  );
  const display = scenarioOptionDisplay(options, value ?? "", value ?? "自定义参数");
  const change = useCallback(
    (id: string) => onChange(scenarios.find((item) => item.id === id) ?? null),
    [scenarios, onChange],
  );
  if (!supported && !value) return null;
  return (
    <>
      <SelectField
        label="模型场景"
        value={value ?? ""}
        options={options}
        selectedDisplay={display}
        onChange={change}
        disabled={disabled || isLoading || !supported}
        placeholder="选择模型场景"
        emptyText="暂无模型场景"
        hint="选择场景后提供方和模型随场景更新；智能等级、速度和计划模式可单独覆盖。"
        testID="model-scenario-selector"
      />
      {value ? (
        <Text style={selected ? settingsStyles.rowHint : settingsStyles.rowError}>
          {selected
            ? `场景参数：${orderedModelCandidates(selected)
                .map(
                  (candidate) =>
                    `${candidate.provider} · ${candidate.model}（优先级 ${candidate.priority}）`,
                )
                .join(
                  " → ",
                )} · 智能等级 ${selected.thinkingOptionId ?? "默认"} · 速度 ${selected.speed ?? "默认"} · 计划模式 ${planLabel}。参数可选择继承场景。`
            : "模型场景不存在，请重新选择。"}
        </Text>
      ) : null}
    </>
  );
}
