import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { settingsStyles } from "@/styles/settings";
import { LarkProjectBindingFields } from "./lark-project-binding-fields";
import { LarkAgentSettingsFields } from "./lark-agent-settings-fields";
import { buildProviderOptions, buildModelOptions } from "./lark-agent-options";
import {
  larkCommandTargetKey,
  larkCommandTargetLabel,
  type LarkCommandFormModel,
  type LarkCommandFormState,
} from "./lark-command-form";

export function LarkCommandTargetPreview({
  effective,
  projectName,
}: {
  effective: LarkCommandFormState["effective"];
  projectName?: string;
}) {
  if (!effective)
    return <Text style={settingsStyles.rowError}>所选机器人已删除，请重新选择机器人。</Text>;
  const target = effective.target;
  return (
    <View>
      <Text style={settingsStyles.rowHint}>
        Project：{projectName ?? target.cwd ?? target.projectId ?? "未配置"} · 目标：
        {larkCommandTargetLabel(target)}
        {" · "}Provider：{target.provider ?? "默认"} · 模型：
        {target.model ?? "默认（沿用助手/团队或 Provider）"}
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
const REPLY_OPTIONS = [
  { id: "direct", value: "direct" as const, label: "直接回复" },
  { id: "quote", value: "quote" as const, label: "引用回复" },
  { id: "thread", value: "thread" as const, label: "话题回复" },
];
const REPLY_LABELS = { direct: "直接回复", quote: "引用回复", thread: "话题回复" };
function display(
  options: SelectFieldOption<string>[],
  value: string,
  fallback?: { label: string; description?: string } | null,
) {
  return fallback ?? options.find((option) => option.value === value) ?? { label: value || "默认" };
}
export function LarkCommandTargetFields({
  model,
  state,
  projectOptions,
  targetOptions,
  entries,
  supportsDirectorylessProjects,
  disabled,
}: {
  model: LarkCommandFormModel;
  state: LarkCommandFormState;
  projectOptions: SelectFieldOption<string>[];
  targetOptions: SelectFieldOption<string>[];
  entries: ProviderSnapshotEntry[];
  supportsDirectorylessProjects: boolean;
  disabled: boolean;
}) {
  const { form, displays } = state;
  const providerEntry = entries.find((entry) => entry.provider === form.provider) ?? null;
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
      reply: (value: "direct" | "quote" | "thread") => model.setField("replyMode", value),
      mention: (value: boolean) => model.setField("replyMentionSender", value),
      voice: (value: boolean) => model.setField("voiceMessageEnabled", value),
      evaluation: (value: boolean) => model.setField("answerEvaluationEnabled", value),
      archive: (value: boolean) =>
        model.replace({
          ...model.getState().form,
          autoArchiveAgent: value,
          ...(value ? { autoDeleteAgent: false } : {}),
        }),
      delete: (value: boolean) =>
        model.replace({
          ...model.getState().form,
          autoDeleteAgent: value,
          ...(value ? { autoArchiveAgent: false } : {}),
        }),
      days: (value: string) =>
        model.setField("autoArchiveDays", value.trim() ? Number(value) : Number.NaN),
    }),
    [model],
  );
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
      <LarkProjectBindingFields
        mode={form.projectMode}
        cwd={form.cwd}
        newProjectName={form.newProjectName}
        newProjectNameRevision={0}
        supportsDirectorylessProjects={supportsDirectorylessProjects}
        projectOptions={projectOptions}
        selectedProjectDisplay={
          form.cwd ? display(projectOptions, form.cwd, displays.project) : null
        }
        defaultNameDescription="留空时使用配置名称"
        testIDPrefix="lark-command"
        onModeChange={fields.projectMode}
        onCwdChange={project}
        onNewProjectNameChange={fields.newProjectName}
      />
      <SelectField
        label="Provider"
        value={form.provider}
        options={providerOptions}
        selectedDisplay={display(providerOptions, form.provider, displays.provider)}
        onChange={provider}
        placeholder="默认（沿用助手/团队或主机）"
        emptyText="暂无可用 Provider"
        disabled={disabled}
        testID="lark-command-provider"
      />
      <SelectField
        label="模型"
        value={form.model ?? ""}
        options={modelOptions}
        selectedDisplay={display(modelOptions, form.model ?? "", displays.model)}
        onChange={selectedModel}
        placeholder="默认（沿用助手/团队或 Provider）"
        emptyText="暂无可用模型"
        disabled={disabled}
        testID="lark-command-model"
      />
      <LarkAgentSettingsFields
        providerEntry={providerEntry}
        model={form.model}
        modeId={form.modeId}
        thinkingOptionId={form.thinkingOptionId}
        onModeChange={fields.mode}
        onThinkingChange={fields.thinking}
        disabled={disabled}
      />
      <SelectField
        label="回复方式"
        value={form.replyMode ?? "thread"}
        options={REPLY_OPTIONS}
        selectedDisplay={display(REPLY_OPTIONS, form.replyMode ?? "thread")}
        onChange={fields.reply}
        placeholder="选择回复方式"
        emptyText="暂无回复方式"
        disabled={disabled}
        testID="lark-command-reply-mode"
      />
      <Field label="@发送者">
        <Switch
          value={form.replyMentionSender ?? true}
          onValueChange={fields.mention}
          accessibilityLabel="@发送者"
          disabled={disabled}
        />
      </Field>
      <Field label="语音回复">
        <Switch
          value={form.voiceMessageEnabled ?? false}
          onValueChange={fields.voice}
          accessibilityLabel="语音回复"
          disabled={disabled}
        />
      </Field>
      {form.identity.type === "bot" ? (
        <Field label="回答评价">
          <Switch
            value={form.answerEvaluationEnabled ?? false}
            onValueChange={fields.evaluation}
            accessibilityLabel="回答评价"
            disabled={disabled}
          />
        </Field>
      ) : null}
      <Field label="自动归档">
        <Switch
          value={form.autoArchiveAgent ?? false}
          onValueChange={fields.archive}
          accessibilityLabel="自动归档"
          disabled={disabled}
        />
      </Field>
      <Field label="自动删除">
        <Switch
          value={form.autoDeleteAgent ?? false}
          onValueChange={fields.delete}
          accessibilityLabel="自动删除"
          disabled={disabled}
        />
      </Field>
      <Field label="归档或删除天数" hint="0 表示任务完成后立即处理；归档与删除互斥。">
        <FormTextInput
          initialValue={String(form.autoArchiveDays ?? 1)}
          onChangeText={fields.days}
          keyboardType="numeric"
          editable={!disabled}
        />
      </Field>
    </>
  );
}
