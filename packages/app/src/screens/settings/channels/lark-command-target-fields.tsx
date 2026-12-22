import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { AutoArchiveFields } from "@/projects/config/auto-archive-fields";
import { LarkReplyModeField } from "./lark-reply-mode-field";
import { LarkTaskResponseFields } from "./lark-task-response-fields";
import { settingsStyles } from "@/styles/settings";
import { LarkProjectBindingFields } from "./lark-project-binding-fields";
import { LarkExecutionModeField } from "./lark-agent-settings-fields";
import { useModelScenarioParameters } from "@/model-scenarios/model-scenario-field";
import { ModelConfigBox } from "@/model-scenarios/model-config-box";
import type { ModelConfigPatch, ModelConfigValue } from "@/model-scenarios/model-config-value";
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
  const { provider: effectiveProvider } = useModelScenarioParameters(serverId, form);
  const providerEntry = entries.find((entry) => entry.provider === effectiveProvider) ?? null;
  const targetValue = larkCommandTargetKey(form.target);
  const modelConfigValue = useMemo<ModelConfigValue>(
    () => ({
      provider: form.provider,
      model: form.model,
      modelScenarioId: form.modelScenarioId,
      thinkingOptionId: form.thinkingOptionId,
      speed: form.speed,
      planMode: form.planMode,
      models: form.models,
    }),
    [
      form.provider,
      form.model,
      form.modelScenarioId,
      form.thinkingOptionId,
      form.speed,
      form.planMode,
      form.models,
    ],
  );
  const handleModelConfigChange = useCallback(
    (patch: ModelConfigPatch) => model.setModelConfig(patch),
    [model],
  );
  const handleReviewChange = useCallback(
    (review: import("@getpaseo/protocol/model-review").ModelReviewConfig | undefined) =>
      model.setTargetReview(review),
    [model],
  );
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
  const fields = useMemo(
    () => ({
      projectMode: (value: typeof form.projectMode) => model.setField("projectMode", value),
      newProjectName: (value: string) => model.setField("newProjectName", value),
      mode: (value: string | null) => model.setField("modeId", value),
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
      <ModelConfigBox
        serverId={serverId}
        value={modelConfigValue}
        onChange={handleModelConfigChange}
        disabled={disabled}
        entries={entries}
        cwd={form.cwd}
        review={form.target.review}
        onReviewChange={handleReviewChange}
      />
      <LarkExecutionModeField
        providerEntry={providerEntry}
        modeId={form.modeId}
        onModeChange={fields.mode}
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
