import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { LarkTaskAnswerCardActionsField } from "./lark-task-answer-card-actions-field";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { LarkChannelBotStatus } from "@getpaseo/protocol/messages";
import type { LarkCommandConfig } from "@getpaseo/protocol/channel/lark/command-types";
import type { LarkCommandForm } from "./lark-command-form";
import {
  larkTaskIdentityKey,
  type LarkTaskIdentity,
} from "@getpaseo/protocol/channel/lark/task-identity";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { useProjects } from "@/hooks/use-projects";
import { useAssistants } from "@/hooks/use-assistants";
import { useTeams } from "@/hooks/use-teams";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { registerProjectDescriptor } from "@/hooks/open-project";
import { useSessionStore } from "@/stores/session-store";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { settingsStyles } from "@/styles/settings";
import { resolveLarkProjectId } from "./lark-project-binding";
import {
  openLarkCommandForm,
  saveLarkCommandForm,
  LarkCommandProjectRollbackError,
  larkCommandIdentity,
  resolveLarkCommandIdentityStatus,
} from "./lark-command-form";
import {
  LARK_COMMAND_UPGRADE_HINT,
  LARK_USER_COMMAND_UPGRADE_HINT,
  LARK_COMMAND_INHERIT_UPGRADE_HINT,
  useLarkCommands,
} from "./use-lark-commands";
import { useLarkUserIdentity } from "./use-lark-user-identity";
import { LarkCommandTargetFields, LarkCommandTargetPreview } from "./lark-command-target-fields";
import { larkCommandDisplay } from "./lark-command-display";
import { larkCommandErrorMessage } from "./lark-command-error";
import { LarkCommandSettingsFields, larkCommandSaveDisabled } from "./lark-command-settings-fields";

