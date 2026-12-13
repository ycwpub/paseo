import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { LarkChannelBotStatus } from "@getpaseo/protocol/messages";
import type { LarkCommandConfig } from "@getpaseo/protocol/channel/lark/command-types";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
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
import { LarkProjectBindingFields } from "./lark-project-binding-fields";
import { resolveLarkProjectId } from "./lark-project-binding";
import { LarkAgentSettingsFields } from "./lark-agent-settings-fields";
import { buildProviderOptions, buildModelOptions } from "./lark-agent-options";
import {
  createLarkCommandForm,
  changeLarkCommandProvider,
  saveLarkCommandForm,
  LarkCommandProjectRollbackError,
  type LarkCommandForm,
} from "./lark-command-form";
import { LARK_COMMAND_UPGRADE_HINT, useLarkCommands } from "./use-lark-commands";
import { larkCommandErrorMessage } from "./lark-command-error";

function display(options: SelectFieldOption<string>[], value: string | null) {
  return (
    options.find((option) => option.value === value) ??
    (value ? { label: value, description: "保留当前配置" } : null)
  );
}

function targetSelection(target: LarkCommandForm["target"]): string {
  if (target.kind === "assistant") return `assistant:${target.assistantId}`;
  if (target.kind === "team") return `team:${target.teamId}`;
  return "workspace";
}

function targetFromSelection(value: string, cwd: string): LarkCommandForm["target"] {
  const common = { cwd: cwd || null, workspaceId: null };
  if (value.startsWith("assistant:"))
    return { ...common, kind: "assistant", assistantId: value.slice(10) };
  if (value.startsWith("team:")) return { ...common, kind: "team", teamId: value.slice(5) };
  return { ...common, kind: "workspace" };
}

