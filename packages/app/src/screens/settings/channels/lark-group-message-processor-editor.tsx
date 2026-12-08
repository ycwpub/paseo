import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type {
  LarkChannelBotStatus,
  LarkDirectory,
  LarkDirectoryChat,
  LarkDirectoryUser,
  LarkGroupMessageProcessor,
  LarkGroupMessageProcessorSenderKind,
} from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { useAssistants } from "@/hooks/use-assistants";
import { registerProjectDescriptor } from "@/hooks/open-project";
import { useProjects } from "@/hooks/use-projects";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useTeams } from "@/hooks/use-teams";
import { useHostFeature } from "@/runtime/host-features";
import { assertLarkMessageRuleInputSupported } from "./lark-substitute-rule-form-model";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { useSessionStore } from "@/stores/session-store";
import { settingsStyles } from "@/styles/settings";
import {
  createLarkProjectBinding,
  findLarkProjectIdByCwd,
  rollbackLarkProjectBinding,
} from "./lark-project-binding";
import {
  LarkProjectBindingFields,
  type LarkProjectBindingMode,
} from "./lark-project-binding-fields";
import { useLarkGroupMessageProcessors } from "./use-lark-group-message-processors";
import {
  buildProcessorInput,
  formFromProcessor,
  validateProcessorForm,
  TARGET_WORKSPACE,
  TARGET_ASSISTANT_PREFIX,
  TARGET_TEAM_PREFIX,
  type BooleanFormField,
  type TextFormField,
  type ProcessorRuleFields,
  type ProcessorForm,
} from "./lark-group-message-processor-form-model";
import {
  LarkGroupMessageProcessorRulesFields,
  LarkGroupMessageProcessorPromptHelp,
} from "./lark-group-message-processor-rules-fields";
import { buildProviderOptions, buildModelOptions } from "./lark-agent-options";
import { LarkAgentSettingsFields } from "./lark-agent-settings-fields";
import { LarkPromptSettingsFields } from "./lark-prompt-settings-fields";
import type { LarkPromptSettings } from "./lark-prompt-settings-form-model";
import { LarkGroupMessageProcessorProcessingFields } from "./lark-group-message-processor-processing-fields";
import { LarkTaskListScopeField } from "./lark-task-list-scope-field";

const sourceKindOptions: {
  value: LarkGroupMessageProcessorSenderKind;
  label: string;
  description: string;
}[] = [
  { value: "human", label: "真人", description: "飞书用户消息" },
  { value: "bot", label: "机器人", description: "bot 类型发送者" },
  { value: "app", label: "应用", description: "app 类型发送者（报警机器人等）" },
];

function parseSenderIds(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[\n,，]/)
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0),
    ),
  ];
}

function optionDisplay<T extends string>(
  options: readonly SelectFieldOption<T>[],
  value: T | null,
) {
  const option = options.find((entry) => entry.value === value);
  return option ? { label: option.label, description: option.description } : null;
}

function buildTargetOptions(
  assistants: ReturnType<typeof useAssistants>["assistants"],
  teams: ReturnType<typeof useTeams>["teams"],
): SelectFieldOption<string>[] {
  return [
    {
      id: TARGET_WORKSPACE,
      value: TARGET_WORKSPACE,
      label: "不指定助手或团队",
      description: "直接使用所选模型和 Project",
    },
    ...assistants.map((assistant) => ({
      id: `${TARGET_ASSISTANT_PREFIX}${assistant.id}`,
      value: `${TARGET_ASSISTANT_PREFIX}${assistant.id}`,
      label: assistant.name,
      description: `助手 · ${assistant.description || assistant.name}`,
    })),
    ...teams.map((team) => ({
      id: `${TARGET_TEAM_PREFIX}${team.id}`,
      value: `${TARGET_TEAM_PREFIX}${team.id}`,
      label: team.name,
      description: "团队",
    })),
  ];
}

function ProcessorTextField({
  label,
  hint,
  field,
  value,
  update,
  multiline = false,
  keyboardType,
}: {
  label: string;
  hint?: string;
  field: TextFormField;
  value: string;
  update: (field: TextFormField, value: string) => void;
  multiline?: boolean;
  keyboardType?: "number-pad";
}) {
  const onChangeText = useCallback((next: string) => update(field, next), [field, update]);
  return (
    <Field label={label} hint={hint}>
      <FormTextInput
        value={value}
        onChangeText={onChangeText}
        multiline={multiline}
        keyboardType={keyboardType}
      />
    </Field>
  );
}