interface EditorProps {
  serverId: string;
  bots: LarkChannelBotStatus[];
  config?: LarkCommandConfig | null;
  initialIdentity?: LarkTaskIdentity;
  onSaved: () => void;
  onCancel: () => void;
}
const TARGET_MODES = [
  { id: "inherit", value: "inherit" as const, label: "继承机器人当前配置" },
  { id: "custom", value: "custom" as const, label: "独立配置" },
];
export function LarkCommandEditPage(props: EditorProps) {
  if (!props.config)
    return <Text style={settingsStyles.rowHint}>指令任务不存在，请返回列表重新选择。</Text>;
  return <LarkCommandEditor {...props} />;
}
export function LarkCommandEditor(props: EditorProps) {
  const commands = useLarkCommands(props.serverId);
  const users = useLarkUserIdentity(props.serverId, commands.supported && commands.userSupported);
  if (!commands.supported)
    return <Text style={settingsStyles.rowHint}>{LARK_COMMAND_UPGRADE_HINT}</Text>;
  if (users.loading) return <Text style={settingsStyles.rowHint}>正在读取执行身份…</Text>;
  return (
    <LoadedCommandEditor
      key={`${props.serverId}:${props.config?.id ?? "new"}`}
      {...props}
      commands={commands}
      users={users}
    />
  );
}
function LoadedCommandEditor({
  serverId,
  bots,
  config = null,
  initialIdentity,
  onSaved,
  onCancel,
  commands,
  users,
}: EditorProps & {
  commands: ReturnType<typeof useLarkCommands>;
  users: ReturnType<typeof useLarkUserIdentity>;
}) {
  const client = useHostRuntimeClient(serverId);
  const supportsDirectorylessProjects = useHostFeature(serverId, "projectCreateDirectoryless");
  const supportsBash = useHostFeature(serverId, "larkCommandBash");
  const supportsPromptSettings = useHostFeature(serverId, "larkActiveTaskPromptSettings");
  const supportsTaskAnswerCardActions = useHostFeature(serverId, "larkTaskAnswerCardActions");
  const { projects } = useProjects();
  const { assistants } = useAssistants(serverId);
  const { teams } = useTeams(serverId);
  const identityOptions = [
    ...bots.map((bot) => ({
      id: `bot:${bot.id}`,
      value: `bot:${bot.id}`,
      label: `机器人 · ${bot.name || bot.id}`,
    })),
    ...(commands.userSupported
      ? users.accounts.map((account) => ({
          id: `user:${account.id}`,
          value: `user:${account.id}`,
          label: `个人账号 · ${account.name || account.id}`,
        }))
      : []),
  ];
  const [model] = useState(() => {
    const bot = bots[0];
    const account = commands.userSupported ? users.accounts[0] : undefined;
    const identity =
      initialIdentity ??
      (bot
        ? { type: "bot" as const, botId: bot.id }
        : { type: "user" as const, accountId: account?.id ?? "" });
    const selectedAccount =
      identity.type === "user"
        ? users.accounts.find((entry) => entry.id === identity.accountId)
        : null;
    const instance = openLarkCommandForm({
      config,
      botId: bot?.id ?? "",
      identity,
      bots,
      enabled: identity.type === "bot" || selectedAccount?.state === "connected",
      displays: {
        identity: identityOptions.find(
          (option) =>
            option.value === larkTaskIdentityKey(config ? larkCommandIdentity(config) : identity),
        ) ?? { label: larkTaskIdentityKey(config ? larkCommandIdentity(config) : identity) },
      },
    });
    if (!config && !commands.inheritanceSupported) instance.setTargetMode("custom");
    return instance;
  });
  const state = useSyncExternalStore(model.subscribe, model.getState, model.getState);
  const { form, effective } = state;
  useEffect(() => model.applyBots(bots), [model, bots]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const providers = useProvidersSnapshot(serverId, {
    cwd: form.cwd || null,
    enabled: commands.supported,
  });
  const projectOptions = useMemo(
    () =>
      projects.flatMap((project) => {
        const host = project.hosts.find(
          (entry) => entry.serverId === serverId && entry.isOnline && entry.repoRoot.trim(),
        );
        return host
          ? [
              {
                id: project.viewKey,
                value: host.repoRoot,
                label: project.projectCustomName ?? project.projectName,
                description: host.repoRoot,
              },
            ]
          : [];
      }),
    [projects, serverId],
  );
  const targetOptions = useMemo(
    () => [
      { id: "workspace", value: "workspace", label: "独立 Agent" },
      ...assistants.map((assistant) => ({
        id: `assistant:${assistant.id}`,
        value: `assistant:${assistant.id}`,
        label: `助手 · ${assistant.name}`,
      })),
      ...teams.map((team) => ({
        id: `team:${team.id}`,
        value: `team:${team.id}`,
        label: `团队 · ${team.name}`,
      })),
    ],
    [assistants, teams],
  );
  const fields = useMemo(
    () => ({
      name: (value: string) => model.setField("name", value),
      description: (value: string) => model.setField("description", value),
      command: (value: string) => model.setField("command", value),
      prompt: (value: string) => model.setField("prompt", value),
      replySignature: (value: string) => model.setField("replySignature", value),
      enabled: (value: boolean) => model.setField("enabled", value),
      processingType: (value: "ai" | "bash") => {
        if (value !== "bash" || supportsBash) model.setField("processingType", value);
      },
      bashScript: (value: string) => model.setField("bashScript", value),
      promptSettings: (value: import("./lark-prompt-settings-form-model").LarkPromptSettings) => {
        model.setField("promptVariables", value.promptVariables);
        model.setField("includeCurrentMessage", value.includeCurrentMessage);
        model.setField("includeInvocationContext", value.includeInvocationContext);
      },
    }),
    [model, supportsBash],
  );
  const identityValue = larkTaskIdentityKey(form.identity);
  const toggleReplyMention = useCallback(
    () => model.setField("replyMentionSender", model.getState().form.replyMentionSender === false),
    [model],
  );
  const account = users.accounts.find(
    (entry) => form.identity.type === "user" && entry.id === form.identity.accountId,
  );
  const bot = bots.find(
    (entry) => form.identity.type === "bot" && entry.id === form.identity.botId,
  );
  const changeAnswerCardActions = useCallback(
    (actions: LarkCommandForm["answerCardActions"]) => model.setField("answerCardActions", actions),
    [model],
  );
  const identityStatus = resolveLarkCommandIdentityStatus(
    form.identity,
    bots,
    users.accounts,
    commands.userSupported,
  );
  const identity = useCallback(
    (value: string, selected?: { label: string }) => {
      try {
        model.setIdentity(
          value.startsWith("bot:")
            ? { type: "bot", botId: value.slice(4) }
            : { type: "user", accountId: value.slice(5) },
          selected ?? { label: value },
        );
        setError(null);
      } catch (reason) {
        setError(larkCommandErrorMessage(reason));
      }
    },
    [model],
  );
  const targetMode = useCallback(
    (value: "inherit" | "custom") => {
      try {
        model.setTargetMode(value);
        setError(null);
      } catch (reason) {
        setError(larkCommandErrorMessage(reason));
      }
    },
    [model],
  );
  const upsertProject = useSessionStore((store) => store.upsertProject);
  const removeProject = useSessionStore((store) => store.removeProject);
  const setHasHydratedWorkspaces = useSessionStore((store) => store.setHasHydratedWorkspaces);
  const save = useCallback(() => {
    if (pending.current || !commands.supported || !commands.connected) return;
    pending.current = true;
    setSaving(true);
    setError(null);
    void (async () => {
      try {
        if (form.identity.type === "bot" && !bot)
          throw new Error("所选机器人已删除，请重新选择机器人。");
        if (form.identity.type === "user") {
          if (!commands.userSupported) throw new Error(LARK_USER_COMMAND_UPGRADE_HINT);
          if (!account) throw new Error("所选个人账号不存在，请添加或重新选择个人账号。");
          if (form.enabled && account.state !== "connected")
            throw new Error("个人账号未连接，请重新登录后启用，或关闭启用开关保存停用配置。");
        }
        if (form.targetMode === "inherit" && !commands.inheritanceSupported)
          throw new Error(LARK_COMMAND_INHERIT_UPGRADE_HINT);
        await saveLarkCommandForm({
          form,
          projectId: resolveLarkProjectId(projects, serverId, form.cwd, form.target),
          client,
          supportsDirectorylessProjects,
          supportsTaskAnswerCardActions,
          registerProject: (project) =>
            registerProjectDescriptor({
              serverId,
              project,
              upsertProject,
              setHasHydratedWorkspaces,
            }),
          unregisterProject: (projectId) => removeProject(serverId, projectId),
          persist: (input) => (config ? commands.update(config.id, input) : commands.create(input)),
        });
        if (active.current) onSaved();
      } catch (reason) {
        if (!active.current) return;
        if (reason instanceof LarkCommandProjectRollbackError)
          model.replace({
            ...model.getState().form,
            projectMode: "existing",
            cwd: reason.binding.cwd,
            target: { ...model.getState().form.target, ...reason.binding, workspaceId: null },
          });
        setError(larkCommandErrorMessage(reason));
      } finally {
        pending.current = false;
        if (active.current) setSaving(false);
      }
    })();
  }, [
    commands,
    form,
    projects,
    serverId,
    config,
    client,
    supportsDirectorylessProjects,
    upsertProject,
    supportsTaskAnswerCardActions,
    setHasHydratedWorkspaces,
    removeProject,
    onSaved,
    model,
    bot,
    account,
  ]);
  const disabled = saving || commands.isMutating || !commands.connected;
  const saveDisabled = larkCommandSaveDisabled(disabled, form, supportsBash);
  const modeOptions =
    form.identity.type === "bot" && commands.inheritanceSupported
      ? TARGET_MODES
      : TARGET_MODES.slice(1);
  const projectName = projectOptions.find(
    (option) => option.value === effective?.target.cwd,
  )?.label;
  return (
    <SettingsSection title={config ? "编辑指令任务" : "新增指令任务"}>
      <View style={styles.form} testID="lark-command-editor">
        <Text style={settingsStyles.rowHint}>
          仅本人手动发送匹配的 /指令，无需
          @；未知指令和他人消息不创建后续任务。每条匹配消息创建独立任务。
        </Text>
        <SelectField
          label="执行身份"
          value={identityValue}
          options={identityOptions}
          selectedDisplay={larkCommandDisplay(
            identityOptions,
            identityValue,
            state.displays.identity,
          )}
          onChange={identity}
          placeholder="选择执行身份"
          emptyText="暂无机器人或个人账号，请先添加身份"
          disabled={disabled}
          testID="lark-command-identity"
        />
        <Text style={settingsStyles.rowHint}>
          连接状态：
          {identityStatus.connection}
        </Text>
        {identityStatus.error ? (
          <Text style={settingsStyles.rowError}>{identityStatus.error}</Text>
        ) : null}
        <SelectField
          label="目标配置方式"
          value={form.targetMode}
          options={modeOptions}
          selectedDisplay={TARGET_MODES.find((option) => option.value === form.targetMode) ?? null}
          onChange={targetMode}
          placeholder="选择目标配置方式"
          emptyText="暂无配置方式"
          disabled={disabled}
          testID="lark-command-target-mode"
        />
        {!commands.inheritanceSupported && form.identity.type === "bot" ? (
          <Text style={settingsStyles.rowHint}>{LARK_COMMAND_INHERIT_UPGRADE_HINT}</Text>
        ) : null}
        <LarkCommandTargetPreview
          serverId={serverId}
          effective={effective}
          projectName={projectName}
          processingType={form.processingType}
        />
        {form.processingType === "ai" && form.identity.type === "bot" && effective ? (
          <Text style={settingsStyles.rowHint}>
            回答评价：{effective.answerEvaluationEnabled ? "开启" : "关闭"}
          </Text>
        ) : null}
        <Field label="配置名称">
          <FormTextInput
            initialValue={form.name}
            onChangeText={fields.name}
            placeholder="例如：生成日报"
            editable={!disabled}
          />
        </Field>
        <Field label="描述">
          <FormTextInput
            initialValue={form.description}
            onChangeText={fields.description}
            multiline
            placeholder="说明指令任务用途"
            editable={!disabled}
          />
        </Field>
        <Field label="指令名" hint="字母开头，长度 1 至 32，可包含数字、下划线和短横线。">
          <FormTextInput
            initialValue={form.command}
            onChangeText={fields.command}
            placeholder="/c1"
            editable={!disabled}
          />
        </Field>
        <Field label="启用指令任务">
          <Switch
            value={form.enabled}
            onValueChange={fields.enabled}
            accessibilityLabel="启用指令任务"
            disabled={disabled}
          />
        </Field>
        <LarkCommandSettingsFields
          serverId={serverId}
          form={form}
          supportsBash={supportsBash}
          supportsPromptSettings={supportsPromptSettings}
          disabled={disabled}
          supported={commands.supported}
          fields={fields}
          toggleReplyMention={toggleReplyMention}
        />
        <LarkTaskAnswerCardActionsField
          value={form.answerCardActions}
          sendingBot={bot}
          onChange={changeAnswerCardActions}
          supported={supportsTaskAnswerCardActions}
          disabled={disabled}
          personal={form.identity.type === "user"}
          bash={form.processingType === "bash"}
          evaluationPolicy={effective}
        />
        {form.targetMode === "custom" ? (
          <LarkCommandTargetFields
            serverId={serverId}
            key={identityValue}
            model={model}
            state={state}
            projectOptions={projectOptions}
            targetOptions={targetOptions}
            entries={providers.entries ?? []}
            supportsDirectorylessProjects={supportsDirectorylessProjects}
            disabled={disabled}
          />
        ) : null}
        <EditorFeedback
          connected={commands.connected}
          error={error}
          commandError={commands.error}
          providerError={providers.error}
          userError={users.error}
        />
        <View style={styles.actions}>
          <Button
            onPress={save}
            disabled={saveDisabled}
            loading={saving}
            testID="lark-command-save"
          >
            保存指令任务
          </Button>
          <Button variant="outline" onPress={onCancel} disabled={saving}>
            取消
          </Button>
        </View>
      </View>
    </SettingsSection>
  );
}
function EditorFeedback({
  connected,
  error,
  commandError,
  providerError,
  userError,
}: {
  connected: boolean;
  error: string | null;
  commandError: unknown;
  providerError: unknown;
  userError: unknown;
}) {
  return (
    <>
      {!connected ? <Text style={settingsStyles.rowError}>主机未连接，请连接后重试。</Text> : null}
      {userError ? (
        <Text style={settingsStyles.rowError}>{larkCommandErrorMessage(userError)}</Text>
      ) : null}
      {providerError ? (
        <Text style={settingsStyles.rowError}>{larkCommandErrorMessage(providerError)}</Text>
      ) : null}
      {error || commandError ? (
        <Text style={settingsStyles.rowError}>
          {error ?? larkCommandErrorMessage(commandError)}
        </Text>
      ) : null}
    </>
  );
}
const styles = StyleSheet.create({
  form: { gap: 16, paddingVertical: 8 },
  actions: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
});
