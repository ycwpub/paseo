/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- Model rows and parameter fields bind actions and values to the current entry draft. */
/* oxlint-disable complexity -- EntryEditor coordinates scenario, provider, model and parameter controls for the active draft. */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type { ModelReviewConfig } from "@getpaseo/protocol/model-review";
import type { ModelScenario } from "@getpaseo/protocol/model-scenarios";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import {
  buildModelOptions,
  buildProviderOptions,
  buildThinkingOptions,
} from "@/screens/settings/channels/lark-agent-options";
import { formatThinkingOptionLabel } from "@/agent-controls/labels";
import { settingsStyles } from "@/styles/settings";
import { ModelParameterFields } from "./model-parameter-fields";
import { ModelReviewFields } from "./model-review-fields";
import { scenarioOptionDisplay } from "./model-scenario-controls";
import {
  MODEL_CONFIG_CUSTOM_SCENARIO,
  MODEL_CONFIG_DEFAULT_PRIORITY,
  MODEL_CONFIG_MAX_MODELS,
  convergeModelConfigEntries,
  findModelScenario,
  modelConfigEntryProviders,
  modelConfigEntries,
  modelConfigPatch,
  modelConfigSignature,
  modelScenarioPrimaryModel,
  parseModelConfigPriority,
  resolvedModelConfigEntry,
  validateModelConfigEntry,
  type ModelConfigEntry,
  type ModelConfigPatch,
  type ModelConfigValue,
} from "./model-config-value";

const SCENARIO_UNSET = "";
const CUSTOM_MODEL_SENTINEL = "__custom_model__";
const EMPTY_ENTRIES: readonly ProviderSnapshotEntry[] = [];
const EMPTY_SCENARIOS: readonly ModelScenario[] = [];

function planModeDraftValue(value: boolean | null): "" | "true" | "false" {
  if (value == null) return "";
  return value ? "true" : "false";
}

interface EntryDraft {
  token: number;
  index: number | null;
  scenario: string;
  provider: string;
  model: string;
  customModel: boolean;
  priority: string;
  thinkingOptionId: string;
  speed: string;
  planMode: "" | "true" | "false";
  error: string | null;
}

export interface ModelConfigBoxProps {
  serverId: string;
  value: ModelConfigValue;
  onChange: (patch: ModelConfigPatch) => void;
  disabled?: boolean;
  cwd?: string | null;
  excludeScenarioId?: string;
  testID?: string;
  allowCustomModel?: boolean;
  entries?: readonly ProviderSnapshotEntry[];
  review?: ModelReviewConfig | null;
  onReviewChange?: (review: ModelReviewConfig | undefined) => void;
}

function entryFromDraft(draft: EntryDraft, scenarios: readonly ModelScenario[]): ModelConfigEntry {
  const scenario = draft.scenario;
  let provider = draft.provider;
  let model = draft.model;
  if (scenario && scenario !== MODEL_CONFIG_CUSTOM_SCENARIO) {
    const primary = modelScenarioPrimaryModel(scenarios, scenario);
    provider = primary.provider;
    model = primary.model;
  }
  return {
    scenario,
    provider,
    model,
    priority: Number(draft.priority),
    thinkingOptionId: draft.thinkingOptionId || null,
    speed: draft.speed || null,
    planMode: draft.planMode === "" ? null : draft.planMode === "true",
  };
}

function draftFromEntry(entry: ModelConfigEntry, index: number | null, token: number): EntryDraft {
  return {
    token,
    index,
    scenario: entry.scenario,
    provider: entry.provider,
    model: entry.model,
    customModel: false,
    priority: String(entry.priority),
    thinkingOptionId: entry.thinkingOptionId ?? "",
    speed: entry.speed ?? "",
    planMode: planModeDraftValue(entry.planMode),
    error: null,
  };
}

