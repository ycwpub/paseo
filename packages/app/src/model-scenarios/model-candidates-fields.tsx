import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { modelCandidateTarget, type ModelCandidate } from "@getpaseo/protocol/model-scenarios";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField } from "@/components/ui/select-field";
import {
  buildProviderOptions,
  buildModelOptions,
} from "@/screens/settings/channels/lark-agent-options";
import { settingsStyles } from "@/styles/settings";
import { scenarioOptionDisplay } from "./model-scenario-controls";
import {
  ModelScenarioField,
  useModelScenarioParameters,
  type ModelScenario,
} from "./model-scenario-field";
import { ModelCandidateParameters } from "./model-candidate-parameters";

const layout = { gap: 12, padding: 12 };
const conflictLayout = { gap: 8 };
function candidateRows(models: readonly ModelCandidate[]) {
  const occurrences = new Map<string, number>();
  return models.map((candidate, index) => {
    const pair = JSON.stringify([candidate.modelScenarioId, candidate.provider, candidate.model]);
    const ordinal = occurrences.get(pair) ?? 0;
    occurrences.set(pair, ordinal + 1);
    return { id: `${pair}:${ordinal}`, candidate, index };
  });
}
export function ModelCandidatesFields({
  serverId,
  models,
  provider,
  model,
  disabled,
  inherited,
  onChange,
  parameters,
  cwd,
  excludeScenarioId,
}: {
  serverId: string;
  models?: readonly ModelCandidate[] | null;
  provider: string | null;
  model: string | null;
  disabled?: boolean;
  inherited?: boolean;
  onChange: (models: ModelCandidate[] | null) => void;
  parameters?: Pick<ModelCandidate, "thinkingOptionId" | "speed" | "planMode">;
  cwd?: string | null;
  excludeScenarioId?: string;
}) {
  const snapshot = useProvidersSnapshot(serverId);
  const providers = buildProviderOptions(snapshot.entries ?? []);
  const candidateParameters = useMemo(() => ({ provider, ...parameters }), [provider, parameters]);
  const currentModels = useMemo(() => models ?? [], [models]);
  // All candidates must share one provider. The anchor is the parent target
  // provider when known, otherwise the first concrete candidate's provider.
  const concreteProviders = currentModels.map((candidate) => candidate.provider).filter(Boolean);
  const anchorProvider = provider || concreteProviders[0] || "";
  const mixedProviders = new Set(concreteProviders).size > 1;
  const providerLocked = !inherited && !mixedProviders && Boolean(anchorProvider);
  const enable = useCallback(
    () =>
      onChange([{ provider: provider ?? "", model: model ?? "", priority: 100, ...parameters }]),
    [provider, model, parameters, onChange],
  );
  const add = useCallback(
    () =>
      onChange([
        ...currentModels,
        {
          provider: anchorProvider,
          model: "",
          priority: Math.min(
            1_000_000,
            Math.max(100, ...currentModels.map((candidate) => candidate.priority + 1)),
          ),
          ...parameters,
        },
      ]),
    [currentModels, anchorProvider, parameters, onChange],
  );
  const changeProviderForAll = useCallback(
    (nextProvider: string) =>
      onChange(
        currentModels.map((candidate) =>
          candidate.modelScenarioId
            ? candidate
            : {
                ...candidate,
                provider: nextProvider,
                model: "",
                thinkingOptionId: null,
                speed: null,
                planMode: null,
              },
        ),
      ),
    [currentModels, onChange],
  );
  // Legacy mixed-provider lists: drop concrete rows outside the primary
  // provider while keeping scenario-reference rows intact.
  const convergeToPrimaryProvider = useCallback(() => {
    const ordered = [...currentModels].sort((a, b) => a.priority - b.priority);
    const primary = ordered.find((candidate) => candidate.provider)?.provider ?? anchorProvider;
    if (!primary) return;
    onChange(
      ordered.filter((candidate) => candidate.modelScenarioId || candidate.provider === primary),
    );
  }, [currentModels, anchorProvider, onChange]);
  if (!models?.length)
    return inherited ? null : (
      <Button
        variant="secondary"
        onPress={enable}
        disabled={disabled || !provider || !model}
        testID="model-candidates-enable"
      >
        配置模型优先级
      </Button>
    );
  return (
    <View style={layout} testID="model-candidates">
      <Text style={settingsStyles.rowHint}>
        仅支持同一 Provider
        下的多个模型候选：优先级数值越小越优先，同优先级按列表顺序；模型不可用时在同 Provider
        内自动降级，探测恢复后在下一次执行切回。跨 Provider 切换成本过高，不再作为候选。
      </Text>
      {!inherited ? (
        <SelectField
          label="统一 Provider"
          value={anchorProvider}
          options={providers}
          selectedDisplay={scenarioOptionDisplay(providers, anchorProvider, "选择提供方")}
          onChange={changeProviderForAll}
          disabled={disabled}
          placeholder="选择提供方"
          emptyText="暂无可用提供方"
          testID="model-candidates-provider"
        />
      ) : null}
      {!inherited && mixedProviders ? (
        <View style={conflictLayout} testID="model-candidates-provider-conflict">
          <Text style={settingsStyles.rowError}>
            检测到多个候选来自不同 Provider。候选必须属于同一 Provider；运行时只会保留最高优先级
            Provider 的候选，其余将被忽略。
          </Text>
          <Button
            variant="secondary"
            onPress={convergeToPrimaryProvider}
            disabled={disabled}
            testID="model-candidates-converge"
          >
            收敛到最高优先级 Provider
          </Button>
        </View>
      ) : null}
      {candidateRows(models).map((row) => (
        <CandidateRow
          key={row.id}
          candidate={row.candidate}
          index={row.index}
          entries={snapshot.entries ?? []}
          disabled={disabled || inherited}
          models={models}
          onChange={onChange}
          serverId={serverId}
          inherited={inherited}
          providerLocked={providerLocked}
          parameters={candidateParameters}
          cwd={cwd}
          excludeScenarioId={excludeScenarioId}
        />
      ))}
      {!inherited ? (
        <Button
          variant="secondary"
          onPress={add}
          disabled={disabled || models.length >= 20}
          testID="model-candidates-add"
        >
          添加候选模型
        </Button>
      ) : null}
      {inherited ? (
        <Text style={settingsStyles.rowHint}>候选模型和优先级继承场景，请到模型场景中修改。</Text>
      ) : null}
    </View>
  );
}
function CandidateRow({
  candidate,
  index,
  entries,
  disabled,
  models,
  onChange,
  serverId,
  inherited,
  providerLocked,
  parameters,
  cwd,
  excludeScenarioId,
}: {
  candidate: ModelCandidate;
  index: number;
  entries: ReturnType<typeof useProvidersSnapshot>["entries"];
  disabled?: boolean;
  models: readonly ModelCandidate[];
  onChange: (models: ModelCandidate[]) => void;
  serverId: string;
  inherited?: boolean;
  providerLocked?: boolean;
  parameters: Pick<ModelCandidate, "thinkingOptionId" | "speed" | "planMode"> & {
    provider: string | null;
  };
  cwd?: string | null;
  excludeScenarioId?: string;
}) {
  const update = useCallback(
    (patch: Partial<ModelCandidate>) =>
      onChange(models.map((item, position) => (position === index ? { ...item, ...patch } : item))),
    [models, index, onChange],
  );
  const effective = useModelScenarioParameters(serverId, candidate);
  const changeScenario = useCallback(
    (scene: ModelScenario | null) =>
      update({
        modelScenarioId: scene?.id ?? null,
        provider: effective.provider,
        model: effective.model,
        thinkingOptionId: null,
        speed: null,
        planMode: null,
      }),
    [update, effective.provider, effective.model],
  );
  const provider = useCallback(
    (value: string) =>
      update({ provider: value, model: "", thinkingOptionId: null, speed: null, planMode: null }),
    [update],
  );
  const model = useCallback(
    (value: string) =>
      update({ model: value, thinkingOptionId: null, speed: null, planMode: null }),
    [update],
  );
  const priority = useCallback(
    (value: string) => update({ priority: value.trim() ? Number(value) : Number.NaN }),
    [update],
  );
  const remove = useCallback(
    () => onChange(models.filter((_, position) => position !== index)),
    [models, index, onChange],
  );
  const providers = buildProviderOptions(entries ?? []);
  const modelOptions = buildModelOptions(
    entries?.find((entry) => entry.provider === candidate.provider)?.models ?? [],
  );
  return (
    <View style={layout} testID={`model-candidate-${index}`}>
      {!inherited ? (
        <ModelScenarioField
          serverId={serverId}
          value={candidate.modelScenarioId}
          onChange={changeScenario}
          disabled={disabled}
          label={`候选 ${index + 1} 模型场景`}
          testID={`model-candidate-scene-${index}`}
          excludeScenarioId={excludeScenarioId}
        />
      ) : null}
      {!candidate.modelScenarioId || inherited ? (
        <>
          <SelectField
            label={`候选 ${index + 1} Provider`}
            value={candidate.provider}
            options={providers}
            selectedDisplay={scenarioOptionDisplay(providers, candidate.provider, "选择提供方")}
            onChange={provider}
            disabled={disabled || providerLocked}
            placeholder="选择提供方"
            emptyText="暂无可用提供方"
          />
          <SelectField
            label={`候选 ${index + 1} 模型`}
            value={candidate.model}
            options={modelOptions}
            selectedDisplay={scenarioOptionDisplay(modelOptions, candidate.model, "选择模型")}
            onChange={model}
            disabled={disabled || !candidate.provider}
            placeholder="选择模型"
            emptyText="暂无可用模型"
          />
          {!inherited ? (
            <ModelCandidateParameters
              serverId={serverId}
              candidate={modelCandidateTarget(parameters, candidate)}
              model={
                entries
                  ?.find((entry) => entry.provider === candidate.provider)
                  ?.models?.find((item) => item.id === candidate.model) ?? null
              }
              index={index}
              cwd={cwd}
              disabled={disabled}
              onChange={update}
            />
          ) : null}
        </>
      ) : null}
      <Field label={`候选 ${index + 1} 优先级`}>
        <FormTextInput
          initialValue={String(candidate.priority)}
          onChangeText={priority}
          editable={!disabled}
          keyboardType="numeric"
          testID={`model-candidate-priority-${index}`}
        />
      </Field>
      <Button
        variant="secondary"
        onPress={remove}
        disabled={disabled || models.length <= 1}
        testID={`model-candidate-remove-${index}`}
      >
        删除候选 {index + 1}
      </Button>
    </View>
  );
}
