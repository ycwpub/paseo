import { useCallback, useMemo, useState } from "react";
import type { AgentModelDefinition } from "@getpaseo/protocol/agent-types";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField } from "@/components/ui/select-field";
import { buildModelOptions } from "./lark-agent-options";

export function LarkUserModelField({
  models,
  model,
  loading,
  onChange,
}: {
  models: readonly AgentModelDefinition[];
  model: string | null;
  loading: boolean;
  onChange: (model: string | null) => void;
}) {
  const [editingCustom, setEditingCustom] = useState(false);
  const options = useMemo(
    () => [
      { id: "default", value: "default", label: "默认", description: "使用提供方默认模型" },
      ...buildModelOptions(models).map((option) => ({
        id: option.id,
        value: `model:${option.value}`,
        label: option.label,
        description: option.description,
      })),
      { id: "custom", value: "custom", label: "自定义模型" },
    ],
    [models],
  );
  const selected = models.find((entry) => entry.id === model);
  const modelValue = model ? `model:${model}` : "default";
  const value = editingCustom ? "custom" : modelValue;
  const display = useMemo(
    () => options.find((option) => option.value === value) ?? { label: model ?? "默认" },
    [options, value, model],
  );
  const select = useCallback(
    (next: string) => {
      setEditingCustom(next === "custom");
      if (next !== "custom") onChange(next === "default" ? null : next.slice(6));
    },
    [onChange],
  );
  const changeCustom = useCallback((next: string) => onChange(next || null), [onChange]);
  return (
    <>
      <SelectField
        label="模型"
        value={value}
        selectedDisplay={display}
        options={options}
        onChange={select}
        loading={loading}
        searchable
        placeholder="选择模型"
        emptyText="暂无可用模型"
      />
      {editingCustom || (model && !selected && !loading) ? (
        <Field label="自定义模型 ID" hint="填写提供方支持的模型 ID；留空使用默认模型。">
          <FormTextInput
            accessibilityLabel="自定义模型 ID"
            value={model ?? ""}
            onChangeText={changeCustom}
          />
        </Field>
      ) : null}
    </>
  );
}