function nextEntryPriority(entries: readonly ModelConfigEntry[]): number {
  return Math.min(
    1_000_000,
    Math.max(MODEL_CONFIG_DEFAULT_PRIORITY, ...entries.map((entry) => entry.priority + 1)),
  );
}

function newDraft(token: number, priority: number = MODEL_CONFIG_DEFAULT_PRIORITY): EntryDraft {
  return {
    token,
    index: null,
    scenario: SCENARIO_UNSET,
    provider: "",
    model: "",
    customModel: false,
    priority: String(priority),
    thinkingOptionId: "",
    speed: "",
    planMode: "",
    error: null,
  };
}

function planModeText(value: boolean | null, fallback: string): string {
  if (value == null) return fallback;
  return value ? "开启" : "关闭";
}

function speedText(value: string | null, fallback: string): string {
  if (!value) return fallback;
  return value === "default" ? "普通" : value;
}

function providerLabel(entries: readonly ProviderSnapshotEntry[], provider: string): string {
  return entries.find((entry) => entry.provider === provider)?.label?.trim() || provider;
}

function modelLabel(entries: readonly ProviderSnapshotEntry[], provider: string, model: string) {
  const modelEntry = entries
    .find((entry) => entry.provider === provider)
    ?.models?.find((item) => item.id === model);
  return modelEntry?.label?.trim() || model;
}

function thinkingText(
  entries: readonly ProviderSnapshotEntry[],
  provider: string,
  model: string,
  thinkingOptionId: string | null,
  fallback: string,
): string {
  if (!thinkingOptionId) return fallback;
  const modelEntry = entries
    .find((entry) => entry.provider === provider)
    ?.models?.find((item) => item.id === model);
  const option = modelEntry?.thinkingOptions?.find((item) => item.id === thinkingOptionId);
  return option ? formatThinkingOptionLabel(option) : thinkingOptionId;
}

function scenarioModelSummary(
  scenario: ModelScenario,
  entries: readonly ProviderSnapshotEntry[],
): string {
  const candidates = scenario.models?.length
    ? [...scenario.models].sort((a, b) => a.priority - b.priority)
    : [{ provider: scenario.provider, model: scenario.model, priority: 100 }];
  return candidates
    .map(
      (candidate) =>
        `${providerLabel(entries, candidate.provider)} · ${modelLabel(entries, candidate.provider, candidate.model)}（${candidate.priority}）`,
    )
    .join(" → ");
}

function entryTitle(
  entry: ModelConfigEntry,
  scenarios: readonly ModelScenario[],
  entries: readonly ProviderSnapshotEntry[],
): string {
  if (entry.scenario !== MODEL_CONFIG_CUSTOM_SCENARIO) {
    const scenario = findModelScenario(scenarios, entry.scenario);
    return `模型场景：${scenario?.name ?? entry.scenario}`;
  }
  const resolved = resolvedModelConfigEntry(entry, scenarios);
  const provider = resolved.provider ? providerLabel(entries, resolved.provider) : "未选择提供方";
  const model = resolved.model
    ? modelLabel(entries, resolved.provider, resolved.model)
    : "未选择模型";
  return `${provider} · ${model}`;
}

function entryDescription(
  entry: ModelConfigEntry,
  scenarios: readonly ModelScenario[],
  entries: readonly ProviderSnapshotEntry[],
): string[] {
  const resolved = resolvedModelConfigEntry(entry, scenarios);
  if (entry.scenario !== MODEL_CONFIG_CUSTOM_SCENARIO) {
    const scenario = findModelScenario(scenarios, entry.scenario);
    const lines: string[] = [];
    if (scenario) lines.push(`场景模型：${scenarioModelSummary(scenario, entries)}`);
    lines.push(
      `覆盖参数：智能等级 ${thinkingText(entries, resolved.provider, resolved.model, entry.thinkingOptionId, "继承场景")} · 速度 ${speedText(entry.speed, "继承场景")} · 计划模式 ${planModeText(entry.planMode, "继承场景")} · 优先级 ${entry.priority}`,
    );
    return lines;
  }
  return [
    `优先级 ${entry.priority} · 智能等级 ${thinkingText(entries, resolved.provider, resolved.model, entry.thinkingOptionId, "默认")} · 速度 ${speedText(entry.speed, "默认")} · 计划模式 ${planModeText(entry.planMode, "默认")}`,
  ];
}

