import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { AutoArchiveFields } from "@/projects/config/auto-archive-fields";
import { LarkReplyModeField } from "./lark-reply-mode-field";
import { LarkTaskResponseFields } from "./lark-task-response-fields";
import { settingsStyles } from "@/styles/settings";
import { LarkProjectBindingFields } from "./lark-project-binding-fields";
import { LarkAgentSettingsFields } from "./lark-agent-settings-fields";
import {
  ModelScenarioField,
  useModelScenarioParameters,
  type ModelScenario,
} from "@/model-scenarios/model-scenario-field";
import {
  hasCustomModelCandidates,
  modelScenarioSelectionId,
} from "@/model-scenarios/model-scenario-controls";
import { useExecutionParameterFields } from "@/model-scenarios/execution-parameter-fields";
import { buildProviderOptions, buildModelOptions } from "./lark-agent-options";
import { useLarkCommandTargetNames } from "./use-lark-command-target-names";
import { larkCommandDisplay as display } from "./lark-command-display";
import {
  larkCommandTargetKey,
  type LarkCommandFormModel,
  type LarkCommandFormState,
} from "./lark-command-form";

export function LarkCommandTargetPreview({
  serverId,
  effective,
  projectName,
  processingType = "ai",
}: {
  serverId: string;
  effective: LarkCommandFormState["effective"];
  projectName?: string;
  processingType?: "ai" | "bash";
}) {
  const names = useLarkCommandTargetNames(serverId, effective?.target);
  if (!effective)
    return <Text style={settingsStyles.rowError}>所选机器人已删除，请重新选择机器人。</Text>;
  const target = effective.target;
  if (processingType === "bash")
    return (
      <Text style={settingsStyles.rowHint}>
        Project：{projectName ?? target.cwd ?? target.projectId ?? "未配置"} · Bash 处理不创建
        Agent，输出保存为任务日志。
      </Text>
    );
  return (
    <View>
      <Text style={settingsStyles.rowHint}>
        Project：{projectName ?? target.cwd ?? target.projectId ?? "未配置"} · 目标：
        {names.target}
        {" · "}Provider：{names.provider} · 模型：{names.model}
      </Text>
      <Text style={settingsStyles.rowHint}>
        权限：{target.modeId ?? "默认"} · 思考：{target.thinkingOptionId ?? "默认"} · 回复：
        {REPLY_LABELS[effective.replyMode]}
        {" · "}@发送者：{effective.replyMentionSender ? "开启" : "关闭"} · 语音：
        {effective.voiceMessageEnabled ? "开启" : "关闭"}
        {" · "}归档：{effective.autoArchiveAgent ? "开启" : "关闭"} · 删除：
        {effective.autoDeleteAgent ? "开启" : "关闭"} · 天数：{effective.autoArchiveDays}
      </Text>
    </View>
  );
}
const REPLY_LABELS = { direct: "直接回复", quote: "引用回复", thread: "话题回复" };
export function LarkCommandTargetFields({
  serverId,
  model,
  state,
  projectOptions,
  targetOptions,
  entries,
  supportsDirectorylessProjects,
  disabled,
}: {
  serverId: string;
  model: LarkCommandFormModel;
  state: LarkCommandFormState;
  projectOptions: SelectFieldOption<string>[];
  targetOptions: SelectFieldOption<string>[];
  entries: ProviderSnapshotEntry[];
  supportsDirectorylessProjects: boolean;
  disabled: boolean;
}) {
  const { form, displays } = state;
  const {
    provider: effectiveProvider,
    model: effectiveModel,
    locked,
  } = useModelScenarioParameters(serverId, form);
  const changeScenario = useCallback(
    (selectedScene: ModelScenario | null) => {
      model.setField("modelScenarioId", modelScenarioSelectionId(selectedScene));
      model.setField("provider", "");
      model.setField("model", null);
      model.setField("thinkingOptionId", null);
      model.setField("speed", null);
      model.setField("planMode", null);
    },
    [model],
  );
  const providerEntry = entries.find((entry) => entry.provider === effectiveProvider) ?? null;
  const providerOptions = [
    { id: "default", value: "", label: "默认（沿用助手/团队或主机）" },
    ...buildProviderOptions(entries),
  ];
  const modelOptions = [
    { id: "default", value: "", label: "默认（沿用助手/团队或 Provider）" },
    ...buildModelOptions(providerEntry?.models ?? []),
  ];
  const targetValue = larkCommandTargetKey(form.target);
  const target = useCallback(
    (value: string, selected?: { label: string }) =>
      model.setTarget(value, selected ?? display(targetOptions, value)),
    [model, targetOptions],
  );
  const project = useCallback(
    (value: string, selected?: { label: string }) =>
      model.setProject(value, selected ?? display(projectOptions, value)),
    [model, projectOptions],
  );
  const provider = useCallback(
    (value: string, selected?: { label: string }) =>
      model.setProvider(value, selected ?? { label: value || "默认" }),
    [model],
  );
  const selectedModel = useCallback(
    (value: string, selected?: { label: string }) =>
      model.setModel(value, selected ?? { label: value || "默认" }),
    [model],
  );
  const fields = useMemo(
    () => ({
      projectMode: (value: typeof form.projectMode) => model.setField("projectMode", value),
      newProjectName: (value: string) => model.setField("newProjectName", value),
      mode: (value: string | null) => model.setField("modeId", value),
      thinking: (value: string | null) => model.setField("thinkingOptionId", value),
      execution: (
        value: import("@getpaseo/protocol/model-scenarios").ModelScenarioExecutionParameters,
      ) => {
        model.setField("models", value.models);
        model.setField("speed", value.speed);
        model.setField("planMode", value.planMode);
      },
      reply: (value: "direct" | "quote" | "thread") => model.setField("replyMode", value),
      voice: () =>
        model.setField("voiceMessageEnabled", !model.getState().form.voiceMessageEnabled),
      evaluation: () =>
        model.setField("answerEvaluationEnabled", !model.getState().form.answerEvaluationEnabled),
      archive: (value: import("@/projects/config/project-auto-archive").AutoArchiveDraft) =>
        model.replace({
          ...model.getState().form,
          autoArchiveAgent: value.enabled && value.action !== "delete",
          autoDeleteAgent: value.enabled && value.action === "delete",
          autoArchiveDays: value.days.trim() ? Number(value.days) : Number.NaN,
          autoArchiveDaysText: value.days,
        }),
    }),
    [model],
  );
  const executionParameters = useExecutionParameterFields({
    serverId,
    target: form,
    onChange: fields.execution,
  });
  const projectFields = (
    <LarkProjectBindingFields
      mode={form.projectMode}
      cwd={form.cwd}
      newProjectName={form.newProjectName}
      newProjectNameRevision={0}
      supportsDirectorylessProjects={supportsDirectorylessProjects}
      projectOptions={projectOptions}
      selectedProjectDisplay={form.cwd ? display(projectOptions, form.cwd, displays.project) : null}
      defaultNameDescription="留空时使用配置名称"
      testIDPrefix="lark-command"
      onModeChange={fields.projectMode}
      onCwdChange={project}
      onNewProjectNameChange={fields.newProjectName}
    />
  );
  const retention = useMemo(
    () => ({
      enabled: !!(form.autoArchiveAgent || form.autoDeleteAgent),
      action: form.autoDeleteAgent ? ("delete" as const) : ("archive" as const),
      days: form.autoArchiveDaysText ?? String(form.autoArchiveDays ?? 1),
    }),
    [form.autoArchiveAgent, form.autoDeleteAgent, form.autoArchiveDaysText, form.autoArchiveDays],
  );
  if (form.processingType === "bash") return projectFields;
  return (
    <>
      <SelectField
        label="Agent 目标"
        value={targetValue}
        options={targetOptions}
        selectedDisplay={display(targetOptions, targetValue, displays.target)}
        onChange={target}
        placeholder="选择目标"
        emptyText="暂无目标"
        disabled={disabled}
        testID="lark-command-agent-target"
      />
      {projectFields}
      <ModelScenarioField
        serverId={serverId}
        value={form.modelScenarioId}
        disabled={disabled}
        onChange={changeScenario}
        models={form.models}
      />
      {!hasCustomModelCandidates(form.modelScenarioId, form.models) ? (
        <>
          <SelectField
            label="Provider"
            value={effectiveProvider}
            options={providerOptions}
            selectedDisplay={display(
              providerOptions,
              effectiveProvider,
              locked ? null : displays.provider,
            )}
            onChange={provider}
            placeholder="默认（沿用助手/团队或主机）"
            emptyText="暂无可用 Provider"
            disabled={disabled || locked}
            testID="lark-command-provider"
          />
          <SelectField
            label="模型"
            value={effectiveModel}
            options={modelOptions}
            selectedDisplay={display(modelOptions, effectiveModel, locked ? null : displays.model)}
            onChange={selectedModel}
            placeholder="默认（沿用助手/团队或 Provider）"
            emptyText="暂无可用模型"
            disabled={disabled || locked}
            testID="lark-command-model"
          />
        </>
      ) : null}
      <LarkAgentSettingsFields
        executionParameters={executionParameters}
        providerEntry={providerEntry}
        model={effectiveModel}
        modeId={form.modeId}
        thinkingOptionId={form.thinkingOptionId}
        onModeChange={fields.mode}
        onThinkingChange={fields.thinking}
        disabled={disabled}
      />
      <LarkReplyModeField
        value={form.replyMode ?? "thread"}
        onChange={fields.reply}
        disabled={disabled}
      />
      <LarkTaskResponseFields
        disabled={disabled}
        voiceEnabled={form.voiceMessageEnabled ?? false}
        onVoiceToggle={fields.voice}
        evaluationEnabled={form.answerEvaluationEnabled}
        onEvaluationToggle={form.identity.type === "bot" ? fields.evaluation : undefined}
      />
      <AutoArchiveFields
        taskPolicy
        value={retention}
        onChange={fields.archive}
        disabled={disabled}
      />
    </>
  );
}
