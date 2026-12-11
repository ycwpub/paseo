import { useCallback } from "react";
import { Text } from "react-native";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { useProjects } from "@/hooks/use-projects";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { settingsStyles } from "@/styles/settings";
import { LarkAgentSettingsFields } from "./lark-agent-settings-fields";
import { buildProviderOptions, buildModelOptions } from "./lark-agent-options";

export interface WecomExecutionForm {
  projectId: string;
  provider: string;
  model: string;
  modeId: string;
  thinkingOptionId: string;
  cwd: string;
}

export function wecomExecutionForm(value?: Partial<WecomExecutionForm>): WecomExecutionForm {
  return {
    projectId: value?.projectId ?? "",
    provider: value?.provider ?? "",
    model: value?.model ?? "",
    modeId: value?.modeId ?? "",
    thinkingOptionId: value?.thinkingOptionId ?? "",
    cwd: value?.cwd ?? "",
  };
}

const defaultOption: SelectFieldOption<string> = {
  id: "default",
  value: "",
  label: "默认",
  description: "使用机器人或 Provider 的默认设置",
};
function display(options: SelectFieldOption<string>[], value: string) {
  return (
    options.find((entry) => entry.value === value) ?? {
      label: value || "默认",
      description: "当前配置不在主机目录中，保存时保留",
    }
  );
}

function effectiveModel(value: WecomExecutionForm, inherited?: Partial<WecomExecutionForm>) {
  return value.model || inherited?.model || null;
}

function permittedModes(value: WecomExecutionForm, inherited?: Partial<WecomExecutionForm>) {
  if (value.provider && value.provider !== inherited?.provider) return [];
  return inherited?.modeId ? [inherited.modeId] : [];
}

export function WecomExecutionFields({
  serverId,
  value,
  onChange,
  disabled = false,
  inherited,
  taskPermissions = false,
}: {
  serverId: string;
  value: WecomExecutionForm;
  onChange: (value: WecomExecutionForm) => void;
  disabled?: boolean;
  inherited?: Partial<WecomExecutionForm>;
  taskPermissions?: boolean;
}) {
  const { projects, isLoading, hostErrors } = useProjects();
  const hosts = projects.flatMap((project) =>
    project.hosts.flatMap((host) =>
      host.serverId === serverId && host.isOnline
        ? [{ ...host, label: project.projectCustomName ?? project.projectName }]
        : [],
    ),
  );
  const selectedProject = hosts.find((host) => host.projectId === value.projectId);
  const providers = useProvidersSnapshot(serverId, {
    cwd: selectedProject?.repoRoot ?? (value.cwd || inherited?.cwd),
  });
  const providerEntry =
    providers.entries?.find(
      (entry) => entry.provider === (value.provider || inherited?.provider),
    ) ?? null;
  const projectOptions = [
    defaultOption,
    ...hosts.map((host) => ({
      id: host.projectId,
      value: host.projectId,
      label: host.label,
      description: host.repoRoot,
    })),
  ];
  const providerOptions = [defaultOption, ...buildProviderOptions(providers.entries ?? [])];
  const modelOptions = [defaultOption, ...buildModelOptions(providerEntry?.models ?? [])];
  const allowedModeIds = taskPermissions ? permittedModes(value, inherited) : undefined;
  const setProject = useCallback(
    (projectId: string) =>
      onChange({
        ...value,
        projectId,
        cwd: hosts.find((host) => host.projectId === projectId)?.repoRoot ?? "",
      }),
    [hosts, onChange, value],
  );
  const setProvider = useCallback(
    (provider: string) =>
      onChange({ ...value, provider, model: "", modeId: "", thinkingOptionId: "" }),
    [onChange, value],
  );
  const setModel = useCallback(
    (model: string) => onChange({ ...value, model, thinkingOptionId: "" }),
    [onChange, value],
  );
  const setMode = useCallback(
    (modeId: string | null) => onChange({ ...value, modeId: modeId ?? "" }),
    [onChange, value],
  );
  const setThinking = useCallback(
    (thinkingOptionId: string | null) =>
      onChange({ ...value, thinkingOptionId: thinkingOptionId ?? "" }),
    [onChange, value],
  );
  return (
    <>
      <SelectField
        label="Project"
        value={value.projectId}
        selectedDisplay={display(projectOptions, value.projectId)}
        options={projectOptions}
        onChange={setProject}
        placeholder="选择 Project"
        emptyText="此主机暂无 Project"
        disabled={disabled || isLoading}
        searchable
      />
      <SelectField
        label="Agent / Provider"
        value={value.provider}
        selectedDisplay={display(providerOptions, value.provider)}
        options={providerOptions}
        onChange={setProvider}
        placeholder="选择 Agent"
        emptyText="暂无可用 Agent"
        disabled={disabled || providers.isLoading}
        searchable
      />
      <SelectField
        label="模型"
        value={value.model}
        selectedDisplay={display(modelOptions, value.model)}
        options={modelOptions}
        onChange={setModel}
        placeholder="选择模型"
        emptyText="暂无可用模型"
        disabled={disabled || !providerEntry}
        searchable
      />
      <LarkAgentSettingsFields
        providerEntry={providerEntry}
        model={effectiveModel(value, inherited)}
        modeId={value.modeId || null}
        thinkingOptionId={value.thinkingOptionId || null}
        onModeChange={setMode}
        onThinkingChange={setThinking}
        disabled={disabled}
        allowedModeIds={allowedModeIds}
      />
      {providers.error ? <Text style={settingsStyles.rowError}>{providers.error}</Text> : null}
      {hostErrors.some((error) => error.serverId === serverId) ? (
        <Text style={settingsStyles.rowError}>项目目录读取失败，请返回后重试</Text>
      ) : null}
    </>
  );
}