export function ModelConfigBox({
  serverId,
  value,
  onChange,
  disabled = false,
  cwd,
  excludeScenarioId,
  testID = "model-config-box",
  allowCustomModel = false,
  entries: entriesOverride,
  review,
  onReviewChange,
}: ModelConfigBoxProps) {
  const { config } = useDaemonConfig(serverId);
  const providers = useProvidersSnapshot(serverId, { cwd: cwd ?? null });
  const entries = entriesOverride ?? providers.entries ?? EMPTY_ENTRIES;
  const scenarios = useMemo(
    () => config?.modelScenarios ?? EMPTY_SCENARIOS,
    [config?.modelScenarios],
  );
  const configEntries = useMemo(() => modelConfigEntries(value), [value]);
  const signature = useMemo(() => modelConfigSignature(configEntries), [configEntries]);
  const [draft, setDraft] = useState<EntryDraft | null>(null);
  const [tokenSeed, setTokenSeed] = useState(0);

  useEffect(() => {
    setDraft(null);
  }, [signature]);

  const updateDraft = useCallback((patch: Partial<EntryDraft>) => {
    setDraft((current) =>
      current
        ? {
            ...current,
            ...patch,
            error: "error" in patch ? (patch.error ?? null) : null,
          }
        : current,
    );
  }, []);

  const startAdd = useCallback(() => {
    setTokenSeed((seed) => seed + 1);
    setDraft(newDraft(tokenSeed + 1, nextEntryPriority(configEntries)));
  }, [configEntries, tokenSeed]);

  const startEdit = useCallback(
    (entry: ModelConfigEntry, index: number) => {
      setTokenSeed((seed) => seed + 1);
      setDraft(draftFromEntry(entry, index, tokenSeed + 1));
    },
    [tokenSeed],
  );

  const cancelDraft = useCallback(() => setDraft(null), []);

  const removeEntry = useCallback(
    (index: number) => {
      const next = configEntries.filter((_, position) => position !== index);
      onChange(modelConfigPatch(next, scenarios));
    },
    [configEntries, onChange, scenarios],
  );

  const conflictProviders = useMemo(
    () => modelConfigEntryProviders(configEntries, scenarios),
    [configEntries, scenarios],
  );
  const hasProviderConflict = conflictProviders.length > 1;
  const convergeEntries = useCallback(() => {
    const next = convergeModelConfigEntries(configEntries, scenarios);
    onChange(modelConfigPatch(next, scenarios));
  }, [configEntries, onChange, scenarios]);

  const saveDraft = useCallback(() => {
    if (!draft) return;
    if (!draft.scenario) {
      updateDraft({ error: "请选择模型场景" });
      return;
    }
    const priority = parseModelConfigPriority(draft.priority);
    if (priority.error) {
      updateDraft({ error: priority.error });
      return;
    }
    const candidate = entryFromDraft({ ...draft, priority: String(priority.value) }, scenarios);
    const nextLength = draft.index == null ? configEntries.length + 1 : configEntries.length;
    const error = validateModelConfigEntry(configEntries, candidate, {
      index: draft.index,
      scenarios,
      allowDefaultModel: nextLength === 1,
    });
    if (error) {
      updateDraft({ error });
      return;
    }
    const next =
      draft.index == null
        ? [...configEntries, candidate]
        : configEntries.map((entry, position) => (position === draft.index ? candidate : entry));
    if (next.length > MODEL_CONFIG_MAX_MODELS) {
      updateDraft({ error: `最多添加 ${MODEL_CONFIG_MAX_MODELS} 个模型` });
      return;
    }
    onChange(modelConfigPatch(next, scenarios));
    setDraft(null);
  }, [configEntries, draft, onChange, scenarios, updateDraft]);

  const editingIndex = draft?.index ?? null;
  const scenarioOptions = useMemo<SelectFieldOption<string>[]>(() => {
    const options: SelectFieldOption<string>[] = [
      {
        id: "custom",
        value: MODEL_CONFIG_CUSTOM_SCENARIO,
        label: "自定义模型",
        description: "直接选择模型提供方和模型",
      },
      ...scenarios
        .filter((scenario) => scenario.id !== excludeScenarioId)
        .map((scenario) => ({
          id: `scenario:${scenario.id}`,
          value: scenario.id,
          label: scenario.name,
          description: scenarioModelSummary(scenario, entries),
        })),
    ];
    const selectedScenario = draft?.scenario;
    if (
      selectedScenario &&
      selectedScenario !== MODEL_CONFIG_CUSTOM_SCENARIO &&
      !scenarios.some((scenario) => scenario.id === selectedScenario) &&
      selectedScenario !== excludeScenarioId
    ) {
      options.push({
        id: `missing:${selectedScenario}`,
        value: selectedScenario,
        label: `${selectedScenario}（不存在）`,
        description: "模型场景不存在，请重新选择",
      });
    }
    return options;
  }, [draft?.scenario, entries, excludeScenarioId, scenarios]);

  return (
    <View style={styles.box} testID={testID}>
      <View style={styles.header}>
        <Text style={styles.title}>模型配置</Text>
        <Text style={styles.hint}>
          按优先级依次尝试模型；优先级数值越小越优先，相同优先级按列表顺序。候选需属于同一
          Provider。
        </Text>
      </View>
      {hasProviderConflict ? (
        <View style={styles.conflict} testID="model-config-provider-conflict">
          <Text style={settingsStyles.rowError}>
            候选跨越多个 Provider（{conflictProviders.join("、")}）。跨 Provider
            切换成本过高，运行时只会保留最高优先级 Provider 的候选，建议收敛到同一 Provider。
          </Text>
          <Button
            size="sm"
            variant="secondary"
            onPress={convergeEntries}
            disabled={disabled || Boolean(draft)}
            testID="model-config-converge"
          >
            收敛到最高优先级 Provider
          </Button>
        </View>
      ) : null}
      {configEntries.length === 0 && !draft ? (
        <Text style={styles.empty} testID={`${testID}-empty`}>
          尚未添加模型
        </Text>
      ) : null}
      {configEntries.map((entry, index) => (
        <View
          key={`${entry.scenario}:${entry.provider}:${entry.model}:${entry.priority}:${entry.thinkingOptionId ?? ""}:${entry.speed ?? ""}:${entry.planMode ?? ""}`}
          style={[styles.entry, index > 0 && styles.entryBorder]}
          testID={`model-config-entry-${index}`}
        >
          {editingIndex === index && draft ? (
            <EntryEditor
              draft={draft}
              serverId={serverId}
              cwd={cwd}
              scenarios={scenarios}
              entries={entries}
              scenarioOptions={scenarioOptions}
              disabled={disabled}
              allowCustomModel={allowCustomModel}
              onChange={updateDraft}
              onSave={saveDraft}
              onCancel={cancelDraft}
            />
          ) : (
            <View style={styles.entryRow}>
              <View style={styles.entryContent}>
                <Text style={styles.entryTitle} testID={`model-config-entry-title-${index}`}>
                  {entryTitle(entry, scenarios, entries)}
                </Text>
                {entryDescription(entry, scenarios, entries).map((line, lineIndex) => (
                  <Text
                    key={line}
                    style={styles.entryHint}
                    testID={lineIndex === 0 ? `model-config-entry-description-${index}` : undefined}
                  >
                    {line}
                  </Text>
                ))}
              </View>
              <View style={styles.entryActions}>
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() => startEdit(entry, index)}
                  disabled={disabled || Boolean(draft)}
                  testID={`model-config-edit-${index}`}
                >
                  编辑
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() => removeEntry(index)}
                  disabled={disabled || Boolean(draft)}
                  testID={`model-config-remove-${index}`}
                >
                  删除
                </Button>
              </View>
            </View>
          )}
        </View>
      ))}
      {draft && draft.index == null ? (
        <View
          style={[styles.entry, configEntries.length > 0 && styles.entryBorder]}
          testID="model-config-new-entry"
        >
          <EntryEditor
            draft={draft}
            serverId={serverId}
            cwd={cwd}
            scenarios={scenarios}
            entries={entries}
            scenarioOptions={scenarioOptions}
            disabled={disabled}
            allowCustomModel={allowCustomModel}
            onChange={updateDraft}
            onSave={saveDraft}
            onCancel={cancelDraft}
          />
        </View>
      ) : null}
      {!draft ? (
        <View style={styles.footer}>
          <Button
            variant="secondary"
            onPress={startAdd}
            disabled={disabled || configEntries.length >= MODEL_CONFIG_MAX_MODELS}
            testID="model-config-add"
          >
            添加模型
          </Button>
          {configEntries.length >= MODEL_CONFIG_MAX_MODELS ? (
            <Text style={styles.hint}>最多添加 {MODEL_CONFIG_MAX_MODELS} 个模型</Text>
          ) : null}
        </View>
      ) : null}
      {onReviewChange ? (
        <View style={styles.review} testID={`${testID}-review`}>
          <ModelReviewFields
            serverId={serverId}
            value={review}
            onChange={onReviewChange}
            disabled={disabled}
            excludeScenarioId={excludeScenarioId}
          />
        </View>
      ) : null}
    </View>
  );
}

