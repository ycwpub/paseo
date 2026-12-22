import type {
  LarkCommandConfig,
  LarkCommandConfigCreateInput,
} from "@getpaseo/protocol/channel/lark/command-types";
import { taskAnswerCardActionsInput } from "./lark-task-answer-card-actions-model";
import type { ModelScenarioExecutionParameters } from "@getpaseo/protocol/model-scenarios";
import type { ModelReviewConfig } from "@getpaseo/protocol/model-review";
import type { ModelConfigPatch } from "@/model-scenarios/model-config-value";
import { buildModelScenarioCommandTarget } from "@/model-scenarios/command-target";
import {
  DEFAULT_LARK_COMMAND_REPLY_SIGNATURE,
  LarkCommandConfigCreateInputSchema,
} from "@getpaseo/protocol/channel/lark/command-types";
import {
  createLarkProjectBinding,
  rollbackLarkProjectBinding,
  type LarkProjectBindingClient,
} from "./lark-project-binding";
import type { LarkProjectBindingMode } from "./lark-project-binding-fields";
import { larkCommandErrorMessage } from "./lark-command-error";
import type { LarkTaskIdentity } from "@getpaseo/protocol/channel/lark/task-identity";
import { larkTaskIdentityKey } from "@getpaseo/protocol/channel/lark/task-identity";
import { validateLarkPromptVariables } from "./lark-prompt-settings-form-model";
import type { LarkChannelBotStatus } from "@getpaseo/protocol/messages";
import type { LarkUserAccount } from "@getpaseo/protocol/channel/lark/user-identity";

export function resolveLarkCommandIdentityStatus(
  identity: LarkTaskIdentity,
  bots: readonly LarkChannelBotStatus[],
  accounts: readonly LarkUserAccount[],
  userSupported = true,
) {
  if (identity.type === "bot") {
    const bot = bots.find((entry) => entry.id === identity.botId);
    const connected = bot?.connectionStatus === "connected";
    let status = connected ? "已连接" : "未连接";
    if (!bot) status = "机器人已删除";
    return {
      name: bot?.name || identity.botId,
      status,
      connection: connected ? "机器人已连接" : "机器人未连接",
      error: !bot ? "所选机器人已删除，请重新选择机器人。" : null,
    };
  }
  const account = accounts.find((entry) => entry.id === identity.accountId);
  const connected = account?.state === "connected";
  let error: string | null = null;
  if (!userSupported) error = "当前主机不支持个人账号指令任务，请升级并重启 daemon。";
  else if (!account) error = "所选个人账号不存在，请添加或重新选择个人账号。";
  else if (!connected) error = "个人账号未连接，可保存停用配置；启用前请重新登录个人账号。";
  let status = connected ? "已连接" : "未连接，启用前请重新登录";
  if (!account) status = "个人账号不存在";
  return {
    name: account?.name || identity.accountId,
    status,
    connection: connected ? "个人账号已连接" : "个人账号未连接",
    error,
  };
}

export function larkCommandIdentityFromKey(key: string): LarkTaskIdentity | undefined {
  if (key.startsWith("bot:")) return { type: "bot", botId: key.slice(4) };
  if (key.startsWith("user:")) return { type: "user", accountId: key.slice(5) };
  return undefined;
}
export function larkCommandTargetKey(target: LarkCommandConfigCreateInput["target"]): string {
  if (target.kind === "assistant") return `assistant:${target.assistantId}`;
  if (target.kind === "team") return `team:${target.teamId}`;
  return "workspace";
}
export function larkCommandTargetLabel(target: LarkCommandConfigCreateInput["target"]): string {
  if (target.kind === "assistant") return `助手 · ${target.assistantId}`;
  if (target.kind === "team") return `团队 · ${target.teamId}`;
  return "独立 Agent";
}

type CommandSettings = Pick<
  LarkCommandConfigCreateInput,
  | "replyMode"
  | "replyMentionSender"
  | "replySignature"
  | "voiceMessageEnabled"
  | "answerEvaluationEnabled"
  | "autoArchiveAgent"
  | "autoDeleteAgent"
  | "autoArchiveDays"
