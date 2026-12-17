import { LarkReplyModeField } from "./lark-reply-mode-field";
import { LarkSendModeField } from "./lark-send-mode-field";
import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type {
  LarkChannelBotStatus,
  LarkDirectory,
  LarkDirectoryChat,
  LarkDirectoryUser,
  LarkSubstituteMode,
} from "@getpaseo/protocol/messages";
import { DEFAULT_LARK_SUBSTITUTE_CUSTOM_PROMPT } from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { HostTextAssistScope } from "@/plugins/text-assist";
import {
  SelectField,
  type SelectFieldDisplay,
  type SelectFieldOption,
} from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { LarkTaskResponseFields } from "./lark-task-response-fields";
import { LarkTaskAnswerCardActionsField } from "./lark-task-answer-card-actions-field";
import { taskAnswerCardBot } from "./lark-task-answer-card-actions-model";
import { useAssistants } from "@/hooks/use-assistants";
import { registerProjectDescriptor } from "@/hooks/open-project";
import { useProjects } from "@/hooks/use-projects";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useTeams } from "@/hooks/use-teams";
import { LarkUserOAuthCard } from "@/projects/lark/lark-user-oauth-card";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useHostFeature } from "@/runtime/host-features";
import { assertLarkMessageRuleInputSupported } from "./lark-substitute-rule-form-model";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { useSessionStore } from "@/stores/session-store";
import { settingsStyles } from "@/styles/settings";
import {
  buildSubstituteModeInput,
  createSubstituteModeFormState,
  getLarkBotLabel,
  type LarkSubstituteModeFormState,
  TARGET_ASSISTANT_PREFIX,
  TARGET_TEAM_PREFIX,
  TARGET_WORKSPACE,
} from "./lark-substitute-mode-form-model";
import {
  LARK_SUBSTITUTE_REALTIME_DELAY_HINT,
  LARK_SUBSTITUTE_REALTIME_DELAY_LABEL,
  LARK_SUBSTITUTE_SCAN_EXCLUDE_RECENT_HINT,
} from "./lark-substitute-timing-copy";
import { LarkRuleTreeCompatibilityHint, LarkRuleTreeEditor } from "./lark-rule-tree-editor";
import { resolveLarkRuleFormTrees } from "./lark-rule-tree-form-model";
import {
  resolveSubstituteModeProject,
  rollbackSubstituteModeProject,
} from "./lark-substitute-mode-project";
import {
  LarkProjectBindingFields,
  type LarkProjectBindingMode,
} from "./lark-project-binding-fields";
import { resolveLarkProjectId } from "./lark-project-binding";
import { useLarkSubstituteModes } from "./use-lark-substitute-modes";
import { WeekdayMultiSelectField } from "./weekday-multi-select-field";
import { LarkTaskListScopeField } from "./lark-task-list-scope-field";
import { buildProviderOptions, buildModelOptions } from "./lark-agent-options";
import { LarkAgentSettingsFields } from "./lark-agent-settings-fields";
import {
  ModelScenarioField,
  useModelScenarioParameters,
  type ModelScenario,
} from "@/model-scenarios/model-scenario-field";
import { modelScenarioSelectionId } from "@/model-scenarios/model-scenario-controls";
import { SingleModelFields } from "@/model-scenarios/single-model-fields";
import {
  useExecutionParameterFields,
  type ExecutionParameterFieldsProps,
} from "@/model-scenarios/execution-parameter-fields";
import { LarkPromptSettingsFields } from "./lark-prompt-settings-fields";
import type { LarkPromptSettings } from "./lark-prompt-settings-form-model";
import { AutoArchiveFields } from "@/projects/config/auto-archive-fields";
import { channelAutoArchiveDraftToForm } from "@/projects/config/project-auto-archive";
import { useProjectAutoArchive } from "@/projects/config/use-project-auto-archive";
import { LarkTaskIdentityFields } from "./lark-task-identity-fields";
import { LarkSubstituteReplyChatFields } from "./lark-substitute-reply-chat-fields";
import { taskFormIdentities } from "./lark-task-identity-form";
import { useLarkTaskDirectory } from "./use-lark-task-directory";

const EMPTY_USERS: LarkDirectoryUser[] = [];
const EMPTY_CHATS: LarkDirectoryChat[] = [];

function getDirectoryUsers(directory: LarkDirectory | null): LarkDirectoryUser[] {
  return directory ? directory.users : EMPTY_USERS;
}

function getDirectoryChats(directory: LarkDirectory | null): LarkDirectoryChat[] {
  return directory ? directory.chats : EMPTY_CHATS;
}

function getBotAppId(bot: LarkChannelBotStatus | null): string {
  return bot ? (bot.appId ?? "") : "";
}

function optionDisplay<T extends string>(
  options: SelectFieldOption<T>[],
  value: T | null,
): SelectFieldDisplay | null {
  const option = options.find((entry) => entry.value === value);
  return option ? { label: option.label, description: option.description } : null;
}

