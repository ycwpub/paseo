import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { randomUUID } from "expo-crypto";
import { SettingsCard, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField } from "@/components/ui/select-field";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useHostFeature } from "@/runtime/host-features";
import {
  ModelScenarioSchema,
  ModelScenariosSchema,
  resolveModelScenarioTarget,
  orderedModelCandidates,
  type ModelScenario,
} from "@getpaseo/protocol/model-scenarios";
import {
  buildProviderOptions,
  buildModelOptions,
  buildThinkingOptions,
} from "@/screens/settings/channels/lark-agent-options";
import { settingsStyles } from "@/styles/settings";
import { ModelScenarioReferences } from "./model-scenario-references";
import {
  hasCustomModelCandidates,
  scenarioOptionDisplay,
  modelScenarioParameters,
} from "./model-scenario-controls";
import {
  ExecutionParameterFields,
  useExecutionParameterFields,
} from "./execution-parameter-fields";
import { ModelReviewFields } from "./model-review-fields";
import type { ModelReviewConfig } from "@getpaseo/protocol/model-review";

const formStyle = { padding: 16, gap: 12 };

function assertReviewScenarioExists(
  review: ModelReviewConfig | undefined,
  scenarios: readonly ModelScenario[],
) {
  if (!review || review.enabled === false || (review.mode ?? 2) === 0 || !review.modelScenarioId)
    return;
  if (!scenarios.some((item) => item.id === review.modelScenarioId))
    throw new Error("审核模型场景不存在");
}