function EntryEditor({
  draft,
  serverId,
  cwd,
  scenarios,
  entries,
  scenarioOptions,
  disabled,
  allowCustomModel,
  onChange,
  onSave,
  onCancel,
}: {
  draft: EntryDraft;
  serverId: string;
  cwd?: string | null;
  scenarios: readonly ModelScenario[];
  entries: readonly ProviderSnapshotEntry[];
  scenarioOptions: SelectFieldOption<string>[];
  disabled?: boolean;
  allowCustomModel?: boolean;
  onChange: (patch: Partial<EntryDraft>) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const isCustom =
    draft.scenario === SCENARIO_UNSET || draft.scenario === MODEL_CONFIG_CUSTOM_SCENARIO;
  const selectedScenario = findModelScenario(scenarios, draft.scenario);
  const scenarioPrimary =
    !isCustom && draft.scenario
      ? modelScenarioPrimaryModel(scenarios, draft.scenario)
      : { provider: draft.provider, model: draft.model };
  const effectiveProvider = isCustom ? draft.provider : scenarioPrimary.provider;
  const effectiveModel = isCustom ? draft.model : scenarioPrimary.model;
  const providerEntry = entries.find((entry) => entry.provider === effectiveProvider) ?? null;
  const modelEntry = providerEntry?.models?.find((item) => item.id === effectiveModel) ?? null;
  const providerOptions = useMemo(() => buildProviderOptions(entries), [entries]);
  const modelOptions = useMemo<SelectFieldOption<string>[]>(() => {
    const options: SelectFieldOption<string>[] = [
      {
        id: "default",
        value: "",
        label: "默认",
        description: "使用所选提供方的默认模型",
      },
      ...buildModelOptions(providerEntry?.models ?? []),
    ];
    if (!allowCustomModel) return options;
    return [
      ...options,
      {
        id: "custom-model",
        value: CUSTOM_MODEL_SENTINEL,
        label: "自定义模型",
        description: "手动填写提供方支持的模型 ID",
      },
    ];
  }, [allowCustomModel, providerEntry?.models]);
  const customModelSelected = Boolean(
    allowCustomModel &&
    isCustom &&
    draft.provider &&
    (draft.customModel ||
      (draft.model && !modelOptions.some((option) => option.value === draft.model))),
  );
  const modelSelectValue = customModelSelected ? CUSTOM_MODEL_SENTINEL : draft.model;
  const modelSelectedDisplay = customModelSelected
    ? { label: "自定义模型" }
    : scenarioOptionDisplay(modelOptions, draft.model, "选择模型");
  const thinkingOptions = useMemo<SelectFieldOption<string>[]>(() => {
    const fallback = isCustom
      ? { id: "default", value: "", label: "默认（沿用提供方）" }
      : { id: "inherit", value: "", label: "继承场景智能等级" };
    return [fallback, ...buildThinkingOptions(modelEntry)];
  }, [isCustom, modelEntry]);
  const showThinking = thinkingOptions.length > 1 || Boolean(draft.thinkingOptionId);
  const scenarioSelectedDisplay = draft.scenario
    ? scenarioOptionDisplay(scenarioOptions, draft.scenario, "选择模型场景")
    : null;
  const changeScenario = useCallback(
    (value: string) => {
      if (value === MODEL_CONFIG_CUSTOM_SCENARIO) {
        onChange({
          scenario: value,
          provider: value === draft.scenario ? draft.provider : "",
          model: value === draft.scenario ? draft.model : "",
          customModel: value === draft.scenario ? draft.customModel : false,
          thinkingOptionId: "",
          speed: "",
          planMode: "",
        });
        return;
      }
      onChange({
        scenario: value,
        provider: "",
        model: "",
        customModel: false,
        thinkingOptionId: "",
        speed: "",
        planMode: "",
      });
    },
    [draft, onChange],
  );
  const changeProvider = useCallback(
    (value: string) =>
      onChange({
        provider: value,
        model: "",
        customModel: false,
        thinkingOptionId: "",
        speed: "",
        planMode: "",
      }),
    [onChange],
  );
  const changeModel = useCallback(
    (value: string) =>
      onChange({
        model: value === CUSTOM_MODEL_SENTINEL ? "" : value,
        customModel: value === CUSTOM_MODEL_SENTINEL,
        thinkingOptionId: "",
        speed: "",
        planMode: "",
      }),
    [onChange],
  );
  const changeThinking = useCallback(
    (value: string) => onChange({ thinkingOptionId: value }),
    [onChange],
  );
  const changeParameters = useCallback(
    (value: { speed?: string | null; planMode?: boolean | null }) =>
      onChange({
        speed: value.speed ?? "",
        planMode: planModeDraftValue(value.planMode ?? null),
      }),
    [onChange],
  );
  const parameters = useMemo(
    () => ({
      speed: draft.speed || null,
      planMode: draft.planMode === "" ? null : draft.planMode === "true",
    }),
    [draft.planMode, draft.speed],
  );
  return (
    <View style={styles.editor} testID="model-config-editor">
      <SelectField
        label="模型场景"
        value={draft.scenario || null}
        options={scenarioOptions}
        selectedDisplay={scenarioSelectedDisplay}
        onChange={changeScenario}
        disabled={disabled}
        placeholder="选择模型场景"
        emptyText="暂无模型场景"
        hint={!draft.scenario ? "先选择模型场景，再选择模型参数。" : undefined}
        testID="model-config-scenario"
      />
      {draft.scenario ? (
        <>
          <Text style={styles.sectionLabel}>模型参数</Text>
          {!isCustom && selectedScenario ? (
            <Text style={styles.scenarioSummary} testID="model-config-scenario-summary">
              {`场景模型：${scenarioModelSummary(selectedScenario, entries)}`}
            </Text>
          ) : null}
          {!isCustom && !selectedScenario ? (
            <Text style={settingsStyles.rowError}>模型场景不存在，请重新选择。</Text>
          ) : null}
          {isCustom ? (
            <>
              <SelectField
                label="模型提供方"
                value={draft.provider}
                options={providerOptions}
                selectedDisplay={scenarioOptionDisplay(
                  providerOptions,
                  draft.provider,
                  "选择模型提供方",
                )}
                onChange={changeProvider}
                disabled={disabled}
                placeholder="选择模型提供方"
                emptyText="该主机没有可用模型提供方"
                searchable
                testID="model-config-provider"
              />
              <SelectField
                label="模型"
                value={modelSelectValue}
                options={modelOptions}
                selectedDisplay={modelSelectedDisplay}
                onChange={changeModel}
                disabled={disabled || !draft.provider}
                placeholder="选择模型"
                emptyText="该模型提供方没有可用模型"
                searchable
                testID="model-config-model"
              />
              {customModelSelected ? (
                <Field label="自定义模型 ID" hint="填写提供方支持的模型 ID。">
                  <FormTextInput
                    key={`${draft.token}:custom-model`}
                    initialValue={draft.model}
                    onChangeText={(model) => onChange({ model, customModel: true })}
                    editable={!disabled}
                    testID="model-config-custom-model"
                    accessibilityLabel="自定义模型 ID"
                  />
                </Field>
              ) : null}
            </>
          ) : null}
          {showThinking ? (
            <SelectField
              label="智能等级"
              value={draft.thinkingOptionId}
              options={thinkingOptions}
              selectedDisplay={scenarioOptionDisplay(
                thinkingOptions,
                draft.thinkingOptionId,
                isCustom ? "默认（沿用提供方）" : "继承场景智能等级",
              )}
              onChange={changeThinking}
              disabled={disabled || (isCustom ? thinkingOptions.length <= 1 : !selectedScenario)}
              placeholder="选择智能等级"
              emptyText="该模型暂无可选思考强度"
              testID="model-config-thinking"
            />
          ) : null}
          <ModelParameterFields
            serverId={serverId}
            provider={effectiveProvider || null}
            model={effectiveModel || null}
            cwd={cwd}
            scenarioId={isCustom ? null : draft.scenario}
            value={parameters}
            onChange={changeParameters}
            disabled={disabled}
            testIDPrefix="model-config"
            hideUnsupported
          />
          <Field label="优先级" hint="数值越小越优先；相同优先级按列表顺序。">
            <FormTextInput
              key={draft.token}
              initialValue={draft.priority}
              onChangeText={(priority) => onChange({ priority })}
              editable={!disabled}
              keyboardType="numeric"
              testID="model-config-priority"
              accessibilityLabel="优先级"
            />
          </Field>
        </>
      ) : null}
      {draft.error ? (
        <Text style={settingsStyles.rowError} testID="model-config-error">
          {draft.error}
        </Text>
      ) : null}
      <View style={styles.editorActions}>
        <Button
          size="sm"
          variant="default"
          onPress={onSave}
          disabled={disabled}
          testID="model-config-save"
        >
          保存
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onPress={onCancel}
          disabled={disabled}
          testID="model-config-cancel"
        >
          取消
        </Button>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  box: {
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    gap: theme.spacing[3],
  },
  header: {
    paddingHorizontal: theme.spacing[4],
    paddingTop: theme.spacing[4],
    gap: theme.spacing[1],
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
  },
  hint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  conflict: {
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  empty: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    paddingHorizontal: theme.spacing[4],
    paddingBottom: theme.spacing[2],
  },
  entry: {
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
  },
  entryBorder: {
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  entryRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: theme.spacing[3],
  },
  entryContent: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  entryTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  entryHint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  entryActions: {
    flexDirection: "row",
    gap: theme.spacing[2],
  },
  editor: {
    gap: theme.spacing[3],
  },
  sectionLabel: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  scenarioSummary: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  editorActions: {
    flexDirection: "row",
    gap: theme.spacing[2],
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
    paddingBottom: theme.spacing[4],
  },
  review: {
    paddingHorizontal: theme.spacing[4],
    paddingBottom: theme.spacing[4],
  },
}));
