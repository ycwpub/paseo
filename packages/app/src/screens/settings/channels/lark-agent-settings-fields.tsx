import { useCallback } from "react";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { buildModeOptions, buildThinkingOptions } from "./lark-agent-options";
import { hasCustomModelCandidates } from "@/model-scenarios/model-scenario-controls";
import {
  ExecutionParameterFields,
  type ExecutionParameterFieldsProps,
} from "@/model-scenarios/execution-parameter-fields";

function withDefault(options: SelectFieldOption<string>[]): SelectFieldOption<string>[] {
  return [
    { id: "default", value: "", label: "默认", description: "使用所选 Provider 的默认设置" },
    ...options.map((option) => ({ ...option, id: `value:${option.id}` })),
  ];
}

function selectedDisplay(options: SelectFieldOption<string>[], value: string | null) {
  const option = options.find((entry) => entry.value === (value ?? ""));
  return (
    option ?? {
      label: value ?? "默认",
      description: "当前选项未在 Provider 列表中，保存时保留原值",
    }
  );
}

function modeHint(bounded: boolean, hasModes: boolean) {
  if (bounded) return "默认沿用机器人权限；可选择相同级别。调整权限请编辑机器人。";
  return hasModes
    ? "默认沿用 Provider 设置；选择后用于新建任务 Agent。"
    : "该提供方未提供可选权限级别。";
}

export function LarkExecutionModeField({
  providerEntry,
  modeId,
  onModeChange,
  disabled = false,
  allowedModeIds,
}: {
  providerEntry: ProviderSnapshotEntry | null;
  modeId: string | null;
  onModeChange: (value: string | null) => void;
  disabled?: boolean;
  allowedModeIds?: readonly string[];
}) {
  const modes = buildModeOptions(providerEntry?.modes ?? []).filter(
    (option) => allowedModeIds === undefined || allowedModeIds.includes(option.value),
  );
  const modeOptions = withDefault(modes);
  const changeMode = useCallback((value: string) => onModeChange(value || null), [onModeChange]);
  return (
    <SelectField
      label="权限级别"
      value={modeId ?? ""}
      selectedDisplay={selectedDisplay(modeOptions, modeId)}
      options={modeOptions}
      onChange={changeMode}
      placeholder="选择权限级别"
      emptyText="该提供方暂无可选权限级别"
      disabled={disabled || (!modes.length && allowedModeIds === undefined)}
      hint={modeHint(allowedModeIds !== undefined, modes.length > 0)}
    />
  );
}

export function LarkAgentSettingsFields({
  providerEntry,
  model,
  modeId,
  thinkingOptionId,
  onModeChange,
  onThinkingChange,
  disabled = false,
  allowedModeIds,
  executionParameters,
}: {
  providerEntry: ProviderSnapshotEntry | null;
  model: string | null;
  modeId: string | null;
  thinkingOptionId: string | null;
  onModeChange: (value: string | null) => void;
  onThinkingChange: (value: string | null) => void;
  disabled?: boolean;
  allowedModeIds?: readonly string[];
  executionParameters?: Omit<ExecutionParameterFieldsProps, "provider" | "model" | "disabled">;
}) {
  const selectedModel = settingsModel(providerEntry, model);
  const thinking = buildThinkingOptions(selectedModel);
  const thinkingOptions = withDefault(thinking);
  if (executionParameters?.scenarioId)
    thinkingOptions[0] = {
      id: "inherit",
      value: "",
      label: "继承场景智能等级",
      description: "使用模型场景的智能等级",
    };
  const changeThinking = useCallback(
    (value: string) => onThinkingChange(value || null),
    [onThinkingChange],
  );
  return (
    <>
      <LarkExecutionModeField
        providerEntry={providerEntry}
        modeId={modeId}
        onModeChange={onModeChange}
        disabled={disabled}
        allowedModeIds={allowedModeIds}
      />
      {!hasCustomModelCandidates(
        executionParameters?.scenarioId,
        executionParameters?.value.models,
      ) ? (
        <SelectField
          label="智能等级"
          value={thinkingOptionId ?? ""}
          selectedDisplay={selectedDisplay(thinkingOptions, thinkingOptionId)}
          options={thinkingOptions}
          onChange={changeThinking}
          placeholder="选择智能等级"
          emptyText="该模型暂无可选思考强度"
          disabled={disabled || !thinking.length}
          hint={thinking.length ? "设置所选模型的思考强度。" : "该模型未提供可选思考强度。"}
        />
      ) : null}
      {executionParameters ? (
        <ExecutionParameterFields
          {...executionParameters}
          provider={providerEntry?.provider ?? null}
          model={model}
          disabled={disabled}
        />
      ) : null}
    </>
  );
}
function settingsModel(providerEntry: ProviderSnapshotEntry | null, model: string | null) {
  if (model) return providerEntry?.models?.find((entry) => entry.id === model) ?? null;
  return providerEntry?.models?.find((entry) => entry.isDefault) ?? null;
}
