/* oxlint-disable complexity -- ModelReviewFields coordinates enable switch, scenario/provider/model selection and review parameters for one draft. */
/* oxlint-disable react-perf/jsx-no-new-object-as-prop -- Review draft objects are bound to the current field value. */
import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import {
  DEFAULT_MODEL_REVIEW_MAX_ROUNDS,
  DEFAULT_MODEL_REVIEW_MODE,
  type ModelReviewConfig,
  type ModelReviewMode,
} from "@getpaseo/protocol/model-review";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import {
  buildModelOptions,
  buildProviderOptions,
  buildThinkingOptions,
} from "@/screens/settings/channels/lark-agent-options";
import { settingsStyles } from "@/styles/settings";
import { scenarioOptionDisplay } from "./model-scenario-controls";

const CUSTOM_REVIEW_SCENARIO = "";
const reviewFieldsStyle = { gap: 12 };
const REVIEW_MODE_OPTIONS: SelectFieldOption<string>[] = [
  {
    id: "0",
    value: "0",
    label: "异会话同模型",
    description: "独立会话使用主模型同款模型审核，无需配置审核模型",
  },
  {
    id: "1",
    value: "1",
    label: "同会话异模型",
    description: "在主模型会话内临时切换审核模型，需与主模型同一提供方",
  },
  {
    id: "2",
    value: "2",
    label: "异会话异模型",
    description: "独立会话使用单独配置的审核模型",
  },
];

export interface ModelReviewFieldsProps {
  serverId: string;
  value?: ModelReviewConfig | null;
  onChange: (value: ModelReviewConfig | undefined) => void;
  disabled?: boolean;
  excludeScenarioId?: string;
  testIDPrefix?: string;
}