>;
export type LarkCommandBot = CommandSettings & {
  id: string;
  answerCardActions?: LarkCommandConfigCreateInput["answerCardActions"];
  target: LarkCommandConfigCreateInput["target"];
};
const DEFAULT_SETTINGS = {
  replyMode: "thread" as const,
  replyMentionSender: true,
  replySignature: DEFAULT_LARK_COMMAND_REPLY_SIGNATURE,
  voiceMessageEnabled: false,
  answerEvaluationEnabled: false,
  autoArchiveAgent: false,
  autoDeleteAgent: false,
  autoArchiveDays: 1,
};
function commandSettings(config: CommandSettings): Required<CommandSettings> {
  return {
    replyMode: config.replyMode ?? DEFAULT_SETTINGS.replyMode,
    replyMentionSender: config.replyMentionSender ?? true,
    replySignature: config.replySignature ?? DEFAULT_LARK_COMMAND_REPLY_SIGNATURE,
    voiceMessageEnabled: config.voiceMessageEnabled ?? false,
    answerEvaluationEnabled: config.answerEvaluationEnabled ?? false,
    autoArchiveAgent: config.autoArchiveAgent ?? false,
    autoDeleteAgent: config.autoDeleteAgent ?? false,
    autoArchiveDays: config.autoArchiveDays ?? 1,
  };
}
export interface LarkCommandForm extends CommandSettings, ModelScenarioExecutionParameters {
  answerCardActions?: LarkCommandConfigCreateInput["answerCardActions"];
  modelScenarioId?: string | null;
  name: string;
  description: string;
  botId: string;
  identity: LarkTaskIdentity;
  targetMode: "inherit" | "custom";
  command: string;
  enabled: boolean;
  provider: string;
  model: string | null;
  modeId: string | null;
  thinkingOptionId: string | null;
  cwd: string;
  target: LarkCommandConfigCreateInput["target"];
  prompt: string;
  processingType: "ai" | "bash";
  bashScript: string;
  promptVariables: NonNullable<LarkCommandConfigCreateInput["promptVariables"]>;
  includeCurrentMessage: boolean;
  includeInvocationContext: boolean;
  projectMode: LarkProjectBindingMode;
  newProjectName: string;
  autoArchiveDaysText?: string;
}

export function createLarkCommandForm(
  config: LarkCommandConfig | null,
  botId: string,
  identity: LarkTaskIdentity = { type: "bot", botId },
): LarkCommandForm {
  if (!config)
    return {
      ...DEFAULT_SETTINGS,
      answerCardActions: null,
      name: "",
      description: "",
      botId,
      identity,
      targetMode: identity.type === "bot" ? "inherit" : "custom",
      command: "/",
      enabled: true,
      provider: "",
      model: null,
      modeId: null,
      thinkingOptionId: null,
      cwd: "",
      target: { kind: "workspace", cwd: null, workspaceId: null },
      prompt: "",
      processingType: "ai",
      bashScript: "",
      promptVariables: [],
      includeCurrentMessage: true,
      includeInvocationContext: true,
      projectMode: "existing",
      newProjectName: "",
    };
  return {
    ...commandSettings(config),
    answerCardActions: config.answerCardActions ?? null,
    name: config.name,
    description: config.description,
    botId: config.botId ?? "",
    identity: config.identity ?? { type: "bot", botId: config.botId ?? "" },
    targetMode: config.targetMode ?? "custom",
    command: `/${config.command.replace(/^\//u, "")}`,
    enabled: config.enabled,
    provider: config.target.provider ?? "",
    modelScenarioId: config.target.modelScenarioId ?? null,
    model: config.target.model ?? null,
    modeId: config.target.modeId ?? null,
    thinkingOptionId: config.target.thinkingOptionId ?? null,
    speed: config.target.speed,
    models: config.target.models,
    planMode: config.target.planMode,
    cwd: config.target.cwd ?? "",
    target: config.target,
    prompt: config.prompt,
    processingType: config.processingType ?? "ai",
    bashScript: config.bashScript ?? "",
    promptVariables: config.promptVariables ?? [],
    includeCurrentMessage: config.includeCurrentMessage !== false,
    includeInvocationContext: config.includeInvocationContext !== false,
    projectMode: "existing",
    newProjectName: "",
  };
}

