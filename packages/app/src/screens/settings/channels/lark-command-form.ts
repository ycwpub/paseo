import type {
  LarkCommandConfig,
  LarkCommandConfigCreateInput,
} from "@getpaseo/protocol/channel/lark/command-types";
import { LarkCommandConfigCreateInputSchema } from "@getpaseo/protocol/channel/lark/command-types";
import {
  createLarkProjectBinding,
  rollbackLarkProjectBinding,
  type LarkProjectBindingClient,
} from "./lark-project-binding";
import type { LarkProjectBindingMode } from "./lark-project-binding-fields";
import { larkCommandErrorMessage } from "./lark-command-error";

export interface LarkCommandForm {
  name: string;
  description: string;
  botId: string;
  command: string;
  enabled: boolean;
  provider: string;
  model: string | null;
  modeId: string | null;
  thinkingOptionId: string | null;
  cwd: string;
  target: LarkCommandConfigCreateInput["target"];
  prompt: string;
  projectMode: LarkProjectBindingMode;
  newProjectName: string;
}

export function createLarkCommandForm(
  config: LarkCommandConfig | null,
  botId: string,
): LarkCommandForm {
  if (!config)
    return {
      name: "",
      description: "",
      botId,
      command: "/",
      enabled: true,
      provider: "",
      model: null,
      modeId: null,
      thinkingOptionId: null,
      cwd: "",
      target: { kind: "workspace", cwd: null, workspaceId: null },
      prompt: "",
      projectMode: "existing",
      newProjectName: "",
    };
  return {
    name: config.name,
    description: config.description,
    botId: config.botId,
    command: `/${config.command.replace(/^\//u, "")}`,
    enabled: config.enabled,
    provider: config.target.provider ?? "",
    model: config.target.model ?? null,
    modeId: config.target.modeId ?? null,
    thinkingOptionId: config.target.thinkingOptionId ?? null,
    cwd: config.target.cwd ?? "",
    target: config.target,
    prompt: config.prompt,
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
    : { ...form, provider, model: null, modeId: null, thinkingOptionId: null };
}

export function buildLarkCommandInput(
  form: LarkCommandForm,
  projectId: string | null,
): LarkCommandConfigCreateInput {
  if (!form.name.trim()) throw new Error("请输入配置名称");
  if (!form.botId.trim()) throw new Error("请选择飞书机器人");
  const command = form.command.trim().replace(/^\//u, "").toLowerCase();
  if (!/^[a-z][a-z0-9_-]{0,31}$/u.test(command))
    throw new Error("指令名格式无效：请使用字母开头的 1 至 32 个字母、数字、下划线或短横线");
  if (command === "help") throw new Error("/help 是保留指令，请使用其他指令名");
  if (!form.provider) throw new Error("请选择独立的 Provider");
  if (!form.model?.trim()) throw new Error("请选择具体模型");
  if (!form.cwd.trim() || !projectId) throw new Error("请选择已有项目或创建新项目");
  const parsed = LarkCommandConfigCreateInputSchema.safeParse({
    name: form.name.trim(),
    description: form.description.trim(),
    botId: form.botId,
    command,
    enabled: form.enabled,
    target: {
      ...form.target,
      cwd: form.cwd.trim(),
      projectId,
      provider: form.provider,
      model: form.model,
      modeId: form.modeId,
      thinkingOptionId: form.thinkingOptionId,
    },
    prompt: form.prompt,
  });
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
  registerProject: Parameters<typeof createLarkProjectBinding>[0]["registerProject"];
  unregisterProject: (projectId: string) => void;
  persist: (config: LarkCommandConfigCreateInput) => Promise<unknown>;
}): Promise<void> {
  const creating = input.form.projectMode === "create";
  const base = buildLarkCommandInput(
    creating ? { ...input.form, cwd: "pending-project" } : input.form,
    creating ? "pending-project" : input.projectId,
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