function ProcessorSwitchRow({
  label,
  field,
  value,
  update,
}: {
  label: string;
  field: BooleanFormField;
  value: boolean;
  update: (field: BooleanFormField, value: boolean) => void;
}) {
  const onValueChange = useCallback((next: boolean) => update(field, next), [field, update]);
  return (
    <View style={styles.switchRow}>
      <Text style={settingsStyles.rowTitle}>{label}</Text>
      <Switch value={value} onValueChange={onValueChange} />
    </View>
  );
}

function ProcessorSourceKindSwitch({
  option,
  selected,
  onToggle,
}: {
  option: (typeof sourceKindOptions)[number];
  selected: boolean;
  onToggle: (kind: LarkGroupMessageProcessorSenderKind) => void;
}) {
  const onValueChange = useCallback(() => onToggle(option.value), [onToggle, option.value]);
  return (
    <View style={styles.switchRow}>
      <View style={styles.sourceKindLabel}>
        <Text style={settingsStyles.rowTitle}>{option.label}</Text>
        <Text style={settingsStyles.rowHint}>{option.description}</Text>
      </View>
      <Switch value={selected} onValueChange={onValueChange} />
    </View>
  );
}

export function LarkGroupMessageProcessorEditor({
  serverId,
  bots,
  processor,
  directory,
  resolveDirectoryUsers,
  resolveDirectoryChats,
  onSaved,
}: {
  serverId: string;
  bots: readonly LarkChannelBotStatus[];
  processor?: LarkGroupMessageProcessor | null;
  directory: LarkDirectory | null;
  resolveDirectoryUsers: (appId: string, emails: string[]) => Promise<LarkDirectoryUser[]>;
  resolveDirectoryChats: (appId: string, query: string) => Promise<LarkDirectoryChat[]>;
  onSaved: () => void;
}) {
  const processors = useLarkGroupMessageProcessors(serverId);
  const client = useHostRuntimeClient(serverId);
  const assistants = useAssistants(serverId);
  const supportsTeams = useHostFeature(serverId, "teams");
  const supportsMessageRuleInput = useHostFeature(serverId, "larkMessageRuleInput");
  const supportsTaskListScope = useHostFeature(serverId, "larkTaskListScope");
  const supportsBash = useHostFeature(serverId, "larkGroupMessageProcessorBash");
  const teams = useTeams(serverId, { enabled: supportsTeams });
  const providerSnapshot = useProvidersSnapshot(serverId);
  const supportsDirectorylessProjects = useHostFeature(serverId, "projectCreateDirectoryless");
  const { projects } = useProjects();
  const [form, setForm] = useState(() => formFromProcessor(processor, bots));
  const [sourceKinds, setSourceKinds] = useState<LarkGroupMessageProcessorSenderKind[]>(
    () => processor?.source?.kinds ?? ["human"],
  );
  const [senderIdsText, setSenderIdsText] = useState(() =>
    (processor?.source?.senderIds ?? []).join(", "),
  );
  const updatePromptSettings = useCallback((settings: LarkPromptSettings) => {
    setForm((current) => ({ ...current, ...settings }));
  }, []);
  const [projectMode, setProjectMode] = useState<LarkProjectBindingMode>(
    processor ? "existing" : "create",
  );
  const [newProjectName, setNewProjectName] = useState(processor?.name ?? "");
  const [newProjectNameEdited, setNewProjectNameEdited] = useState(false);
  const [newProjectNameRevision, setNewProjectNameRevision] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const upsertProject = useSessionStore((state) => state.upsertProject);
  const removeProject = useSessionStore((state) => state.removeProject);
  const setHasHydratedWorkspaces = useSessionStore((state) => state.setHasHydratedWorkspaces);
  const botOptions = useMemo(
    () =>
      bots.map((bot) => ({
        id: bot.id,
        value: bot.id,
        label: bot.name ?? bot.id,
        description: bot.appId ?? bot.id,
      })),
    [bots],
  );
  const projectOptions = useMemo(
    () =>
      projects.flatMap((project) => {
        const host = project.hosts.find((entry) => entry.serverId === serverId && entry.isOnline);
        return host?.repoRoot
          ? [
              {
                id: `${project.viewKey}:${host.repoRoot}`,
                value: host.repoRoot,
                label: project.projectCustomName ?? project.projectName,
                description: host.repoRoot,
              },
            ]
          : [];
      }),
    [projects, serverId],
  );
  const providerEntries = useMemo(() => providerSnapshot.entries ?? [], [providerSnapshot.entries]);
  const providerOptions = useMemo(() => buildProviderOptions(providerEntries), [providerEntries]);
  const selectedProvider = useMemo(
    () => providerEntries.find((entry) => entry.provider === form.provider) ?? null,
    [form.provider, providerEntries],
  );
  const modelOptions = useMemo(
    () => buildModelOptions(selectedProvider?.models ?? []),
    [selectedProvider?.models],
  );
  const targetOptions = useMemo(
    () => buildTargetOptions(assistants.assistants, teams.teams),
    [assistants.assistants, teams.teams],
  );
  const updateText = useCallback((field: TextFormField, value: string) => {
    setForm((current) => ({ ...current, [field]: value }));
  }, []);
  const updateProcessingType = useCallback(
    (processingType: ProcessorForm["processingType"]) => {
      if (processingType === "bash" && !supportsBash) return;
      setForm((current) => ({ ...current, processingType }));
    },
    [supportsBash],
  );
  const updateReplyPrompt = useCallback(
    (value: string) => updateText("replyPrompt", value),
    [updateText],
  );
  const updateBashScript = useCallback(
    (value: string) => updateText("bashScript", value),
    [updateText],
  );
  const updateBoolean = useCallback((field: BooleanFormField, value: boolean) => {
    setForm((current) => ({ ...current, [field]: value }));
  }, []);
  const updateTaskListScope = useCallback((taskListScope: ProcessorForm["taskListScope"]) => {
    setForm((current) => ({ ...current, taskListScope }));
  }, []);
  const updateRules = useCallback((fields: ProcessorRuleFields) => {
    setForm((current) => ({ ...current, ...fields }));
  }, []);
  const selectedBotAppId = bots.find((bot) => bot.id === form.botId)?.appId ?? "";
  const updateBotId = useCallback((botId: string) => {
    setForm((current) => ({ ...current, botId }));
  }, []);
  const updateCwd = useCallback((cwd: string) => {
    setForm((current) => ({ ...current, cwd }));
  }, []);
  const updateProvider = useCallback((provider: string) => {
    setForm((current) =>
      current.provider === provider
        ? current
        : {
            ...current,
            provider,
            model: "",
            modeId: null,
            thinkingOptionId: null,
          },
    );
  }, []);
  const updateTargetSelection = useCallback((targetSelection: string) => {
    setForm((current) => ({ ...current, targetSelection }));
  }, []);
  const updateProjectMode = useCallback((mode: LarkProjectBindingMode) => {
    setProjectMode(mode);
  }, []);
  const updateNewProjectName = useCallback((name: string) => {
    setNewProjectName(name);
    setNewProjectNameEdited(true);
  }, []);
  const updateName = useCallback(
    (name: string) => {
      updateText("name", name);
      if (!newProjectNameEdited) {
        setNewProjectName(name);
        setNewProjectNameRevision((current) => current + 1);
      }
    },
    [newProjectNameEdited, updateText],
  );
  const updateModel = useCallback((model: string) => {
    setForm((current) =>
      current.model === model ? current : { ...current, model, thinkingOptionId: null },
    );
  }, []);
  const updateModeId = useCallback((modeId: string | null) => {
    setForm((current) => ({ ...current, modeId }));
  }, []);
  const updateThinkingOptionId = useCallback((thinkingOptionId: string | null) => {
    setForm((current) => ({ ...current, thinkingOptionId }));
  }, []);
  const updateAutoArchiveAgent = useCallback(
    (value: boolean) => updateBoolean("autoArchiveAgent", value),
    [updateBoolean],
  );
  const toggleSourceKind = useCallback((kind: LarkGroupMessageProcessorSenderKind) => {
    setSourceKinds((current) =>
      current.includes(kind) ? current.filter((entry) => entry !== kind) : [...current, kind],
    );
  }, []);
  const save = useCallback(async () => {
    let createdProjectId: string | null = null;
    try {
      setError(null);
      assertLarkMessageRuleInputSupported(form, supportsMessageRuleInput);
      if (sourceKinds.length === 0) throw new Error("请至少选择一种消息来源类型");
      const senderIds = parseSenderIds(senderIdsText);
      if (senderIds.length > 200) throw new Error("发送人 ID 数量不能超过 200 个");
      if (senderIds.some((id) => id.length > 200)) {
        throw new Error("发送人 ID 长度不能超过 200 个字符");
      }
      const validated = validateProcessorForm(form, projectMode, supportsBash);
      const selectedProjectId =
        findLarkProjectIdByCwd(projects, serverId, form.cwd) ??
        (processor?.target.cwd === form.cwd ? (processor.target.projectId ?? null) : null);
      const createdProject =
        projectMode === "create"
          ? await createLarkProjectBinding({
              name: newProjectName || form.name,
              supportsDirectorylessProjects,
              client,
              registerProject: (created) => {
                registerProjectDescriptor({
                  serverId,
                  project: created,
                  upsertProject,
                  setHasHydratedWorkspaces,
                });
              },
            })
          : null;
      const resolvedCwd = createdProject?.cwd ?? form.cwd.trim();
      const resolvedProjectId = createdProject?.projectId ?? selectedProjectId;
      createdProjectId = createdProject?.projectId ?? null;
      const input = {
        ...buildProcessorInput({
          form,
          scan: validated.scan,
          context: validated.context,
          cwd: resolvedCwd,
          projectId: resolvedProjectId,
          supportsTaskListScope,
        }),
        source: { kinds: sourceKinds, senderIds },
      };
      if (processor) await processors.update(processor.id, input);
      else await processors.create(input);
      onSaved();
    } catch (reason) {
      if (createdProjectId) {
        await rollbackLarkProjectBinding({
          projectId: createdProjectId,
          client,
          unregisterProject: (projectId) => removeProject(serverId, projectId),
        });
      }
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, [
    client,
    form,
    newProjectName,
    onSaved,
    processor,
    processors,
    projectMode,
    projects,
    removeProject,
    senderIdsText,
    serverId,
    setHasHydratedWorkspaces,
    sourceKinds,
    supportsDirectorylessProjects,
    supportsMessageRuleInput,
    supportsTaskListScope,
    supportsBash,
    upsertProject,
  ]);
  const savePressed = useCallback(() => void save(), [save]);

  return (
    <SettingsSection title={processor ? "编辑群消息处理器" : "创建群消息处理器"}>
      <View style={styles.content}>
        <Field label="名称">
          <FormTextInput value={form.name} onChangeText={updateName} />
        </Field>
        <SelectField
          label="飞书机器人"
          value={form.botId}
          selectedDisplay={optionDisplay(botOptions, form.botId)}
          options={botOptions}
          onChange={updateBotId}
          placeholder="选择机器人"
          emptyText="暂无可用飞书机器人"
        />
        <Text style={settingsStyles.rowHint}>
          请先将该机器人手动加入群。处理器只监听并扫描机器人已加入的群。
        </Text>
        <LarkGroupMessageProcessorProcessingFields
          form={form}
          supportsBash={supportsBash}
          disabled={processors.isMutating}
          onTypeChange={updateProcessingType}
          onReplyPromptChange={updateReplyPrompt}
          onBashScriptChange={updateBashScript}
        />
        {form.processingType === "ai" ? (
          <>
            <SelectField
              label="模型提供方"
              value={form.provider || null}
              selectedDisplay={optionDisplay(providerOptions, form.provider || null)}
              options={providerOptions}
              onChange={updateProvider}
              placeholder="选择模型提供方"
              emptyText="暂无可用模型提供方"
              searchable
            />
            <SelectField
              label="模型（可选）"
              value={form.model || null}
              selectedDisplay={optionDisplay(modelOptions, form.model || null)}
              options={modelOptions}
              onChange={updateModel}
              placeholder="选择模型"
              emptyText="该提供方暂无模型"
              disabled={!form.provider}
              searchable
            />
            <LarkAgentSettingsFields
              providerEntry={selectedProvider}
              model={form.model || null}
              modeId={form.modeId}
              thinkingOptionId={form.thinkingOptionId}
              autoArchiveAgent={form.autoArchiveAgent}
              onModeChange={updateModeId}
              onThinkingChange={updateThinkingOptionId}
              onAutoArchiveChange={updateAutoArchiveAgent}
            />
            <SelectField
              label="助手或团队"
              value={form.targetSelection}
              selectedDisplay={optionDisplay(targetOptions, form.targetSelection)}
              options={targetOptions}
              onChange={updateTargetSelection}
              placeholder="选择助手或团队"
              emptyText="暂无助手或团队"
              searchable
            />
          </>
        ) : null}
        <LarkProjectBindingFields
          mode={projectMode}
          cwd={form.cwd}
          newProjectName={newProjectName}
          newProjectNameRevision={newProjectNameRevision}
          supportsDirectorylessProjects={supportsDirectorylessProjects}
          projectOptions={projectOptions}
          selectedProjectDisplay={optionDisplay(projectOptions, form.cwd || null)}
          defaultNameDescription="默认与群消息处理器名称相同"
          testIDPrefix="lark-group-processor"
          onModeChange={updateProjectMode}
          onCwdChange={updateCwd}
          onNewProjectNameChange={updateNewProjectName}
        />
        <ProcessorSwitchRow
          label="启用处理器"
          field="enabled"
          value={form.enabled}
          update={updateBoolean}
        />
        <LarkTaskListScopeField
          value={form.taskListScope}
          onChange={updateTaskListScope}
          supported={supportsTaskListScope}
        />
        <ProcessorSwitchRow
          label="实时监听"
          field="realtimeEnabled"
          value={form.realtimeEnabled}
          update={updateBoolean}
        />
        <ProcessorTextField
          label="实时消息等待（秒）"
          field="delaySeconds"
          value={form.delaySeconds}
          update={updateText}
          keyboardType="number-pad"
        />
        <ProcessorSwitchRow
          label="定时扫描"
          field="scanEnabled"
          value={form.scanEnabled}
          update={updateBoolean}
        />
        <View style={styles.inlineFields}>
          <ProcessorTextField
            label="扫描间隔（分钟）"
            field="scanIntervalMinutes"
            value={form.scanIntervalMinutes}
            update={updateText}
            keyboardType="number-pad"
          />
          <ProcessorTextField
            label="扫描范围（分钟）"
            field="scanLookbackMinutes"
            value={form.scanLookbackMinutes}
            update={updateText}
            keyboardType="number-pad"
          />
          <ProcessorTextField
            label="排除最近（分钟）"
            field="scanExcludeRecentMinutes"
            value={form.scanExcludeRecentMinutes}
            update={updateText}
            keyboardType="number-pad"
          />
        </View>
        <View style={styles.inlineFields}>
          <ProcessorTextField
            label="前文消息数量"
            hint="仅用于显式 {{context}}，不会自动附加周边历史消息。"
            field="previousMessageCount"
            value={form.previousMessageCount}
            update={updateText}
            keyboardType="number-pad"
          />
          <ProcessorTextField
            label="后文消息数量"
            hint="仅用于显式 {{context}}，不会自动附加周边历史消息。"
            field="followingMessageCount"
            value={form.followingMessageCount}
            update={updateText}
            keyboardType="number-pad"
          />
        </View>
        <Text style={settingsStyles.rowTitle}>消息来源</Text>
        <Text style={settingsStyles.rowHint}>
          选择处理器要接听的发送者类型，默认仅真人；机器人自身的消息始终被排除。
        </Text>
        {sourceKindOptions.map((option) => (
          <ProcessorSourceKindSwitch
            key={option.value}
            option={option}
            selected={sourceKinds.includes(option.value)}
            onToggle={toggleSourceKind}
          />
        ))}
        <Field label="发送人 ID（可选，逗号分隔）">
          <FormTextInput value={senderIdsText} onChangeText={setSenderIdsText} />
        </Field>
        <LarkGroupMessageProcessorRulesFields
          fields={form}
          appId={selectedBotAppId}
          directory={directory}
          resolveDirectoryUsers={resolveDirectoryUsers}
          resolveDirectoryChats={resolveDirectoryChats}
          disabled={processors.isMutating}
          inputSupported={supportsMessageRuleInput}
          onChange={updateRules}
        />
        <ProcessorTextField
          label="机器人最大对话轮次"
          hint="本机器人每次自动回复计一轮，达到上限后停止；新真人消息可开启新对话。"
          field="maxBotDialogueRounds"
          value={form.maxBotDialogueRounds}
          update={updateText}
          keyboardType="number-pad"
        />
        <LarkPromptSettingsFields
          serverId={serverId}
          settings={form}
          onChange={updatePromptSettings}
          disabled={processors.isMutating}
          showPromptInputs={form.processingType === "ai"}
        />
        <LarkGroupMessageProcessorPromptHelp processingType={form.processingType} />
        {error ? <Text style={settingsStyles.rowError}>{error}</Text> : null}
        <Button
          variant="default"
          loading={processors.isMutating}
          disabled={form.processingType === "bash" && !supportsBash}
          onPress={savePressed}
        >
          {processor ? "保存修改" : "创建群消息处理器"}
        </Button>
      </View>
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.spacing[3] },
  switchRow: { alignItems: "center", flexDirection: "row", justifyContent: "space-between" },
  sourceKindLabel: { flexShrink: 1 },
  inlineFields: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[3] },
}));