export function larkCommandIdentity(
  config: Pick<LarkCommandConfigCreateInput, "identity" | "botId">,
): LarkTaskIdentity {
  return config.identity ?? { type: "bot", botId: config.botId ?? "" };
}
export function effectiveLarkCommandConfig(
  config: Pick<LarkCommandConfigCreateInput, "identity" | "botId" | "targetMode" | "target"> &
    CommandSettings,
  bots: readonly LarkCommandBot[],
): ({ target: LarkCommandConfigCreateInput["target"] } & Required<CommandSettings>) | null {
  const identity = larkCommandIdentity(config);
  if (config.targetMode === "inherit" && identity.type === "bot") {
    const bot = bots.find((entry) => entry.id === identity.botId);
    return bot
      ? {
          target: bot.target,
          ...commandSettings(bot),
          replyMentionSender: config.replyMentionSender ?? true,
          replySignature: config.replySignature ?? DEFAULT_LARK_COMMAND_REPLY_SIGNATURE,
        }
      : null;
  }
  return { target: config.target, ...commandSettings(config) };
}
export function changeLarkCommandTargetMode(
  form: LarkCommandForm,
  targetMode: LarkCommandForm["targetMode"],
  bots: readonly LarkCommandBot[],
): LarkCommandForm {
  if (form.identity.type === "user") return { ...form, targetMode: "custom" };
  if (form.targetMode === targetMode) return form;
  if (targetMode === "inherit") return { ...form, targetMode, projectMode: "existing" };
  const effective = effectiveLarkCommandConfig(form, bots);
  if (!effective) throw new Error("所选机器人已删除，无法复制默认配置，请重新选择机器人");
  return {
    ...form,
    ...effective,
    target: { ...effective.target },
    targetMode,
    autoArchiveDaysText: undefined,
    cwd: effective.target.cwd ?? "",
    provider: effective.target.provider ?? "",
    modelScenarioId: effective.target.modelScenarioId ?? null,
    model: effective.target.model ?? null,
    modeId: effective.target.modeId ?? null,
    thinkingOptionId: effective.target.thinkingOptionId ?? null,
    speed: effective.target.speed ?? null,
    models: effective.target.models,
    planMode: effective.target.planMode ?? null,
    projectMode: "existing",
    newProjectName: "",
  };
}

export function changeLarkCommandProvider(
  form: LarkCommandForm,
  provider: string,
): LarkCommandForm {
  return form.provider === provider
    ? form
    : {
        ...form,
        provider,
        model: null,
        modeId: null,
        thinkingOptionId: null,
        speed: null,
        planMode: null,
      };
}

export interface LarkCommandDisplay {
  label: string;
  description?: string;
}
export type LarkCommandDisplays = Partial<
  Record<"identity" | "project" | "target" | "provider" | "model", LarkCommandDisplay | null>