export function ModelReviewFields({
  serverId,
  value,
  onChange,
  disabled = false,
  excludeScenarioId,
  testIDPrefix = "model-review",
}: ModelReviewFieldsProps) {
  const { config } = useDaemonConfig(serverId);
  const providers = useProvidersSnapshot(serverId);
  const scenarios = useMemo(
    () => (config?.modelScenarios ?? []).filter((scenario) => scenario.id !== excludeScenarioId),
    [config?.modelScenarios, excludeScenarioId],
  );
  const enabled = Boolean(value) && value?.enabled !== false;
  const mode = value?.mode ?? DEFAULT_MODEL_REVIEW_MODE;
  const requiresReviewerModel = mode !== 0;
  const scenarioId = value?.modelScenarioId ?? "";
  const useScenario = Boolean(scenarioId);
  const provider = providers.entries?.find((entry) => entry.provider === value?.provider);
  const model = provider?.models?.find((item) => item.id === value?.model);
  const providerOptions = useMemo(
    () => buildProviderOptions(providers.entries ?? []),
    [providers.entries],
  );
  const modelOptions = useMemo(() => buildModelOptions(provider?.models ?? []), [provider?.models]);
  const thinkingOptions = useMemo(
    () => [{ id: "default", value: "", label: "默认" }, ...buildThinkingOptions(model ?? null)],
    [model],
  );
  const scenarioOptions = useMemo<SelectFieldOption<string>[]>(
    () => [
      {
        id: "custom",
        value: CUSTOM_REVIEW_SCENARIO,
        label: "自定义模型",
        description: "直接选择审核模型的提供方和模型",
      },
      ...scenarios.map((scenario) => ({
        id: `scenario:${scenario.id}`,
        value: scenario.id,
        label: scenario.name,
        description: `${scenario.provider} · ${scenario.model}`,
      })),
    ],
    [scenarios],
  );

  const toggleEnabled = useCallback(
    (next: boolean) => {
      if (!next) {
        onChange(value ? { ...value, enabled: false } : undefined);
        return;
      }
      const base = value ?? {};
      onChange({
        ...base,
        enabled: true,
        mode: base.mode ?? DEFAULT_MODEL_REVIEW_MODE,
        maxRounds: base.maxRounds ?? DEFAULT_MODEL_REVIEW_MAX_ROUNDS,
      });
    },
    [onChange, value],
  );
  const changeMode = useCallback(
    (next: string) => {
      if (!value) return;
      const parsed = Number(next);
      if (parsed !== 0 && parsed !== 1 && parsed !== 2) return;
      onChange({ ...value, mode: parsed as ModelReviewMode });
    },
    [onChange, value],
  );
  const changeScenario = useCallback(
    (nextScenarioId: string) => {
      if (!value) return;
      if (!nextScenarioId) {
        onChange({
          ...value,
          modelScenarioId: null,
          provider: value.provider ?? "",
          model: value.model ?? "",
        });
        return;
      }
      onChange({
        ...value,
        modelScenarioId: nextScenarioId,
        provider: undefined,
        model: undefined,
        thinkingOptionId: undefined,
      });
    },
    [onChange, value],
  );
  const changeProvider = useCallback(
    (nextProvider: string) => {
      if (!value) return;
      onChange({
        ...value,
        provider: nextProvider,
        model: "",
        thinkingOptionId: null,
      });
    },
    [onChange, value],
  );
  const changeModel = useCallback(
    (nextModel: string) => {
      if (!value) return;
      onChange({ ...value, model: nextModel, thinkingOptionId: null });
    },
    [onChange, value],
  );
  const changeThinking = useCallback(
    (nextThinking: string) => {
      if (!value) return;
      onChange({ ...value, thinkingOptionId: nextThinking || null });
    },
    [onChange, value],
  );
  const changeMaxRounds = useCallback(
    (text: string) => {
      if (!value) return;
      const parsed = Number.parseInt(text.trim(), 10);
      onChange({ ...value, maxRounds: Number.isFinite(parsed) ? parsed : undefined });
    },
    [onChange, value],
  );
  const changePrompt = useCallback(
    (text: string) => {
      if (!value) return;
      onChange({ ...value, prompt: text.trim() ? text : undefined });
    },
    [onChange, value],
  );

  const scenarioDisplay = scenarioOptionDisplay(
    scenarioOptions,
    scenarioId || CUSTOM_REVIEW_SCENARIO,
    "选择审核模型场景",
  );
  const providerDisplay = scenarioOptionDisplay(
    providerOptions,
    value?.provider ?? "",
    "选择提供方",
  );
  const modelDisplay = scenarioOptionDisplay(modelOptions, value?.model ?? "", "选择模型");
  const thinkingDisplay = scenarioOptionDisplay(
    thinkingOptions,
    value?.thinkingOptionId ?? "",
    "默认",
  );

  return (
    <View testID={`${testIDPrefix}-section`}>
      <Field
        label="审核模型"
        hint="原模型完成任务后由审核模型审核结果；未通过时把审查建议发回原模型继续处理，通过后生成最终答案。"
      >
        <Switch
          value={enabled}
          onValueChange={toggleEnabled}
          disabled={disabled}
          accessibilityLabel="启用审核模型"
          testID={`${testIDPrefix}-enabled`}
        />
      </Field>
      {enabled && value ? (
        <View style={reviewFieldsStyle}>
          <SelectField
            label="审核模式"
            value={String(mode)}
            options={REVIEW_MODE_OPTIONS}
            selectedDisplay={scenarioOptionDisplay(
              REVIEW_MODE_OPTIONS,
              String(mode),
              "选择审核模式",
            )}
            onChange={changeMode}
            disabled={disabled}
            placeholder="选择审核模式"
            emptyText="暂无审核模式"
            testID={`${testIDPrefix}-mode`}
          />
          {requiresReviewerModel ? (
            <>
              <SelectField
                label="审核模型场景"
                value={scenarioId || CUSTOM_REVIEW_SCENARIO}
                options={scenarioOptions}
                selectedDisplay={scenarioDisplay}
                onChange={changeScenario}
                disabled={disabled}
                placeholder="选择审核模型场景"
                emptyText="暂无模型场景"
                testID={`${testIDPrefix}-scenario`}
              />
              {!useScenario ? (
                <>
                  <SelectField
                    label="审核模型提供方"
                    value={value.provider ?? ""}
                    options={providerOptions}
                    selectedDisplay={providerDisplay}
                    onChange={changeProvider}
                    disabled={disabled}
                    placeholder="选择提供方"
                    emptyText="暂无可用提供方"
                    testID={`${testIDPrefix}-provider`}
                  />
                  <SelectField
                    label="审核模型"
                    value={value.model ?? ""}
                    options={modelOptions}
                    selectedDisplay={modelDisplay}
                    onChange={changeModel}
                    disabled={disabled || !value.provider}
                    placeholder="选择模型"
                    emptyText="暂无可用模型"
                    testID={`${testIDPrefix}-model`}
                  />
                  <SelectField
                    label="审核模型智能等级"
                    value={value.thinkingOptionId ?? ""}
                    options={thinkingOptions}
                    selectedDisplay={thinkingDisplay}
                    onChange={changeThinking}
                    disabled={disabled || !model}
                    placeholder="选择智能等级"
                    emptyText="暂无可选智能等级"
                    testID={`${testIDPrefix}-thinking`}
                  />
                </>
              ) : null}
            </>
          ) : (
            <Text style={settingsStyles.rowHint}>
              模式 0 无需配置审核模型，审核时使用主模型同款模型和参数。
            </Text>
          )}
          <Field
            label="最大审核次数"
            hint="原模型结果未通过审核时的最多审核轮数（1-10），达到上限后直接返回最新结果。"
          >
            <FormTextInput
              key={`${testIDPrefix}-max-rounds`}
              initialValue={String(value.maxRounds ?? DEFAULT_MODEL_REVIEW_MAX_ROUNDS)}
              onChangeText={changeMaxRounds}
              editable={!disabled}
              keyboardType="numeric"
              testID={`${testIDPrefix}-max-rounds`}
              accessibilityLabel="最大审核次数"
            />
          </Field>
          <Field label="审核提示词（可选）" hint="追加给审核模型的额外审核要求。">
            <FormTextInput
              key={`${testIDPrefix}-prompt`}
              initialValue={value.prompt ?? ""}
              onChangeText={changePrompt}
              editable={!disabled}
              testID={`${testIDPrefix}-prompt`}
              accessibilityLabel="审核提示词"
            />
          </Field>
          {providers.error ? <Text style={settingsStyles.rowError}>{providers.error}</Text> : null}
          {requiresReviewerModel && !useScenario && !value.provider ? (
            <Text style={settingsStyles.rowHint}>请选择审核模型场景或提供方和模型。</Text>
          ) : null}
          {mode === 1 ? (
            <Text style={settingsStyles.rowHint}>
              同会话审核会临时切换主会话模型，要求审核模型与主模型使用同一提供方；不同提供方时将跳过审核。
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
