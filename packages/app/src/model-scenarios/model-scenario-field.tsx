import { Text } from "react-native";
import { useCallback, useMemo } from "react";
import { SelectField } from "@/components/ui/select-field";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useHostFeature } from "@/runtime/host-features";
import {
  orderedModelCandidates,
  resolveModelScenarioTarget,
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
  const { config } = useDaemonConfig(serverId);
  try {
    const resolved = resolveModelScenarioTarget(target, config?.modelScenarios ?? []);
    return {
      ...modelScenarioParameters(null, resolved),
      locked: Boolean(target.modelScenarioId || target.models?.length),
    };
  } catch {
    return modelScenarioParameters(
      findModelScenario(config?.modelScenarios, target.modelScenarioId),
      target,
    );
  }
}
function findModelScenario(scenarios: readonly ModelScenario[] | undefined, id?: string | null) {
  return scenarios?.find((item) => item.id === id) ?? null;
}
export function OptionalModelScenarioField({
  serverId,
  value,
  disabled,
  onChange,
  models,
}: {
  serverId?: string;
  value?: string | null;
  disabled?: boolean;
  onChange?: (id: string | null) => void;
  models?: readonly ModelCandidate[] | null;
}) {
  const change = useCallback(
    (scene: ModelScenario | null) => onChange?.(scene?.id ?? null),
    [onChange],
  );
  if (!serverId || !onChange) return null;
  return (
    <ModelScenarioField
      serverId={serverId}
      value={value}
      disabled={disabled}
      onChange={change}
      models={models}
    />
  );
}

export function ModelScenarioField({
  serverId,
  value,
  onChange,
  disabled,
  models,
  label = "模型场景",
  testID = "model-scenario-selector",
  excludeScenarioId,
}: {
  serverId: string;
  value?: string | null;
  onChange: (scenario: ModelScenario | null) => void;
  disabled?: boolean;
  models?: readonly ModelCandidate[] | null;
  label?: string;
  testID?: string;
  excludeScenarioId?: string;
}) {
  const { config, isLoading } = useDaemonConfig(serverId);
  const supported = useHostFeature(serverId, "modelScenarios");
  const scenarios = useMemo(() => config?.modelScenarios ?? [], [config?.modelScenarios]);
  const selected = scenarios.find((item) => item.id === value);
  const options = useMemo(
    () => [
      { id: "custom", value: "", label: "自定义参数" },
      ...scenarios
        .filter((item) => item.id !== excludeScenarioId)
        .map((item) => ({
          id: item.id,
          value: item.id,
          label: item.name,
          description: orderedModelCandidates(item)
            .map(
              (candidate) => `${candidate.provider} · ${candidate.model}（${candidate.priority}）`,
            )
            .join(" → "),
        })),
    ],
    [scenarios, excludeScenarioId],
  );
  const display = scenarioOptionDisplay(options, value ?? "", value ?? "自定义参数");
  const change = useCallback(
    (id: string) => onChange(scenarios.find((item) => item.id === id) ?? null),
    [scenarios, onChange],
  );
  if (!supported && !value) return null;
  if (!value && models?.length) return null;
  return (
    <>
      <SelectField
        label={label}
        value={value ?? ""}
        options={options}
        selectedDisplay={display}
        onChange={change}
        disabled={disabled || isLoading || !supported}
        placeholder="选择模型场景"
        emptyText="暂无模型场景"
        hint={
          testID === "model-scenario-selector"
            ? "选择场景后提供方和模型随场景更新；智能等级、速度和计划模式可单独覆盖。"
            : "选择场景后使用场景中的模型和参数；切换为自定义参数后可单独编辑。"
        }
        testID={testID}
      />
      {value ? <ScenarioSummary scenario={selected} /> : null}
    </>
  );
}
function ScenarioSummary({ scenario }: { scenario?: ModelScenario }) {
  if (!scenario) return <Text style={settingsStyles.rowError}>模型场景不存在，请重新选择。</Text>;
  let planLabel = "默认";
  if (scenario.planMode != null) planLabel = scenario.planMode ? "开启" : "关闭";
  const models = orderedModelCandidates(scenario)
    .map(
      (candidate) => `${candidate.provider} · ${candidate.model}（优先级 ${candidate.priority}）`,
    )
    .join(" → ");
  return (
    <Text style={settingsStyles.rowHint}>
      {`场景参数：${models} · 智能等级 ${scenario.thinkingOptionId ?? "默认"} · 速度 ${scenario.speed ?? "默认"} · 计划模式 ${planLabel}。`}
    </Text>
  );
}