export function LarkCommandEditPage(props: {
  serverId: string;
  bots: LarkChannelBotStatus[];
  config: LarkCommandConfig | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  if (!props.config)
    return <Text style={settingsStyles.rowHint}>指令任务不存在，请返回列表重新选择。</Text>;
  return <LarkCommandEditor {...props} />;
}

export function LarkCommandEditor({
  serverId,
  bots,
  config = null,
  onSaved,
  onCancel,
}: {
  serverId: string;
  bots: LarkChannelBotStatus[];
  config?: LarkCommandConfig | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const commands = useLarkCommands(serverId);
  const client = useHostRuntimeClient(serverId);
  const supportsDirectorylessProjects = useHostFeature(serverId, "projectCreateDirectoryless");
  const { projects } = useProjects();
  const { assistants } = useAssistants(serverId);
  const { teams } = useTeams(serverId);
  const [form, setForm] = useState(() => createLarkCommandForm(config, bots[0]?.id ?? ""));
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
  const providerOptions = useMemo(
    () => buildProviderOptions(providers.entries ?? []),
    [providers.entries],
  );
  const providerEntry =
    providers.entries?.find((entry) => entry.provider === form.provider) ?? null;
  const modelOptions = useMemo(
    () => buildModelOptions(providerEntry?.models ?? []),
    [providerEntry],
  );
  const botOptions = useMemo(
    () => bots.map((bot) => ({ id: bot.id, value: bot.id, label: bot.name || bot.id })),
    [bots],
  );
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
  const targetValue = targetSelection(form.target);
  const update = useCallback(
    <K extends keyof LarkCommandForm>(key: K, value: LarkCommandForm[K]) =>
      setForm((current) => ({ ...current, [key]: value })),
    [],
  );
  const name = useCallback((value: string) => update("name", value), [update]);
  const description = useCallback((value: string) => update("description", value), [update]);
  const bot = useCallback((value: string) => update("botId", value), [update]);
  const command = useCallback((value: string) => update("command", value), [update]);
  const prompt = useCallback((value: string) => update("prompt", value), [update]);
  const enabled = useCallback((value: boolean) => update("enabled", value), [update]);
  const provider = useCallback(
    (value: string) => setForm((current) => changeLarkCommandProvider(current, value)),
    [],
  );
  const model = useCallback(
    (value: string) =>
      setForm((current) => ({
        ...current,
        model: value || null,
        thinkingOptionId: current.model === (value || null) ? current.thinkingOptionId : null,
      })),
    [],
  );
  const mode = useCallback((value: string | null) => update("modeId", value), [update]);
  const thinking = useCallback(
    (value: string | null) => update("thinkingOptionId", value),
    [update],
  );
  const projectMode = useCallback(
    (value: LarkCommandForm["projectMode"]) => update("projectMode", value),
    [update],
  );
  const newProjectName = useCallback((value: string) => update("newProjectName", value), [update]);
  const cwd = useCallback(
    (value: string) =>
      setForm((current) => ({
        ...current,
        cwd: value,
        target: {
          ...current.target,
          workspaceId: value === current.cwd ? current.target.workspaceId : null,
        },
      })),
    [],
  );
  const target = useCallback(
    (value: string) =>
      setForm((current) => {
        return { ...current, target: targetFromSelection(value, current.cwd) };
      }),
    [],
  );
  const upsertProject = useSessionStore((state) => state.upsertProject);
  const removeProject = useSessionStore((state) => state.removeProject);
  const setHasHydratedWorkspaces = useSessionStore((state) => state.setHasHydratedWorkspaces);
  const save = useCallback(() => {
    if (pending.current || !commands.supported || !commands.connected) return;
    pending.current = true;
    setSaving(true);
    setError(null);
    void (async () => {
      try {
        await saveLarkCommandForm({
          form,
          projectId: resolveLarkProjectId(projects, serverId, form.cwd, form.target),
          client,
          supportsDirectorylessProjects,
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
          setForm((current) => ({
            ...current,
            projectMode: "existing",
            cwd: reason.binding.cwd,
            target: { ...current.target, ...reason.binding, workspaceId: null },
          }));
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
    setHasHydratedWorkspaces,
    removeProject,
    onSaved,
  ]);
  const disabled = saving || commands.isMutating || !commands.connected;
  return (
    <SettingsSection title={config ? "编辑指令任务" : "新增指令任务"}>
      {!commands.supported ? (
        <Text style={settingsStyles.rowHint}>{LARK_COMMAND_UPGRADE_HINT}</Text>
      ) : (
        <View style={styles.form} testID="lark-command-editor">
          <Text style={settingsStyles.rowHint}>
            所有目标设置属于本指令任务，不继承机器人默认目标。每条消息创建独立任务。
          </Text>
          <Field label="配置名称">
            <FormTextInput
              initialValue={form.name}
              onChangeText={name}
              placeholder="例如：生成日报"
            />
          </Field>
          <Field label="描述">
            <FormTextInput
              initialValue={form.description}
              onChangeText={description}
              multiline
              placeholder="说明指令任务用途"
            />
          </Field>
          <SelectField
            label="机器人"
            value={form.botId || null}
            options={botOptions}
            selectedDisplay={display(botOptions, form.botId)}
            onChange={bot}
            placeholder="选择机器人"
            emptyText="暂无机器人"
          />
          <Field
            label="指令名"
            hint="可输入 c1 或 /c1；字母开头，长度 1 至 32，可包含数字、下划线和短横线。"
          >
            <FormTextInput initialValue={form.command} onChangeText={command} placeholder="/c1" />
          </Field>
          <Switch
            value={form.enabled}
            onValueChange={enabled}
            accessibilityLabel="启用指令任务"
            disabled={disabled}
          />
          <SelectField
            label="Agent 目标"
            value={targetValue}
            options={targetOptions}
            selectedDisplay={display(targetOptions, targetValue)}
            onChange={target}
            placeholder="选择目标"
            emptyText="暂无目标"
          />
          <LarkProjectBindingFields
            mode={form.projectMode}
            cwd={form.cwd}
            newProjectName={form.newProjectName}
            newProjectNameRevision={0}
            supportsDirectorylessProjects={supportsDirectorylessProjects}
            projectOptions={projectOptions}
            selectedProjectDisplay={display(projectOptions, form.cwd)}
            defaultNameDescription="留空时使用配置名称"
            testIDPrefix="lark-command"
            onModeChange={projectMode}
            onCwdChange={cwd}
            onNewProjectNameChange={newProjectName}
          />
          <SelectField
            label="Provider"
            value={form.provider || null}
            options={providerOptions}
            selectedDisplay={display(providerOptions, form.provider)}
            onChange={provider}
            placeholder="选择独立 Provider"
            emptyText="暂无可用 Provider"
          />
          <SelectField
            label="模型"
            value={form.model}
            options={modelOptions}
            selectedDisplay={display(modelOptions, form.model)}
            onChange={model}
            placeholder="选择模型"
            emptyText="暂无可用模型"
          />
          <LarkAgentSettingsFields
            providerEntry={providerEntry}
            model={form.model}
            modeId={form.modeId}
            thinkingOptionId={form.thinkingOptionId}
            onModeChange={mode}
            onThinkingChange={thinking}
            disabled={disabled}
          />
          <Field label="自定义提示词" hint="与本次指令需求一起传给 Agent。">
            <FormTextInput
              initialValue={form.prompt}
              onChangeText={prompt}
              multiline
              placeholder="输入执行要求"
            />
          </Field>
          {!commands.connected ? (
            <Text style={settingsStyles.rowError}>主机未连接，请连接后重试。</Text>
          ) : null}
          {providers.error ? (
            <Text style={settingsStyles.rowError}>{larkCommandErrorMessage(providers.error)}</Text>
          ) : null}
          {error || commands.error ? (
            <Text style={settingsStyles.rowError}>
              {error ?? larkCommandErrorMessage(commands.error)}
            </Text>
          ) : null}
          <View style={styles.actions}>
            <Button onPress={save} disabled={disabled} loading={saving}>
              保存指令任务
            </Button>
            <Button variant="outline" onPress={onCancel} disabled={saving}>
              取消
            </Button>
          </View>
        </View>
      )}
    </SettingsSection>
  );
}
const styles = StyleSheet.create({
  form: { gap: 16, paddingVertical: 8 },
  actions: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
});