>;
export interface LarkCommandFormState {
  form: LarkCommandForm;
  displays: LarkCommandDisplays;
  effective: ReturnType<typeof effectiveLarkCommandConfig>;
}
export function openLarkCommandForm(input: {
  config: LarkCommandConfig | null;
  botId: string;
  identity?: LarkTaskIdentity;
  bots: readonly LarkCommandBot[];
  displays?: LarkCommandDisplays;
  enabled?: boolean;
}) {
  let bots = input.bots;
  let form = createLarkCommandForm(input.config, input.botId, input.identity);
  if (!input.config && input.enabled !== undefined) form = { ...form, enabled: input.enabled };
  let displays: LarkCommandDisplays = {
    identity: { label: larkTaskIdentityKey(form.identity) },
    project: { label: form.cwd || form.target.projectId || "未配置" },
    target: { label: larkCommandTargetLabel(form.target) },
    provider: { label: form.provider || "默认" },
    model: { label: form.model || "默认" },
    ...input.displays,
  };
  const listeners = new Set<() => void>();
  let closed = false;
  const derive = (): LarkCommandFormState => ({
    form,
    displays,
    effective: effectiveLarkCommandConfig(
      {
        ...form,
        target: {
          ...form.target,
          cwd: form.cwd || null,
          provider: form.provider || null,
          modelScenarioId: form.modelScenarioId,
          model: form.model,
          modeId: form.modeId,
          thinkingOptionId: form.thinkingOptionId,
          speed: form.speed,
          models: form.models,
          planMode: form.planMode,
        },
      },
      bots,
    ),
  });
  let state = derive();
  const publish = () => {
    if (closed) return;
    state = derive();
    listeners.forEach((listener) => listener());
  };
  const applyTargetMode = (mode: LarkCommandForm["targetMode"]) => {
    form = changeLarkCommandTargetMode(form, mode, bots);
    if (mode === "custom")
      displays = {
        ...displays,
        project: { label: form.cwd || form.target.projectId || "未配置" },
        target: { label: larkCommandTargetLabel(form.target) },
        provider: { label: form.provider || "默认" },
        model: { label: form.model || "默认" },
      };
  };
  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close: () => {
      closed = true;
      listeners.clear();
    },
    applyBots: (next: readonly LarkCommandBot[]) => {
      bots = next;
      publish();
    },
    setField: <K extends keyof LarkCommandForm>(key: K, value: LarkCommandForm[K]) => {
      form = { ...form, [key]: value };
      publish();
    },
    replace: (next: LarkCommandForm) => {
      form = next;
      publish();
    },
    setIdentity: (identity: LarkTaskIdentity, display: LarkCommandDisplay) => {
      if (identity.type === "user" && form.targetMode === "inherit") applyTargetMode("custom");
      form = {
        ...form,
        identity,
        botId: identity.type === "bot" ? identity.botId : "",
        targetMode: identity.type === "user" ? "custom" : form.targetMode,
        answerEvaluationEnabled: identity.type === "user" ? false : form.answerEvaluationEnabled,
      };
      displays = { ...displays, identity: display };
      publish();
    },
    setTargetMode: (mode: LarkCommandForm["targetMode"]) => {
      applyTargetMode(mode);
      publish();
    },
    setProject: (cwd: string, display: LarkCommandDisplay, projectId?: string | null) => {
      form = {
        ...form,
        cwd,
        target: {
          ...form.target,
          cwd,
          projectId: projectId ?? null,
          workspaceId: cwd === form.cwd ? form.target.workspaceId : null,
        },
      };
      displays = { ...displays, project: display };
      publish();
    },
    setTarget: (value: string, display: LarkCommandDisplay) => {
      const common = {
        cwd: form.cwd || null,
        projectId: form.target.projectId,
        workspaceId: form.target.workspaceId,
        review: form.target.review ?? null,
      };
      let target: LarkCommandForm["target"] = { ...common, kind: "workspace" };
      if (value.startsWith("assistant:"))
        target = { ...common, kind: "assistant", assistantId: value.slice(10) };
      if (value.startsWith("team:")) target = { ...common, kind: "team", teamId: value.slice(5) };
      form = { ...form, target, provider: "", model: null, modeId: null, thinkingOptionId: null };
      displays = { ...displays, target: display, provider: null, model: null };
      publish();
    },
    setProvider: (provider: string, display: LarkCommandDisplay) => {
      form = changeLarkCommandProvider(form, provider);
      displays = { ...displays, provider: display, model: null };
      publish();
    },
    setModel: (model: string, display: LarkCommandDisplay) => {
      form = {
        ...form,
        model: model || null,
        thinkingOptionId: form.model === (model || null) ? form.thinkingOptionId : null,
        speed: form.model === (model || null) ? form.speed : null,
        planMode: form.model === (model || null) ? form.planMode : null,
      };
      displays = { ...displays, model: display };
      publish();
    },
    setModelConfig: (patch: ModelConfigPatch) => {
      const provider = patch.provider ?? "";
      const providerChanged = provider !== form.provider;
      form = {
        ...form,
        provider,
        model: patch.model,
        modelScenarioId: patch.modelScenarioId,
        thinkingOptionId: patch.thinkingOptionId,
        speed: patch.speed,
        planMode: patch.planMode,
        models: patch.models,
        ...(providerChanged ? { modeId: null } : {}),
      };
      displays = {
        ...displays,
        provider: { label: form.provider || "默认" },
        model: { label: form.model || "默认" },
      };
      publish();
    },
    setTargetReview: (review: ModelReviewConfig | undefined) => {
      form = { ...form, target: { ...form.target, review: review ?? null } };
      publish();
    },
  };
}
export type LarkCommandFormModel = ReturnType<typeof openLarkCommandForm>;

