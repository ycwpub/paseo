import { LarkReplyModeField } from "./lark-reply-mode-field";
import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type {
  LarkChannelBotStatus,
  LarkDirectory,
  LarkDirectoryChat,
  LarkDirectoryUser,
  LarkGroupMessageProcessor,
} from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { HostTextAssistScope } from "@/plugins/text-assist";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { LarkTaskResponseFields } from "./lark-task-response-fields";
import { LarkTaskAnswerCardActionsField } from "./lark-task-answer-card-actions-field";
import { taskAnswerCardBot } from "./lark-task-answer-card-actions-model";
import { useAssistants } from "@/hooks/use-assistants";
import { registerProjectDescriptor } from "@/hooks/open-project";
import { useProjects } from "@/hooks/use-projects";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useTeams } from "@/hooks/use-teams";
import { useHostFeature } from "@/runtime/host-features";
import { assertLarkMessageRuleInputSupported } from "./lark-substitute-rule-form-model";
import { LarkRuleTreeCompatibilityHint } from "./lark-rule-tree-editor";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { useSessionStore } from "@/stores/session-store";
import { settingsStyles } from "@/styles/settings";
import {
  createLarkProjectBinding,
  resolveLarkProjectId,
  rollbackLarkProjectBinding,
} from "./lark-project-binding";
import {
  LarkProjectBindingFields,
  type LarkProjectBindingMode,
} from "./lark-project-binding-fields";
import { useLarkGroupMessageProcessors } from "./use-lark-group-message-processors";
import {
  buildProcessorInput,
  assertProcessorAnswerEvaluationSupported,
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
import {
  ModelScenarioField,
  useModelScenarioParameters,
  type ModelScenario,
} from "@/model-scenarios/model-scenario-field";
import {
  hasCustomModelCandidates,
  modelScenarioSelectionId,
} from "@/model-scenarios/model-scenario-controls";
import {
  useExecutionParameterFields,
  type ExecutionParameterFieldsProps,
} from "@/model-scenarios/execution-parameter-fields";
import { LarkPromptSettingsFields } from "./lark-prompt-settings-fields";
import type { LarkPromptSettings } from "./lark-prompt-settings-form-model";
import { LarkGroupMessageProcessorProcessingFields } from "./lark-group-message-processor-processing-fields";
import { LarkTaskListScopeField } from "./lark-task-list-scope-field";
import { AutoArchiveFields } from "@/projects/config/auto-archive-fields";
import { channelAutoArchiveDraftToForm } from "@/projects/config/project-auto-archive";
import { useProjectAutoArchive } from "@/projects/config/use-project-auto-archive";
import { LarkTaskIdentityFields } from "./lark-task-identity-fields";
import { taskFormIdentities, buildTaskIdentityInput } from "./lark-task-identity-form";
import { useLarkTaskDirectory } from "./use-lark-task-directory";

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
        accessibilityLabel={label}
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

function BashRuleAgentHelp({
  processingType,
  supported,
}: {
  processingType: ProcessorForm["processingType"];
  supported: boolean;
}) {
  if (processingType !== "bash") return null;
  return (
    <Text style={settingsStyles.rowHint}>
      Agent 参数用于 AI 黑白名单判断，通过后执行 Bash。仅使用正则或 Python 规则时可不配置模型。
      {!supported ? "更新宿主后可使用 Bash 的 AI 黑白名单。" : ""}
    </Text>
  );
}

function getProcessorReadAppId({
  identity,
  bots,
  botId,
}: {
  identity: ReturnType<typeof taskFormIdentities>["read"];
  bots: readonly LarkChannelBotStatus[];
  botId: string;
}) {
  return identity.type === "user"
    ? identity.accountId
    : (bots.find((bot) => bot.id === botId)?.appId ?? "");
}

function ProcessorIdentityFields({
  form,
  bots,
  taskDirectory,
  supported,
  isSaving,
  isMutating,
  onChange,
  onBotIdChange,
  botOptions,
}: {
  form: ProcessorForm;
  bots: readonly LarkChannelBotStatus[];
  taskDirectory: ReturnType<typeof useLarkTaskDirectory>;
  supported: boolean;
  isSaving: boolean;
  isMutating: boolean;
  onChange: (form: ProcessorForm) => void;
  onBotIdChange: (botId: string) => void;
  botOptions: SelectFieldOption<string>[];
}) {
  const identities = taskFormIdentities(form);
  return (
    <>
      {supported ? (
        <LarkTaskIdentityFields
          form={form}
          bots={bots}
          accounts={taskDirectory.accounts}
          disabled={isSaving || isMutating}
          onChange={onChange}
        />
      ) : (
        <SelectField
          label="飞书机器人"
          value={form.botId}
          selectedDisplay={optionDisplay(botOptions, form.botId)}
          options={botOptions}
          onChange={onBotIdChange}
          placeholder="选择机器人"
          emptyText="暂无可用飞书机器人"
        />
      )}
      {taskDirectory.error ? (
        <Text style={settingsStyles.rowError}>{taskDirectory.error}</Text>
      ) : null}
      <Text style={settingsStyles.rowHint}>
        {identities.read.type === "user"
          ? "处理器监听并扫描个人账号可见的群，名单、时间、AI 和 Bash 设置保持一致。"
          : "请先将该机器人手动加入群。处理器只监听并扫描机器人已加入的群。"}
      </Text>
    </>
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
  const supportsRuleTrees = useHostFeature(serverId, "larkRuleTrees");
  const supportsReplyMode = useHostFeature(serverId, "larkReplyMode");
  const supportsTaskAnswerEvaluations = useHostFeature(serverId, "larkTaskAnswerEvaluations");
  const supportsTaskAnswerCardActions = useHostFeature(serverId, "larkTaskAnswerCardActions");
  const supportsVoiceMessageToggle = useHostFeature(serverId, "larkVoiceMessageToggle");
  const supportsReplyMentionSender = useHostFeature(serverId, "larkReplyMentionSender");
  const supportsTaskListScope = useHostFeature(serverId, "larkTaskListScope");
  const supportsTaskIdentities = useHostFeature(serverId, "larkTaskIdentities");
  const supportsBash = useHostFeature(serverId, "larkGroupMessageProcessorBash");
  const supportsBashAgent = useHostFeature(serverId, "larkGroupMessageProcessorBashAgent");
  const teams = useTeams(serverId, { enabled: supportsTeams });
  const providerSnapshot = useProvidersSnapshot(serverId);
  const supportsDirectorylessProjects = useHostFeature(serverId, "projectCreateDirectoryless");
  const { projects } = useProjects();
  const [form, setForm] = useState(() => formFromProcessor(processor, bots));
  const {
    provider: effectiveProvider,
    model: effectiveModel,
    locked,
    modelDisabled,
  } = useModelScenarioParameters(serverId, form);
  const changeScenario = useCallback(
    (selectedScene: ModelScenario | null) =>
      setForm((current) => ({
        ...current,
        modelScenarioId: modelScenarioSelectionId(selectedScene),
        provider: "",
        model: "",
        thinkingOptionId: null,
        speed: null,
        planMode: null,
      })),
    [],
  );
  const changeExecution = useCallback<ExecutionParameterFieldsProps["onChange"]>(
    (value) => setForm((current) => ({ ...current, ...value })),
    [],
  );
  const executionParameters = useExecutionParameterFields({
    serverId,
    target: form,
    onChange: changeExecution,
  });
  const identities = taskFormIdentities(form);
  const changeAnswerCardActions = useCallback(
    (actions: ProcessorForm["answerCardActions"]) =>
      setForm((current) => ({ ...current, answerCardActions: actions })),
    [],
  );
  const taskDirectory = useLarkTaskDirectory({
    serverId,
    supported: supportsTaskIdentities,
    identity: identities.read,
    directory,
    resolveUsers: resolveDirectoryUsers,
    resolveChats: resolveDirectoryChats,
  });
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
  const [isSaving, setIsSaving] = useState(false);
  const selectedProjectId = resolveLarkProjectId(projects, serverId, form.cwd, processor?.target);
  const archive = useProjectAutoArchive({
    serverId,
    initialEnabled: form.autoArchiveAgent,
    initialDeleteAgent: form.autoDeleteAgent,
    initialDays: processor?.autoArchiveDays,
  });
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
    () => providerEntries.find((entry) => entry.provider === effectiveProvider) ?? null,
    [effectiveProvider, providerEntries],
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
  const updateReplyMode = useCallback((replyMode: ProcessorForm["replyMode"]) => {
    setForm((current) => ({ ...current, replyMode }));
  }, []);
  const toggleAnswerEvaluation = useCallback(() => {
    setForm((current) => ({
      ...current,
      answerEvaluationEnabled: !current.answerEvaluationEnabled,
    }));
  }, []);
  const toggleVoiceMessage = useCallback(() => {
    setForm((current) => ({
      ...current,
      voiceMessageEnabled: !current.voiceMessageEnabled,
    }));
  }, []);
  const updateTaskListScope = useCallback((taskListScope: ProcessorForm["taskListScope"]) => {
    setForm((current) => ({ ...current, taskListScope }));
  }, []);
  const toggleReplyMentionSender = useCallback(() => {
    setForm((current) => ({ ...current, replyMentionSender: !current.replyMentionSender }));
  }, []);
  const updateRules = useCallback((fields: ProcessorRuleFields) => {
    setForm((current) => ({ ...current, ...fields }));
  }, []);
  const selectedBotAppId = getProcessorReadAppId({
    identity: identities.read,
    bots,
    botId: form.botId,
  });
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
            speed: null,
            planMode: null,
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
      current.model === model
        ? current
        : { ...current, model, thinkingOptionId: null, speed: null, planMode: null },
    );
  }, []);
  const updateModeId = useCallback((modeId: string | null) => {
    setForm((current) => ({ ...current, modeId }));
  }, []);
  const updateThinkingOptionId = useCallback((thinkingOptionId: string | null) => {
    setForm((current) => ({ ...current, thinkingOptionId }));
  }, []);
  const save = useCallback(async () => {
    if (isSaving || processors.isMutating || archive.blocked) return;
    let createdProjectId: string | null = null;
    setIsSaving(true);
    try {
      setError(null);
      assertProcessorAnswerEvaluationSupported(form, supportsTaskAnswerEvaluations);
      if (!supportsRuleTrees) throw new Error("请更新宿主后再保存规则树");
      assertLarkMessageRuleInputSupported(form, supportsMessageRuleInput);
      buildTaskIdentityInput(form, supportsTaskIdentities);
      const archiveForm = {
        ...form,
        ...channelAutoArchiveDraftToForm(archive.value),
      };
      const validated = validateProcessorForm(
        archiveForm,
        projectMode,
        supportsBash,
        supportsBashAgent,
      );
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
      const input = buildProcessorInput({
        form: {
          ...form,
          ...channelAutoArchiveDraftToForm(archive.value),
        },
        scan: validated.scan,
        context: validated.context,
        cwd: resolvedCwd,
        projectId: resolvedProjectId,
        supportsTaskListScope,
        isEditing: Boolean(processor),
        archiveEdited: archive.dirty,
        supportsRuleTrees,
        supportsReplyMode,
        supportsTaskAnswerEvaluations,
        supportsTaskAnswerCardActions,
        supportsVoiceMessageToggle,
        supportsReplyMentionSender,
        supportsTaskIdentities,
      });
      if (!archive.supported) delete input.autoArchiveDays;
      if (!archive.deleteSupported) delete input.autoDeleteAgent;
      if (processor) await processors.update(processor.id, input);
      else await processors.create(input);
      await archive.invalidate();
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
    } finally {
      setIsSaving(false);
    }
  }, [
    archive,
    isSaving,
    client,
    form,
    newProjectName,
    onSaved,
    processor,
    processors,
    projectMode,
    selectedProjectId,
    removeProject,
    serverId,
    setHasHydratedWorkspaces,
    supportsDirectorylessProjects,
    supportsMessageRuleInput,
    supportsRuleTrees,
    supportsReplyMode,
    supportsTaskAnswerEvaluations,
    supportsTaskAnswerCardActions,
    supportsVoiceMessageToggle,
    supportsReplyMentionSender,
    supportsTaskListScope,
    supportsTaskIdentities,
    supportsBash,
    supportsBashAgent,
    upsertProject,
  ]);
  const savePressed = useCallback(() => void save(), [save]);
  const saveDisabled = useMemo(
    () =>
      isSaving ||
      processors.isMutating ||
      archive.blocked ||
      (form.processingType === "bash" && !supportsBash),
    [isSaving, processors.isMutating, archive.blocked, form.processingType, supportsBash],
  );

  const processorNameAssist = useMemo<
    import("@/plugins/text-assist").HostTextAssistOptions | undefined
  >(
    () => ({
      mode: "title_generate",
      label: "处理器名称",
      context: () => ({ extra: form.replyPrompt }),
    }),
    [form],
  );
  const assistScope = useMemo<import("@/plugins/text-assist").HostTextAssistOptions>(
    () => ({
      serverId,
      mode: "prompt_optimize",
      resetKey: processor?.id ?? "new",
      context: () => ({ purpose: "Lark group message processor", agentName: form.name }),
    }),
    [serverId, processor, form.name],
  );
  return (
    <HostTextAssistScope {...assistScope}>
      <SettingsSection title={processor ? "编辑群消息处理器" : "创建群消息处理器"}>
        <View style={styles.content}>
          <Field label="名称">
            <FormTextInput
              value={form.name}
              onChangeText={updateName}
              textAssist={processorNameAssist}
            />
          </Field>
          <ProcessorIdentityFields
            form={form}
            bots={bots}
            taskDirectory={taskDirectory}
            supported={supportsTaskIdentities}
            isSaving={isSaving}
            isMutating={processors.isMutating}
            onChange={setForm}
            onBotIdChange={updateBotId}
            botOptions={botOptions}
          />
          <LarkGroupMessageProcessorProcessingFields
            form={form}
            supportsBash={supportsBash}
            disabled={processors.isMutating}
            onTypeChange={updateProcessingType}
            onReplyPromptChange={updateReplyPrompt}
            onBashScriptChange={updateBashScript}
          />
          <BashRuleAgentHelp processingType={form.processingType} supported={supportsBashAgent} />
          {!supportsTaskIdentities ? (
            <LarkReplyModeField
              value={form.replyMode}
              onChange={updateReplyMode}
              supported={supportsReplyMode}
              disabled={isSaving}
            />
          ) : null}
          <LarkTaskResponseFields
            disabled={isSaving}
            evaluationEnabled={form.answerEvaluationEnabled}
            onEvaluationToggle={toggleAnswerEvaluation}
            evaluationSupported={supportsTaskAnswerEvaluations}
            mentionEnabled={form.replyMentionSender}
            onMentionToggle={toggleReplyMentionSender}
            mentionSupported={supportsReplyMentionSender}
            voiceEnabled={form.voiceMessageEnabled}
            onVoiceToggle={toggleVoiceMessage}
            voiceSupported={supportsVoiceMessageToggle}
          />
          <LarkTaskAnswerCardActionsField
            value={form.answerCardActions}
            sendingBot={taskAnswerCardBot(bots, identities.reply)}
            onChange={changeAnswerCardActions}
            supported={supportsTaskAnswerCardActions}
            disabled={isSaving}
            personal={identities.reply.type === "user"}
            bash={form.processingType === "bash"}
            evaluationEnabled={form.answerEvaluationEnabled}
          />
          {!hasCustomModelCandidates(form.modelScenarioId, form.models) ? (
            <>
              <SelectField
                label="模型提供方"
                value={effectiveProvider || null}
                selectedDisplay={optionDisplay(providerOptions, effectiveProvider || null)}
                options={providerOptions}
                onChange={updateProvider}
                disabled={locked}
                placeholder="选择模型提供方"
                emptyText="暂无可用模型提供方"
                searchable
              />
              <SelectField
                label="模型（可选）"
                value={effectiveModel || null}
                selectedDisplay={optionDisplay(modelOptions, effectiveModel || null)}
                options={modelOptions}
                onChange={updateModel}
                placeholder="选择模型"
                emptyText="该提供方暂无模型"
                disabled={modelDisabled}
                searchable
              />
            </>
          ) : null}
          <LarkAgentSettingsFields
            executionParameters={executionParameters}
            providerEntry={selectedProvider}
            model={effectiveModel || null}
            modeId={form.modeId}
            thinkingOptionId={form.thinkingOptionId}
            onModeChange={updateModeId}
            onThinkingChange={updateThinkingOptionId}
          />
          <ModelScenarioField
            serverId={serverId}
            value={form.modelScenarioId}
            disabled={isSaving}
            onChange={changeScenario}
            models={form.models}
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
          <AutoArchiveFields
            taskPolicy
            supported={archive.fieldsSupported}
            deleteSupported={archive.deleteSupported}
            value={archive.value}
            onChange={archive.onChange}
            disabled={isSaving || processors.isMutating}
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
          <LarkRuleTreeCompatibilityHint supported={supportsRuleTrees} />
          <LarkGroupMessageProcessorRulesFields
            fields={form}
            appId={selectedBotAppId}
            directory={taskDirectory.directory}
            bots={bots}
            resolveDirectoryUsers={taskDirectory.resolveUsers}
            resolveDirectoryChats={taskDirectory.resolveChats}
            disabled={[processors.isMutating, isSaving, !supportsRuleTrees].includes(true)}
            inputSupported={supportsMessageRuleInput}
            onChange={updateRules}
          />
          <ProcessorTextField
            label="机器人、用户最大对话轮次"
            hint="无论对方是机器人还是用户，每次自动处理计一轮，达到上限后停止。不同话题分别计数，私聊及无话题消息按会话双方累计；用户新消息不重置计数，24 小时无活动后重新计数。"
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
            loading={isSaving || processors.isMutating}
            disabled={saveDisabled}
            onPress={savePressed}
          >
            {processor ? "保存修改" : "创建群消息处理器"}
          </Button>
        </View>
      </SettingsSection>
    </HostTextAssistScope>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.spacing[3] },
  switchRow: { alignItems: "center", flexDirection: "row", justifyContent: "space-between" },
  inlineFields: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[3] },
}));
