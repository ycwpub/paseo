import { useCallback, useMemo } from "react";
import type { ModelScenarioExecutionParameters } from "@getpaseo/protocol/model-scenarios";
import { ModelCandidatesFields } from "./model-candidates-fields";
import { useModelScenario } from "./model-scenario-field";
import { ModelParameterFields } from "./model-parameter-fields";

export interface ExecutionParameterFieldsProps {
  serverId: string;
  provider: string | null;
  model: string | null;
  cwd?: string | null;
  value: ModelScenarioExecutionParameters;
  thinkingOptionId?: string | null;
  scenarioId?: string | null;
  excludeScenarioId?: string;
  disabled?: boolean;
  onChange: (value: ModelScenarioExecutionParameters) => void;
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
    thinkingOptionId?: string | null;
  };
  onChange: ExecutionParameterFieldsProps["onChange"];
}) {
  const { models, speed, planMode, cwd, modelScenarioId, thinkingOptionId } = target;
  return useMemo(
    () => ({
      serverId,
      cwd,
      scenarioId: modelScenarioId,
      thinkingOptionId,
      value: { models, speed, planMode },
      onChange,
    }),
    [serverId, cwd, modelScenarioId, models, speed, planMode, thinkingOptionId, onChange],
  );
}
export function ExecutionParameterFields(props: ExecutionParameterFieldsProps) {
  return (
    <>
      <ExecutionCandidateFields {...props} />
      {!props.value.models?.length || props.scenarioId ? <ModelParameterFields {...props} /> : null}
    </>
  );
}
function ExecutionCandidateFields(props: ExecutionParameterFieldsProps) {
  const { onChange, value } = props;
  const scene = useModelScenario(props.serverId, props.scenarioId);
  const parameters = useMemo(
    () => ({
      thinkingOptionId: props.thinkingOptionId,
      speed: value.speed,
      planMode: value.planMode,
    }),
    [props.thinkingOptionId, value.speed, value.planMode],
  );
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
      cwd={props.cwd}
      parameters={parameters}
      excludeScenarioId={props.excludeScenarioId}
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