function validateCustomTarget(form: LarkCommandForm, projectId: string | null) {
  if (form.target.kind === "assistant" && !form.target.assistantId) throw new Error("请选择助手");
  if (form.target.kind === "team" && !form.target.teamId) throw new Error("请选择团队");
  if (form.autoArchiveAgent && form.autoDeleteAgent)
    throw new Error("自动归档与自动删除只能选择一个");
  if (!form.cwd.trim() || !projectId) throw new Error("请选择已有项目或创建新项目");
}
export function buildLarkCommandInput(
  form: LarkCommandForm,
  projectId: string | null,
  supportsTaskAnswerCardActions = true,
): LarkCommandConfigCreateInput {
  if (!form.name.trim()) throw new Error("请输入配置名称");
  if (form.identity.type === "bot" && !form.identity.botId.trim())
    throw new Error("请选择飞书机器人");
  if (form.identity.type === "user" && !form.identity.accountId.trim())
    throw new Error("请选择个人账号");
  const command = form.command.trim().replace(/^\//u, "").toLowerCase();
  if (!/^[a-z][a-z0-9_-]{0,31}$/u.test(command))
    throw new Error("指令名格式无效：请使用字母开头的 1 至 32 个字母、数字、下划线或短横线");
  if (command === "help") throw new Error("/help 是保留指令，请使用其他指令名");
  if (form.processingType === "bash" && !form.bashScript.trim())
    throw new Error("请输入 Bash 脚本");
  if (form.targetMode === "custom") {
    validateCustomTarget(form, projectId);
  }
  // Workspace targets require a concrete Provider; assistant/team targets resolve their own defaults.
  const provider =
    form.processingType === "bash"
      ? null
      : form.provider || (form.target.kind === "workspace" ? "claude" : null);
  const parsed = LarkCommandConfigCreateInputSchema.safeParse({
    ...taskAnswerCardActionsInput(form.answerCardActions, supportsTaskAnswerCardActions),
    name: form.name.trim(),
    description: form.description.trim(),
    botId: form.identity.type === "bot" ? form.identity.botId : undefined,
    identity: form.identity,
    targetMode: form.targetMode,
    replyMentionSender: form.replyMentionSender ?? true,
    ...(form.targetMode === "custom"
      ? {
          ...commandSettings(form),
          answerEvaluationEnabled:
            form.identity.type === "bot" ? form.answerEvaluationEnabled : undefined,
        }
      : {}),
    replySignature: (form.replySignature ?? DEFAULT_LARK_COMMAND_REPLY_SIGNATURE).trim(),
    command,
    enabled: form.enabled,
    target: buildModelScenarioCommandTarget({ form, projectId, provider }),
    prompt: form.prompt,
    processingType: form.processingType,
    bashScript: form.bashScript,
    promptVariables: validateLarkPromptVariables(form.promptVariables),
    includeCurrentMessage: form.includeCurrentMessage,
    includeInvocationContext: form.includeInvocationContext,
  });
  return parsedCommandInput(parsed);
}

function parsedCommandInput(
  parsed: ReturnType<typeof LarkCommandConfigCreateInputSchema.safeParse>,
) {
  if (!parsed.success) throw new Error(larkCommandErrorMessage(parsed.error));
  return parsed.data;
}

export class LarkCommandProjectRollbackError extends Error {
  constructor(
    public readonly binding: { cwd: string; projectId: string },
    reason: unknown,
  ) {
    super(
      `${larkCommandErrorMessage(reason)}；新项目 ${binding.projectId} 回滚失败，已保留绑定，请重试或手动清理。`,
    );
  }
}

export async function saveLarkCommandForm(input: {
  form: LarkCommandForm;
  projectId: string | null;
  client: LarkProjectBindingClient | null;
  supportsDirectorylessProjects: boolean;
  supportsTaskAnswerCardActions?: boolean;
  registerProject: Parameters<typeof createLarkProjectBinding>[0]["registerProject"];
  unregisterProject: (projectId: string) => void;
  persist: (config: LarkCommandConfigCreateInput) => Promise<unknown>;
}): Promise<void> {
  const creating = input.form.targetMode === "custom" && input.form.projectMode === "create";
  const base = buildLarkCommandInput(
    creating ? { ...input.form, cwd: "pending-project" } : input.form,
    creating ? "pending-project" : input.projectId,
    input.supportsTaskAnswerCardActions,
  );
  const binding = creating
    ? await createLarkProjectBinding({
        ...input,
        name: input.form.newProjectName.trim() || input.form.name.trim(),
      })
    : null;
  try {
    await input.persist(
      binding ? { ...base, target: { ...base.target, ...binding, workspaceId: null } } : base,
    );
  } catch (reason) {
    if (
      binding &&
      !(await rollbackLarkProjectBinding({ ...input, projectId: binding.projectId }))
    ) {
      throw new LarkCommandProjectRollbackError(binding, reason);
    }
    throw reason;
  }
}