function buildBotOptions(bots: LarkChannelBotStatus[]): SelectFieldOption<string>[] {
  return bots.map((bot) => ({
    id: bot.id,
    value: bot.id,
    label: getLarkBotLabel(bot),
    description: bot.appId ?? bot.id,
  }));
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
      description: "直接使用所选 Provider、模型和项目",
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

function buildProjectOptions(
  projects: ReturnType<typeof useProjects>["projects"],
  serverId: string,
): SelectFieldOption<string>[] {
  return projects.flatMap((project) => {
    const host = project.hosts.find(
      (entry) => entry.serverId === serverId && entry.isOnline && entry.repoRoot.trim(),
    );
    return host
      ? [
          {
            id: `${project.viewKey}:${host.repoRoot}`,
            value: host.repoRoot,
            label: project.projectCustomName ?? project.projectName,
            description: host.repoRoot,
          },
        ]
      : [];
  });
}

function useSubstituteModeForm(
  mode: LarkSubstituteMode | null | undefined,
  bots: LarkChannelBotStatus[],
) {
  const [form, setForm] = useState(() => createSubstituteModeFormState(mode, bots));
  const setPromptSettings = useCallback((settings: LarkPromptSettings) => {
    setForm((current) => ({ ...current, ...settings }));
  }, []);
  const updateField = useCallback(
    <K extends keyof LarkSubstituteModeFormState>(
      field: K,
      value: LarkSubstituteModeFormState[K],
    ) => {
      setForm((current) => ({ ...current, [field]: value }));
    },
    [],
  );
  const setName = useCallback((value: string) => updateField("name", value), [updateField]);
  const setEnabled = useCallback((value: boolean) => updateField("enabled", value), [updateField]);
  const setTaskListScope = useCallback(
    (value: LarkSubstituteModeFormState["taskListScope"]) => updateField("taskListScope", value),
    [updateField],
  );
  const setReplyMode = useCallback(
    (value: "thread" | "direct" | "quote") => updateField("replyMode", value),
    [updateField],
  );
  const setBotId = useCallback((value: string) => updateField("botId", value), [updateField]);
  const setSendMode = useCallback(
    (value: "auto" | "review") => updateField("sendMode", value),
    [updateField],
  );
  const setGroupScanEnabled = useCallback(
    (value: boolean) => updateField("groupScanEnabled", value),
    [updateField],
  );
  const setGroupScanIntervalMinutes = useCallback(
    (value: string) => updateField("groupScanIntervalMinutes", value),
    [updateField],
  );
  const setGroupScanLookbackMinutes = useCallback(
    (value: string) => updateField("groupScanLookbackMinutes", value),
    [updateField],
  );
  const setGroupScanExcludeRecentMinutes = useCallback(
    (value: string) => updateField("groupScanExcludeRecentMinutes", value),
    [updateField],
  );
  const setPrivateScanEnabled = useCallback(
    (value: boolean) => updateField("privateScanEnabled", value),
    [updateField],
  );
  const setPrivateScanIntervalMinutes = useCallback(
    (value: string) => updateField("privateScanIntervalMinutes", value),
    [updateField],
  );
  const setPrivateScanLookbackMinutes = useCallback(
    (value: string) => updateField("privateScanLookbackMinutes", value),
    [updateField],
  );
  const setPrivateScanExcludeRecentMinutes = useCallback(
    (value: string) => updateField("privateScanExcludeRecentMinutes", value),
    [updateField],
  );
  const setDisclosureEnabled = useCallback(
    (value: boolean) => updateField("disclosureEnabled", value),
    [updateField],
  );
  const toggleAnswerEvaluation = useCallback(
    () =>
      setForm((current) => ({
        ...current,
        answerEvaluationEnabled: !current.answerEvaluationEnabled,
      })),
    [],
  );
  const toggleVoiceMessage = useCallback(
    () =>
      setForm((current) => ({
        ...current,
        voiceMessageEnabled: !current.voiceMessageEnabled,
      })),
    [],
  );
  const toggleReplyMentionSender = useCallback(
    () => setForm((current) => ({ ...current, replyMentionSender: !current.replyMentionSender })),
    [],
  );
  const setDisclosurePrompt = useCallback(
    (value: string) => updateField("disclosurePrompt", value),
    [updateField],
  );
  const setCustomPrompt = useCallback(
    (value: string) => updateField("customPrompt", value),
    [updateField],
  );
  const setMaxBotDialogueRounds = useCallback(
    (value: string) => updateField("maxBotDialogueRounds", value),
    [updateField],
  );
  const setDelaySeconds = useCallback(
    (value: string) => updateField("delaySeconds", value),
    [updateField],
  );
  const setPrivatePreviousMessageCount = useCallback(
    (value: string) => updateField("privatePreviousMessageCount", value),
    [updateField],
  );
  const setGroupPreviousMessageCount = useCallback(
    (value: string) => updateField("groupPreviousMessageCount", value),
    [updateField],
  );
  const setGroupFollowingMessageCount = useCallback(
    (value: string) => updateField("groupFollowingMessageCount", value),
    [updateField],
  );
  const setWeekdays = useCallback(
    (value: number[]) => updateField("weekdays", value),
    [updateField],
  );
  const setStartTime = useCallback(
    (value: string) => updateField("startTime", value),
    [updateField],
  );
  const setEndTime = useCallback((value: string) => updateField("endTime", value), [updateField]);
  const setTimezone = useCallback((value: string) => updateField("timezone", value), [updateField]);
  const setAudienceAllowTree = useCallback(
    (value: LarkSubstituteModeFormState["audienceAllowTree"]) =>
      updateField("audienceAllowTree", value),
    [updateField],
  );
  const setAudienceDenyTree = useCallback(
    (value: LarkSubstituteModeFormState["audienceDenyTree"]) =>
      updateField("audienceDenyTree", value),
    [updateField],
  );
  const setMessageAllowTree = useCallback(
    (value: LarkSubstituteModeFormState["messageAllowTree"]) =>
      updateField("messageAllowTree", value),
    [updateField],
  );
  const setMessageDenyTree = useCallback(
    (value: LarkSubstituteModeFormState["messageDenyTree"]) =>
      updateField("messageDenyTree", value),
    [updateField],
  );
  const setTargetSelection = useCallback(
    (value: string) => updateField("targetSelection", value),
    [updateField],
  );
  const setProvider = useCallback((value: string) => {
    setForm((current) =>
      current.provider === value
        ? current
        : {
            ...current,
            provider: value,
            model: null,
            modeId: null,
            thinkingOptionId: null,
            speed: null,
            planMode: null,
          },
    );
  }, []);
  const setModel = useCallback((value: string) => {
    setForm((current) =>
      current.model === value
        ? current
        : {
            ...current,
            model: value,
            thinkingOptionId: null,
            speed: null,
            planMode: null,
          },
    );
  }, []);
  const setModeId = useCallback(
    (value: string | null) => updateField("modeId", value),
    [updateField],
  );
  const setThinkingOptionId = useCallback(
    (value: string | null) => updateField("thinkingOptionId", value),
    [updateField],
  );
  const setCwd = useCallback((value: string) => updateField("cwd", value), [updateField]);
  return {
    form,
    setForm,
    setPromptSettings,
    setName,
    setEnabled,
    setBotId,
    setGroupScanEnabled,
    setGroupScanIntervalMinutes,
    setGroupScanLookbackMinutes,
    setGroupScanExcludeRecentMinutes,
    setPrivateScanEnabled,
    setPrivateScanIntervalMinutes,
    setPrivateScanLookbackMinutes,
    setPrivateScanExcludeRecentMinutes,
    setDisclosureEnabled,
    toggleAnswerEvaluation,
    toggleVoiceMessage,
    toggleReplyMentionSender,
    setDisclosurePrompt,
    setCustomPrompt,
    setMaxBotDialogueRounds,
    setDelaySeconds,
    setPrivatePreviousMessageCount,
    setGroupPreviousMessageCount,
    setGroupFollowingMessageCount,
    setTaskListScope,
    setReplyMode,
    setSendMode,
    setWeekdays,
    setStartTime,
    setEndTime,
    setTimezone,
    setAudienceAllowTree,
    setAudienceDenyTree,
    setMessageAllowTree,
    setMessageDenyTree,
    setTargetSelection,
    setProvider,
    setModel,
    setModeId,
    setThinkingOptionId,
    setCwd,
  };
}

async function persistMode(
  modes: ReturnType<typeof useLarkSubstituteModes>,
  mode: LarkSubstituteMode | null | undefined,
  input: ReturnType<typeof buildSubstituteModeInput>,
): Promise<void> {
  if (mode) {
    await modes.update(mode.id, input);
    return;
  }
  await modes.create(input);
}

function AnswerIdentityField({
  visible,
  supportsTaskIdentities,
}: {
  visible: boolean | undefined;
  supportsTaskIdentities: boolean;
}) {
  if (supportsTaskIdentities || visible === false) return null;
  return (
    <Field
      label="回答身份"
      hint="替身用户固定为下方 OAuth 授权用户；群聊和私聊转发群均由机器人在话题中回答。"
    >
      <FormTextInput value="机器人身份" editable={false} />
    </Field>
  );
}

function SubstituteModeIdentityFields({
  controller,
  bots,
  taskDirectory,
  supported,
  isSaving,
  isMutating,
  botOptions,
  chats,
  resolveChats,
}: {
  controller: ReturnType<typeof useSubstituteModeForm>;
  bots: LarkChannelBotStatus[];
  taskDirectory: ReturnType<typeof useLarkTaskDirectory>;
  supported: boolean;
  isSaving: boolean;
  isMutating: boolean;
  botOptions: SelectFieldOption<string>[];
  chats: LarkDirectoryChat[];
  resolveChats: (appId: string, query: string) => Promise<LarkDirectoryChat[]>;
}) {
  const { form } = controller;
  return (
    <>
      {supported ? (
        <LarkTaskIdentityFields
          allowBotReply
          form={form}
          bots={bots}
          accounts={taskDirectory.accounts}
          disabled={isSaving || isMutating}
          onChange={controller.setForm}
        />
      ) : (
        <SelectField
          label="飞书机器人"
          value={form.botId}
          selectedDisplay={optionDisplay(botOptions, form.botId)}
          options={botOptions}
          onChange={controller.setBotId}
          placeholder="选择飞书机器人"
          emptyText="暂无可用飞书机器人"
        />
      )}
      {supported ? (
        <LarkSubstituteReplyChatFields
          form={form}
          bots={bots}
          chats={chats}
          resolveChats={resolveChats}
          disabled={isSaving || isMutating}
          onChange={controller.setForm}
        />
      ) : null}
      {taskDirectory.error ? (
        <Text style={settingsStyles.rowError}>{taskDirectory.error}</Text>
      ) : null}
    </>
  );
}

function SubstituteModeScanFields({
  controller,
}: {
  controller: ReturnType<typeof useSubstituteModeForm>;
}) {
  const { form } = controller;
  const identities = taskFormIdentities(form, true);
  const groupScanHint =
    identities.read.type === "user"
      ? "扫描个人账号可见或名单指定的群，仅补偿 @ 被替身用户的消息；仍需满足名单、时间和触发前缀。"
      : "扫描机器人已知或名单指定的群，补偿实时监听期间遗漏的 @ 授权替身用户消息；@ 机器人不会触发替身模式。";
  let privateScanHint =
    "授权用户未回复时，补偿扫描遗漏的私聊，并创建或复用包含授权用户、机器人和私聊用户的群聊。";
  if (
    identities.read.type === "user" &&
    identities.reply.type === "user" &&
    identities.read.accountId === identities.reply.accountId
  ) {
    privateScanHint = "授权用户未回复时，补偿扫描遗漏的私聊，在个人账号原会话回答。";
  } else if (identities.read.type === "user" || identities.reply.type === "user") {
    privateScanHint =
      "授权用户未回复时，补偿扫描遗漏的私聊，自动创建或复用替身群，由机器人转发原消息并回答。";
  }
  return (
    <>
      <View style={settingsStyles.card}>
        <View style={settingsStyles.row}>
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>主动监听私聊与群 @ 消息</Text>
            <Text style={settingsStyles.rowHint}>
              {identities.read.type === "user"
                ? "监听全部私聊，以及群内 @ 被替身用户的消息；其他群消息不处理。仍需满足名单、时间和触发前缀。"
                : "监听可读取的私聊；机器人在群内时，仅处理 @ 授权替身用户的群消息。@ 机器人和其他群消息不触发替身。"}
            </Text>
          </View>
          <Text style={styles.enabledStatus}>已启用</Text>
        </View>
      </View>
      <View style={styles.switchRow}>
        <View style={settingsStyles.rowContent}>
          <Text style={settingsStyles.rowTitle}>定时扫描群消息</Text>
          <Text style={settingsStyles.rowHint}>{groupScanHint}</Text>
        </View>
        <Switch
          value={form.groupScanEnabled}
          onValueChange={controller.setGroupScanEnabled}
          accessibilityLabel="定时扫描群消息"
        />
      </View>
      {form.groupScanEnabled ? (
        <View style={styles.inlineFields}>
          <Field label="群聊扫描间隔（分钟）">
            <FormTextInput
              value={form.groupScanIntervalMinutes}
              onChangeText={controller.setGroupScanIntervalMinutes}
              keyboardType="number-pad"
            />
          </Field>
          <Field label="群聊扫描范围（分钟）">
            <FormTextInput
              value={form.groupScanLookbackMinutes}
              onChangeText={controller.setGroupScanLookbackMinutes}
              keyboardType="number-pad"
            />
          </Field>
          <Field label="群聊排除最近（分钟）" hint={LARK_SUBSTITUTE_SCAN_EXCLUDE_RECENT_HINT}>
            <FormTextInput
              value={form.groupScanExcludeRecentMinutes}
              onChangeText={controller.setGroupScanExcludeRecentMinutes}
              keyboardType="number-pad"
            />
          </Field>
        </View>
      ) : null}
      <View style={styles.switchRow}>
        <View style={settingsStyles.rowContent}>
          <Text style={settingsStyles.rowTitle}>定时扫描新增私聊消息</Text>
          <Text style={settingsStyles.rowHint}>{privateScanHint}</Text>
        </View>
        <Switch
          value={form.privateScanEnabled}
          onValueChange={controller.setPrivateScanEnabled}
          accessibilityLabel="扫描新增私聊消息"
        />
      </View>
      {form.privateScanEnabled ? (
        <View style={styles.inlineFields}>
          <Field label="扫描间隔（分钟）">
            <FormTextInput
              value={form.privateScanIntervalMinutes}
              onChangeText={controller.setPrivateScanIntervalMinutes}
              keyboardType="number-pad"
            />
          </Field>
          <Field label="扫描范围（分钟）">
            <FormTextInput
              value={form.privateScanLookbackMinutes}
              onChangeText={controller.setPrivateScanLookbackMinutes}
              keyboardType="number-pad"
            />
          </Field>
          <Field label="排除最近（分钟）" hint={LARK_SUBSTITUTE_SCAN_EXCLUDE_RECENT_HINT}>
            <FormTextInput
              value={form.privateScanExcludeRecentMinutes}
              onChangeText={controller.setPrivateScanExcludeRecentMinutes}
              keyboardType="number-pad"
            />
          </Field>
        </View>
      ) : null}
    </>
  );
}

function LegacySubstituteReplyFields({
  controller,
  supportsTaskIdentities,
  supportsUnifiedTasks,
  supportsReplyMode,
  isSaving,
}: {
  controller: ReturnType<typeof useSubstituteModeForm>;
  supportsTaskIdentities: boolean;
  supportsUnifiedTasks: boolean;
  supportsReplyMode: boolean;
  isSaving: boolean;
}) {
  if (supportsTaskIdentities) return null;
  return (
    <>
      <LarkSendModeField
        value={controller.form.sendMode}
        onChange={controller.setSendMode}
        supported={supportsUnifiedTasks}
        disabled={isSaving}
      />
      <LarkReplyModeField
        value={controller.form.replyMode}
        onChange={controller.setReplyMode}
        supported={supportsReplyMode}
        disabled={isSaving}
      />
    </>
  );
}

export function LarkSubstituteModeEditor({
  serverId,
  bots,
  directory,
  resolveDirectoryUsers,
  resolveDirectoryChats,
  mode,
  onSaved,
  showAnswerIdentity,
}: {
  serverId: string;
  bots: LarkChannelBotStatus[];
  directory: LarkDirectory | null;
  resolveDirectoryUsers: (appId: string, emails: string[]) => Promise<LarkDirectoryUser[]>;
  resolveDirectoryChats: (appId: string, query: string) => Promise<LarkDirectoryChat[]>;
  mode?: LarkSubstituteMode | null;
  onSaved: () => void;
  showAnswerIdentity?: boolean;
}) {
  const modes = useLarkSubstituteModes(serverId);
  const client = useHostRuntimeClient(serverId);
  const assistants = useAssistants(serverId);
  const supportsTeams = useHostFeature(serverId, "teams");
  const supportsMessageRuleInput = useHostFeature(serverId, "larkMessageRuleInput");
  const supportsRuleTrees = useHostFeature(serverId, "larkRuleTrees");
  const supportsReplyMode = useHostFeature(serverId, "larkReplyMode");
  const supportsUnifiedTasks = useHostFeature(serverId, "larkUnifiedTasks");
  const supportsTaskAnswerEvaluations = useHostFeature(serverId, "larkTaskAnswerEvaluations");
  const supportsTaskAnswerCardActions = useHostFeature(serverId, "larkTaskAnswerCardActions");
  const supportsVoiceMessageToggle = useHostFeature(serverId, "larkVoiceMessageToggle");
  const supportsReplyMentionSender = useHostFeature(serverId, "larkReplyMentionSender");
  const supportsTaskListScope = useHostFeature(serverId, "larkTaskListScope");
  const supportsTaskIdentities = useHostFeature(serverId, "larkTaskIdentities");
  const supportsDirectorylessProjects = useHostFeature(serverId, "projectCreateDirectoryless");
  const teams = useTeams(serverId, { enabled: supportsTeams });
  const providers = useProvidersSnapshot(serverId);
  const { projects } = useProjects();
  const controller = useSubstituteModeForm(mode, bots);
  const changeAnswerCardActions = useCallback(
    (actions: LarkSubstituteModeFormState["answerCardActions"]) =>
      controller.setForm((current) => ({ ...current, answerCardActions: actions })),
    [controller],
  );
  const { form, setCwd } = controller;
  const identities = taskFormIdentities(form, true);
  const taskDirectory = useLarkTaskDirectory({
    serverId,
    supported: supportsTaskIdentities,
    identity: identities.read,
    directory,
    resolveUsers: resolveDirectoryUsers,
    resolveChats: resolveDirectoryChats,
  });
  const [projectMode, setProjectMode] = useState<LarkProjectBindingMode>(
    mode ? "existing" : "create",
  );
  const [newProjectName, setNewProjectName] = useState(mode?.name ?? form.name);
  const [newProjectNameEdited, setNewProjectNameEdited] = useState(false);
  const [newProjectNameRevision, setNewProjectNameRevision] = useState(0);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const selectedProjectId = resolveLarkProjectId(projects, serverId, form.cwd, mode?.target);
  const archive = useProjectAutoArchive({
    serverId,
    initialEnabled: form.autoArchiveAgent,
    initialDeleteAgent: form.autoDeleteAgent,
    initialDays: mode?.autoArchiveDays,
  });
  const upsertProject = useSessionStore((state) => state.upsertProject);
  const removeProject = useSessionStore((state) => state.removeProject);
  const setHasHydratedWorkspaces = useSessionStore((state) => state.setHasHydratedWorkspaces);
  const selectedBot = bots.find((bot) => bot.id === form.botId) ?? null;
  const botOptions = useMemo(() => buildBotOptions(bots), [bots]);
  const targetOptions = useMemo(
    () => buildTargetOptions(assistants.assistants, teams.teams),
    [assistants.assistants, teams.teams],
  );
  const providerEntries = useMemo(() => providers.entries ?? [], [providers.entries]);
  const providerOptionList = useMemo(
    () => buildProviderOptions(providerEntries),
    [providerEntries],
  );
  const {
    provider: effectiveProvider,
    model: effectiveModel,
    locked,
    modelDisabled,
  } = useModelScenarioParameters(serverId, form);
  const changeScenario = useCallback(
    (selectedScene: ModelScenario | null) =>
      controller.setForm((current) => ({
        ...current,
        modelScenarioId: modelScenarioSelectionId(selectedScene),
        provider: null,
        model: null,
        thinkingOptionId: null,
        speed: null,
        planMode: null,
      })),
    [controller],
  );
  const changeExecution = useCallback<ExecutionParameterFieldsProps["onChange"]>(
    (value) => controller.setForm((current) => ({ ...current, ...value })),
    [controller],
  );
  const executionParameters = useExecutionParameterFields({
    serverId,
    target: form,
    onChange: changeExecution,
  });
  const providerEntry =
    providerEntries.find((entry) => entry.provider === effectiveProvider) ?? null;
  const modelOptionList = useMemo(
    () => buildModelOptions(providerEntry?.models ?? []),
    [providerEntry?.models],
  );
  const projectOptionList = useMemo(
    () => buildProjectOptions(projects, serverId),
    [projects, serverId],
  );
  const directoryUsers = getDirectoryUsers(taskDirectory.directory);
  const directoryChats = getDirectoryChats(taskDirectory.directory);
  const selectedBotAppId =
    identities.read.type === "user" ? identities.read.accountId : getBotAppId(selectedBot);
  const ruleEditingDisabled = !selectedBotAppId;
  const audienceEditingDisabled = [ruleEditingDisabled, !supportsRuleTrees].includes(true);
  const messageEditingDisabled = [isSaving, !supportsRuleTrees].includes(true);
  const saveDisabled = useMemo(
    () => isSaving || modes.isMutating || archive.blocked,
    [isSaving, modes.isMutating, archive.blocked],
  );

  const handleSave = useCallback(async () => {
    if (isSaving || modes.isMutating || archive.blocked) return;
    setFormError(null);
    setIsSaving(true);
    let createdProjectId: string | null = null;
    let createdProjectCwd: string | null = null;
    try {
      assertLarkMessageRuleInputSupported(form, supportsMessageRuleInput);
      const baseInput = buildSubstituteModeInput({
        form: {
          ...form,
          ...channelAutoArchiveDraftToForm(archive.value),
        },
        selectedBot,
        mode,
        archiveEdited: archive.dirty,
        supportsRuleTrees,
        supportsReplyMode,
        supportsUnifiedTasks,
        supportsTaskAnswerEvaluations,
        supportsTaskAnswerCardActions,
        supportsVoiceMessageToggle,
        supportsReplyMentionSender,
        supportsTaskIdentities,
      });
      if (!supportsTaskListScope) delete baseInput.taskListScope;
      if (!archive.supported) delete baseInput.autoArchiveDays;
      if (!archive.deleteSupported) delete baseInput.autoDeleteAgent;
      const project = await resolveSubstituteModeProject({
        name: newProjectName,
        cwd: form.cwd,
        projectId: selectedProjectId,
        projectMode,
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
      });
      createdProjectId = project.createdProjectId;
      createdProjectCwd = project.createdProjectId ? project.cwd : null;
      await persistMode(modes, mode, {
        ...baseInput,
        target: {
          ...baseInput.target,
          cwd: project.cwd,
          projectId: project.projectId,
        },
      });
      await archive.invalidate();
      onSaved();
    } catch (error) {
      const rolledBack = await rollbackSubstituteModeProject({
        projectId: createdProjectId,
        client,
        unregisterProject: (projectId) => removeProject(serverId, projectId),
      });
      if (!rolledBack && createdProjectCwd) {
        setCwd(createdProjectCwd);
        setProjectMode("existing");
      }
      const message = error instanceof Error ? error.message : String(error);
      setFormError(
        rolledBack ? message : `${message}；自动创建的 Project 回滚失败，已保留并填入项目选项`,
      );
    } finally {
      setIsSaving(false);
    }
  }, [
    archive,
    client,
    form,
    isSaving,
    mode,
    modes,
    newProjectName,
    onSaved,
    projectMode,
    removeProject,
    selectedBot,
    selectedProjectId,
    serverId,
    setCwd,
    setHasHydratedWorkspaces,
    supportsDirectorylessProjects,
    supportsMessageRuleInput,
    supportsRuleTrees,
    supportsReplyMode,
    supportsUnifiedTasks,
    supportsTaskAnswerEvaluations,
    supportsTaskAnswerCardActions,
    supportsVoiceMessageToggle,
    supportsReplyMentionSender,
    supportsTaskListScope,
    supportsTaskIdentities,
    upsertProject,
  ]);
  const handleNameChange = useCallback(
    (value: string) => {
      controller.setName(value);
      if (!newProjectNameEdited) {
        setNewProjectName(value);
        if (projectMode === "create") {
          setNewProjectNameRevision((revision) => revision + 1);
        }
      }
      setFormError(null);
    },
    [controller, newProjectNameEdited, projectMode],
  );
  const handleProjectModeChange = useCallback(
    (value: LarkProjectBindingMode) => {
      setProjectMode(value);
      if (value === "create" && !newProjectNameEdited) {
        setNewProjectName(form.name);
        setNewProjectNameRevision((revision) => revision + 1);
      }
      setFormError(null);
    },
    [form.name, newProjectNameEdited],
  );
  const handleNewProjectNameChange = useCallback((value: string) => {
    setNewProjectName(value);
    setNewProjectNameEdited(true);
    setFormError(null);
  }, []);

  const substituteNameAssist = useMemo<
    import("@/plugins/text-assist").HostTextAssistOptions | undefined
  >(
    () => ({
      mode: "title_generate",
      label: "替身名称",
      context: () => ({ extra: form.customPrompt }),
    }),
    [form],
  );
  const replyDisclosureAssist = useMemo<
    import("@/plugins/text-assist").HostTextAssistOptions | undefined
  >(
    () => ({
      mode: "message_polish",
      label: "回答提示",
      context: { purpose: "Disclosure identifying AI substitute replies" },
    }),
    [],
  );
  const substitutePromptAssist = useMemo<
    import("@/plugins/text-assist").HostTextAssistOptions | undefined
  >(
    () => ({
      mode: "prompt_optimize",
      label: "替身提示词",
      context: { variables: ["message", "context", "lark_invocation_context"] },
    }),
    [],
  );
  const assistScope = useMemo<import("@/plugins/text-assist").HostTextAssistOptions>(
    () => ({
      serverId,
      mode: "prompt_optimize",
      resetKey: mode?.id ?? "new",
      context: () => ({ purpose: "Lark substitute", agentName: form.name }),
    }),
    [serverId, mode, form.name],
  );
  return (
    <HostTextAssistScope {...assistScope} style={styles.editor}>
      <SettingsSection title={mode ? "编辑替身模式" : "创建替身模式"}>
        <View style={styles.form}>
          <View style={styles.switchRow}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>启用替身模式</Text>
              <Text style={settingsStyles.rowHint}>仅在时间、名单和消息规则均通过时回答。</Text>
            </View>
            <Switch
              value={form.enabled}
              onValueChange={controller.setEnabled}
              accessibilityLabel="启用替身模式"
            />
          </View>
          <Field label="名称">
            <FormTextInput
              value={form.name}
              textAssist={substituteNameAssist}
              onChangeText={handleNameChange}
              placeholder="例如：工作时间替身"
            />
          </Field>
          <SubstituteModeIdentityFields
            controller={controller}
            bots={bots}
            taskDirectory={taskDirectory}
            supported={supportsTaskIdentities}
            isSaving={isSaving}
            isMutating={modes.isMutating}
            botOptions={botOptions}
            chats={getDirectoryChats(directory)}
            resolveChats={resolveDirectoryChats}
          />
          <LarkTaskListScopeField
            value={form.taskListScope}
            onChange={controller.setTaskListScope}
            supported={supportsTaskListScope}
          />
          <AnswerIdentityField
            supportsTaskIdentities={supportsTaskIdentities}
            visible={showAnswerIdentity}
          />
          <LegacySubstituteReplyFields
            controller={controller}
            supportsTaskIdentities={supportsTaskIdentities}
            supportsUnifiedTasks={supportsUnifiedTasks}
            supportsReplyMode={supportsReplyMode}
            isSaving={isSaving}
          />
          <LarkTaskResponseFields
            disabled={isSaving}
            evaluationEnabled={form.answerEvaluationEnabled}
            onEvaluationToggle={controller.toggleAnswerEvaluation}
            evaluationSupported={supportsTaskAnswerEvaluations}
            mentionEnabled={form.replyMentionSender}
            onMentionToggle={controller.toggleReplyMentionSender}
            mentionSupported={supportsReplyMentionSender}
            voiceEnabled={form.voiceMessageEnabled}
            onVoiceToggle={controller.toggleVoiceMessage}
            voiceSupported={supportsVoiceMessageToggle}
          />
          <LarkTaskAnswerCardActionsField
            value={form.answerCardActions}
            sendingBot={taskAnswerCardBot(bots, identities.reply)}
            onChange={changeAnswerCardActions}
            supported={supportsTaskAnswerCardActions}
            disabled={isSaving}
            personal={identities.reply.type === "user"}
            evaluationEnabled={form.answerEvaluationEnabled}
          />
          <SubstituteModeScanFields controller={controller} />
          <View style={styles.switchRow}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>携带机器人回答提示</Text>
              <Text style={settingsStyles.rowHint}>关闭后会移除模型自行生成的替身提示。</Text>
            </View>
            <Switch
              value={form.disclosureEnabled}
              onValueChange={controller.setDisclosureEnabled}
              accessibilityLabel="携带机器人回答提示"
            />
          </View>
          {form.disclosureEnabled ? (
            <Field label="回答提示">
              <FormTextInput
                value={form.disclosurePrompt}
                textAssist={replyDisclosureAssist}
                onChangeText={controller.setDisclosurePrompt}
                placeholder="【机器人代答】"
              />
            </Field>
          ) : null}
          <Field label="替身提示词" hint="作为该替身模式的附加系统要求发送给 Agent。">
            <FormTextInput
              value={form.customPrompt}
              textAssist={substitutePromptAssist}
              onChangeText={controller.setCustomPrompt}
              placeholder={DEFAULT_LARK_SUBSTITUTE_CUSTOM_PROMPT}
              multiline
            />
          </Field>
          <LarkPromptSettingsFields
            serverId={serverId}
            settings={form}
            onChange={controller.setPromptSettings}
            disabled={isSaving || modes.isMutating}
          />
          <Field
            label="机器人、用户最大对话轮次"
            hint="无论对方是机器人还是用户，每次自动处理计一轮，达到上限后停止。不同话题分别计数，私聊及无话题消息按会话双方累计；用户新消息不重置计数，24 小时无活动后重新计数。"
          >
            <FormTextInput
              value={form.maxBotDialogueRounds}
              onChangeText={controller.setMaxBotDialogueRounds}
              keyboardType="number-pad"
              accessibilityLabel="机器人、用户最大对话轮次"
            />
          </Field>
          <Field
            label={LARK_SUBSTITUTE_REALTIME_DELAY_LABEL}
            hint={LARK_SUBSTITUTE_REALTIME_DELAY_HINT}
          >
            <FormTextInput
              value={form.delaySeconds}
              onChangeText={controller.setDelaySeconds}
              keyboardType="number-pad"
            />
          </Field>
          <View style={styles.inlineFields}>
            <Field
              label="私聊获取前文消息数"
              hint="仅用于显式 {{context}}，以等待窗口内最后一条消息为问题读取此前消息。"
            >
              <FormTextInput
                value={form.privatePreviousMessageCount}
                onChangeText={controller.setPrivatePreviousMessageCount}
                keyboardType="number-pad"
              />
            </Field>
            <Field label="群聊获取前文消息数">
              <FormTextInput
                value={form.groupPreviousMessageCount}
                onChangeText={controller.setGroupPreviousMessageCount}
                keyboardType="number-pad"
              />
            </Field>
            <Field label="群聊获取后文消息数">
              <FormTextInput
                value={form.groupFollowingMessageCount}
                onChangeText={controller.setGroupFollowingMessageCount}
                keyboardType="number-pad"
              />
            </Field>
          </View>
          <Text style={settingsStyles.rowTitle}>生效时间段（留空表示全天）</Text>
          <View style={styles.inlineFields}>
            <WeekdayMultiSelectField value={form.weekdays} onChange={controller.setWeekdays} />
            <Field label="开始时间">
              <FormTextInput
                value={form.startTime}
                onChangeText={controller.setStartTime}
                placeholder="09:00"
              />
            </Field>
            <Field label="结束时间">
              <FormTextInput
                value={form.endTime}
                onChangeText={controller.setEndTime}
                placeholder="18:00"
              />
            </Field>
            <Field label="时区">
              <FormTextInput value={form.timezone} onChangeText={controller.setTimezone} />
            </Field>
          </View>
          <LarkRuleTreeCompatibilityHint supported={supportsRuleTrees} />
          <LarkRuleTreeEditor
            label="用户/群白名单"
            hint="满足条件才回答；或表示任一满足，且表示全部满足。未配置时不回答"
            tree={resolveLarkRuleFormTrees(form).audienceAllowTree}
            stage="audience"
            appId={selectedBotAppId}
            users={directoryUsers}
            chats={directoryChats}
            bots={bots}
            resolveUsers={taskDirectory.resolveUsers}
            resolveChats={taskDirectory.resolveChats}
            disabled={audienceEditingDisabled}
            onChange={controller.setAudienceAllowTree}
          />
          <LarkRuleTreeEditor
            label="用户/群黑名单"
            hint="满足条件即不回答，黑名单优先于白名单"
            tree={resolveLarkRuleFormTrees(form).audienceDenyTree}
            stage="audience"
            appId={selectedBotAppId}
            users={directoryUsers}
            chats={directoryChats}
            bots={bots}
            resolveUsers={taskDirectory.resolveUsers}
            resolveChats={taskDirectory.resolveChats}
            disabled={audienceEditingDisabled}
            onChange={controller.setAudienceDenyTree}
          />
          <LarkRuleTreeEditor
            label="消息白名单"
            hint="配置后消息必须满足条件；未配置时不额外限制消息"
            tree={resolveLarkRuleFormTrees(form).messageAllowTree}
            stage="message"
            disabled={messageEditingDisabled}
            inputSupported={supportsMessageRuleInput}
            onChange={controller.setMessageAllowTree}
          />
          <LarkRuleTreeEditor
            label="消息黑名单"
            hint="满足条件即不回答，黑名单优先于白名单"
            tree={resolveLarkRuleFormTrees(form).messageDenyTree}
            stage="message"
            disabled={messageEditingDisabled}
            inputSupported={supportsMessageRuleInput}
            onChange={controller.setMessageDenyTree}
          />
          <SingleModelFields scenarioId={form.modelScenarioId} models={form.models}>
            <SelectField
              label="模型提供方"
              value={effectiveProvider}
              selectedDisplay={optionDisplay(providerOptionList, effectiveProvider)}
              options={providerOptionList}
              onChange={controller.setProvider}
              disabled={locked}
              placeholder="选择模型提供方"
              emptyText="暂无可用模型提供方"
              searchable
            />
            <SelectField
              label="模型"
              value={effectiveModel}
              selectedDisplay={optionDisplay(modelOptionList, effectiveModel)}
              options={modelOptionList}
              onChange={controller.setModel}
              placeholder="选择模型"
              emptyText="该提供方暂无模型"
              searchable
              disabled={modelDisabled}
            />
          </SingleModelFields>
          <LarkAgentSettingsFields
            executionParameters={executionParameters}
            providerEntry={providerEntry}
            model={effectiveModel}
            modeId={form.modeId}
            thinkingOptionId={form.thinkingOptionId}
            onModeChange={controller.setModeId}
            onThinkingChange={controller.setThinkingOptionId}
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
            onChange={controller.setTargetSelection}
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
            projectOptions={projectOptionList}
            selectedProjectDisplay={optionDisplay(projectOptionList, form.cwd || null)}
            defaultNameDescription="默认与替身模式名称相同"
            testIDPrefix="lark-substitute"
            onModeChange={handleProjectModeChange}
            onCwdChange={controller.setCwd}
            onNewProjectNameChange={handleNewProjectNameChange}
          />
          <AutoArchiveFields
            taskPolicy
            supported={archive.fieldsSupported}
            deleteSupported={archive.deleteSupported}
            value={archive.value}
            onChange={archive.onChange}
            disabled={isSaving || modes.isMutating}
          />
          {formError ? <Text style={settingsStyles.rowError}>{formError}</Text> : null}
          <Button
            variant="default"
            onPress={handleSave}
            loading={isSaving || modes.isMutating}
            disabled={saveDisabled}
          >
            {mode ? "保存修改" : "创建替身模式"}
          </Button>
        </View>
      </SettingsSection>
      {identities.read.type === "bot" && selectedBotAppId ? (
        <LarkUserOAuthCard serverId={serverId} appId={selectedBotAppId} />
      ) : null}
    </HostTextAssistScope>
  );
}

const styles = StyleSheet.create((theme) => ({
  editor: {
    gap: theme.spacing[6],
  },
  form: {
    gap: theme.spacing[4],
  },
  switchRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: theme.spacing[3],
  },
  inlineFields: {
    gap: theme.spacing[3],
  },
  enabledStatus: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