interface EditorProps {
  serverId: string;
  scenarioId?: string;
  onDone: () => void;
}
export function ModelScenarioEditor(props: EditorProps) {
  const { config, isLoading } = useDaemonConfig(props.serverId);
  const supported = useHostFeature(props.serverId, "modelScenarios");
  if (!supported) return <Text style={settingsStyles.rowError}>升级主机后可使用模型场景。</Text>;
  if (isLoading || !config) return <Text style={settingsStyles.rowHint}>加载中…</Text>;
  const scenario = config.modelScenarios?.find((item) => item.id === props.scenarioId);
  if (props.scenarioId && !scenario)
    return <Text style={settingsStyles.rowError}>模型场景不存在。</Text>;
  return (
    <ScenarioEditorForm
      key={`${props.serverId}:${props.scenarioId ?? "new"}`}
      {...props}
      initial={scenario}
    />
  );
}
function ScenarioEditorForm({
  serverId,
  scenarioId,
  onDone,
  initial,
}: EditorProps & { initial?: ModelScenario }) {
  const { config, patchConfig } = useDaemonConfig(serverId);
  const providers = useProvidersSnapshot(serverId);
  const [form, setForm] = useState<ModelScenario>(
    () =>
      initial ?? { id: randomUUID(), name: "", provider: "", model: "", thinkingOptionId: null },
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { provider: effectiveProvider, model: effectiveModel } = modelScenarioParameters(
    null,
    form,
  );
  const provider = providers.entries?.find((item) => item.provider === effectiveProvider);
  const model = provider?.models?.find((item) => item.id === effectiveModel);
  const providerOptions = useMemo(
    () => buildProviderOptions(providers.entries ?? []),
    [providers.entries],
  );
  const modelOptions = useMemo(() => buildModelOptions(provider?.models ?? []), [provider?.models]);
  const thinkingOptions = useMemo(
    () => [{ id: "default", value: "", label: "默认" }, ...buildThinkingOptions(model ?? null)],
    [model],
  );
  const providerDisplay = scenarioOptionDisplay(providerOptions, effectiveProvider, "选择提供方");
  const modelDisplay = scenarioOptionDisplay(modelOptions, effectiveModel, "选择模型");
  const thinkingDisplay = scenarioOptionDisplay(
    thinkingOptions,
    form.thinkingOptionId ?? "",
    "默认",
  );
  const changeName = useCallback(
    (name: string) => setForm((current) => ({ ...current, name })),
    [],
  );
  const changeProvider = useCallback(
    (nextProvider: string) =>
      setForm((current) =>
        current.provider === nextProvider
          ? current
          : {
              ...current,
              provider: nextProvider,
              model: "",
              thinkingOptionId: null,
              speed: null,
              planMode: null,
            },
      ),
    [],
  );
  const changeModel = useCallback(
    (nextModel: string) =>
      setForm((current) =>
        current.model === nextModel
          ? current
          : { ...current, model: nextModel, thinkingOptionId: null, speed: null, planMode: null },
      ),
    [],
  );
  const changeThinking = useCallback(
    (value: string) => setForm((current) => ({ ...current, thinkingOptionId: value || null })),
    [],
  );
  const changeExecution = useCallback(
    (value: Pick<ModelScenario, "speed" | "planMode">) =>
      setForm((current) => ({ ...current, ...value })),
    [],
  );
  const changeReview = useCallback(
    (review: ModelReviewConfig | undefined) => setForm((current) => ({ ...current, review })),
    [],
  );
  const executionParameters = useExecutionParameterFields({
    serverId,
    target: form,
    onChange: changeExecution,
  });
  const save = useCallback(async () => {
    if (busy || !config) return;
    setBusy(true);
    setError(null);
    try {
      const primary = orderedModelCandidates(
        resolveModelScenarioTarget(form, config.modelScenarios ?? []),
      )[0];
      const value = ModelScenarioSchema.parse({
        ...form,
        ...(primary ? { provider: primary.provider, model: primary.model } : {}),
      });
      if (!form.models?.length && (!provider || !model))
        throw new Error("请选择有效的提供方和模型");
      if (
        !value.models?.length &&
        value.thinkingOptionId &&
        !thinkingOptions.some((item) => item.value === value.thinkingOptionId)
      )
        throw new Error("请选择当前模型支持的智能等级");
      const scenarios = config.modelScenarios ?? [];
      if (scenarioId && !scenarios.some((item) => item.id === scenarioId))
        throw new Error("模型场景已删除");
      assertReviewScenarioExists(value.review, scenarios);
      await patchConfig({
        modelScenarios: ModelScenariosSchema.parse(
          scenarioId
            ? scenarios.map((item) => (item.id === scenarioId ? value : item))
            : [...scenarios, value],
        ),
      });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }, [busy, config, form, model, onDone, patchConfig, provider, scenarioId, thinkingOptions]);
  return (
    <>
      <SettingsSection
        title="模型场景参数"
        info="修改场景后，所有关联任务在下一次执行或重试时使用新参数。任务可覆盖智能等级、速度和计划模式。"
        testID="model-scenario-editor"
      >
        <SettingsCard>
          <View style={formStyle}>
            <Field label="场景名称">
              <FormTextInput
                initialValue={form.name}
                onChangeText={changeName}
                editable={!busy}
                testID="model-scenario-name"
              />
            </Field>
            {!hasCustomModelCandidates(null, form.models) ? (
              <>
                <SelectField
                  label="Provider"
                  value={effectiveProvider}
                  options={providerOptions}
                  selectedDisplay={providerDisplay}
                  onChange={changeProvider}
                  disabled={busy || Boolean(form.models?.length)}
                  placeholder="选择提供方"
                  emptyText="暂无可用提供方"
                  testID="model-scenario-provider"
                />
                <SelectField
                  label="模型"
                  value={effectiveModel}
                  options={modelOptions}
                  selectedDisplay={modelDisplay}
                  onChange={changeModel}
                  disabled={busy || !form.provider || Boolean(form.models?.length)}
                  placeholder="选择模型"
                  emptyText="暂无可用模型"
                  testID="model-scenario-model"
                />
                <SelectField
                  label="智能等级"
                  value={form.thinkingOptionId ?? ""}
                  options={thinkingOptions}
                  selectedDisplay={thinkingDisplay}
                  onChange={changeThinking}
                  disabled={busy || !model}
                  placeholder="选择智能等级"
                  emptyText="暂无可选智能等级"
                  testID="model-scenario-thinking"
                />
              </>
            ) : null}
            <ExecutionParameterFields
              {...executionParameters}
              provider={effectiveProvider}
              model={effectiveModel}
              disabled={busy}
              excludeScenarioId={form.id}
            />
            <ModelReviewFields
              serverId={serverId}
              value={form.review}
              onChange={changeReview}
              disabled={busy}
              excludeScenarioId={form.id}
            />
            {error || providers.error ? (
              <Text style={settingsStyles.rowError}>{error ?? providers.error}</Text>
            ) : null}
            <Button
              onPress={save}
              disabled={busy || providers.isLoading}
              testID="model-scenario-save"
            >
              {busy ? "保存中…" : "保存"}
            </Button>
          </View>
        </SettingsCard>
      </SettingsSection>
      {scenarioId ? <ModelScenarioReferences serverId={serverId} scenarioId={scenarioId} /> : null}
    </>
  );
}
