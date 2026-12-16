import { useCallback, useMemo } from "react";
import type { ModelCandidate } from "@getpaseo/protocol/model-scenarios";
import type { AgentModelDefinition } from "@getpaseo/protocol/agent-types";
import { SelectField } from "@/components/ui/select-field";
import { buildThinkingOptions } from "@/screens/settings/channels/lark-agent-options";
import { ModelParameterFields } from "./model-parameter-fields";
import { scenarioOptionDisplay } from "./model-scenario-controls";

export function ModelCandidateParameters({
  serverId,
  candidate,
  model,
  index,
  cwd,
  disabled,
  onChange,
}: {
  serverId: string;
  candidate: ModelCandidate;
  model: AgentModelDefinition | null;
  index: number;
  cwd?: string | null;
  disabled?: boolean;
  onChange: (patch: Partial<ModelCandidate>) => void;
}) {
  const options = [
    { id: "default", value: "", label: "默认（沿用提供方）" },
    ...buildThinkingOptions(model),
  ];
  const thinking = useCallback(
    (value: string) => onChange({ thinkingOptionId: value || null }),
    [onChange],
  );
  const execution = useCallback(
    (value: Pick<ModelCandidate, "speed" | "planMode">) =>
      onChange({ speed: value.speed, planMode: value.planMode }),
    [onChange],
  );
  const parameters = useMemo(
    () => ({ speed: candidate.speed, planMode: candidate.planMode }),
    [candidate.speed, candidate.planMode],
  );
  return (
    <>
      {options.length > 1 || candidate.thinkingOptionId ? (
        <SelectField
          label={`候选 ${index + 1} 智能等级`}
          value={candidate.thinkingOptionId ?? ""}
          options={options}
          selectedDisplay={scenarioOptionDisplay(
            options,
            candidate.thinkingOptionId ?? "",
            "默认（沿用提供方）",
          )}
          onChange={thinking}
          disabled={disabled || !model}
          placeholder="选择智能等级"
          emptyText="暂无可选智能等级"
          testID={`model-candidate-thinking-${index}`}
        />
      ) : null}
      <ModelParameterFields
        serverId={serverId}
        provider={candidate.provider}
        model={candidate.model}
        cwd={cwd}
        value={parameters}
        onChange={execution}
        disabled={disabled}
        labelPrefix={`候选 ${index + 1} `}
        testIDPrefix={`model-candidate-${index}`}
        hideUnsupported
      />
    </>
  );
}
