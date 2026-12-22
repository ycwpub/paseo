import path from "node:path";
import { prepareLarkCommandPrompt } from "./lark-task-prompt.js";
import { commandUsageAttribution } from "./lark-usage-attribution.js";
import { stat } from "node:fs/promises";
import type { BoundCreateAgentCommand } from "../../agent/create-agent/create.js";
import { resolveCreateAgentTitles } from "../../agent/create-agent-title.js";
import type { AgentManager } from "../../agent/agent-manager.js";
import { AgentNotFoundError } from "../../agent/agent-loading.js";
import type { AgentStorage } from "../../agent/agent-storage.js";
import type { ProviderSnapshotManager } from "../../agent/provider-snapshot-manager.js";
import type { AgentModelDefinition } from "../../agent/agent-sdk-types.js";
import type { ProjectRegistry, WorkspaceRegistry } from "../../workspace-registry.js";
import type { LarkCommandConfigCreateInput } from "@getpaseo/protocol/channel/lark/command-types";
import type { ModelReviewConfig } from "@getpaseo/protocol/model-review";
import type { LarkCommandRunInput } from "./lark-command-runtime.js";
import type { PreparedLarkSourceAttachments } from "./lark-source-attachments.js";
import { withLarkImagePrompt } from "./lark-source-attachments.js";
import { resolveManagedProjectStorageRoot } from "../../project/project-storage-paths.js";
import { commandIdentity, commandIdentityKey } from "./lark-command-config.js";
import { createLarkAgentBotLabels } from "./lark-agent-bot-binding.js";
import { requireLarkTaskBotIdentity } from "./lark-task-bot-identity.js";
import type { StoredLarkChannelBot } from "./lark-channel-store.js";
import {
  convergeCandidatesToPrimaryProvider,
  modelScenarioProviderOptions,
  modelScenarioOptionsMatch,
  orderedModelCandidates,
  type ModelScenarioExecutionParameters,
} from "@getpaseo/protocol/model-scenarios";

export interface LarkCommandNativeTarget extends ModelScenarioExecutionParameters {
  provider: string;
  model: string | null;
  modeId: string | null;
  thinkingOptionId: string | null;
  cwd: string;
  workspaceId: string | null;
  projectId: string | null;
  initialPrompt: string;
  labels: Record<string, string>;
  review?: ModelReviewConfig | null;
}
export interface LarkCommandNativeHost {
  paseoHome: string;
  getBot?: (botId: string) => StoredLarkChannelBot | null;
  getProject?: ProjectRegistry["get"];
  getWorkspace?: WorkspaceRegistry["get"];
  getProvider?: ProviderSnapshotManager["getProvider"];
  getStoredAgent: AgentStorage["get"];
  validateAgentConfiguration?: ProviderSnapshotManager["validateAgentConfiguration"];
  resolve: (
    config: LarkCommandConfigCreateInput,
    prompt: string,
    labels: Record<string, string>,
  ) => LarkCommandNativeTarget | null;
  createAgent: BoundCreateAgentCommand;
  manager: Pick<AgentManager, "runAgent" | "getAgent"> & Partial<Pick<AgentManager, "setLabels">>;
  ensureLoaded: (agentId: string) => Promise<unknown>;
  attachments: (input: LarkCommandRunInput) => Promise<PreparedLarkSourceAttachments>;
  preparePrompt?: (input: LarkCommandRunInput, agentId: string, prompt: string) => Promise<string>;
}
function defaultThinkingOptionId(model?: AgentModelDefinition): string | null {
  return (
    model?.defaultThinkingOptionId ??
    model?.thinkingOptions?.find((option) => option.isDefault)?.id ??
    null
  );
}

function taskWorkspaceNaming(target: LarkCommandNativeTarget, text: string, commandName: string) {
  if (target.workspaceId) return {};
  return {
    workspaceTitle:
      resolveCreateAgentTitles({ initialPrompt: text }).provisionalTitle ?? `指令：${commandName}`,
  };
}

export function larkCommandNativeRunner(host: LarkCommandNativeHost) {
  async function effectiveTarget(target: LarkCommandNativeTarget) {
    if (target.models?.length) return target;
    if (target.model && target.modeId && target.thinkingOptionId) return target;
    if (!host.getProvider) throw new Error("指令任务 Provider 默认配置不可用");
    const provider = await host.getProvider({
      provider: target.provider,
      cwd: target.cwd,
      wait: true,
    });
    if (!provider.enabled || provider.status !== "ready")
      throw new Error("指令任务 Provider 默认配置不可用");
    const model = target.model
      ? provider.models?.find((candidate) => candidate.id === target.model)
      : provider.models?.find((candidate) => candidate.isDefault);
    return {
      ...target,
      model: target.model ?? model?.id ?? null,
      modeId: target.modeId ?? provider.defaultModeId ?? null,
      thinkingOptionId: target.thinkingOptionId ?? defaultThinkingOptionId(model),
    };
  }
  async function workspaceMatches(workspaceId: string, target: LarkCommandNativeTarget) {
    const workspace = await host.getWorkspace?.(workspaceId);
    return (
      !!workspace &&
      !workspace.archivedAt &&
      workspace.projectId === target.projectId &&
      path.resolve(workspace.cwd) === path.resolve(target.cwd)
    );
  }
  async function validate(config: LarkCommandConfigCreateInput) {
    const target = host.resolve(config, "", {});
    await validateTarget(config, target);
  }
  async function validateTarget(
    config: LarkCommandConfigCreateInput,
    target: LarkCommandNativeTarget | null,
  ) {
    if (
      !target?.provider ||
      !config.target.projectId ||
      target.projectId !== config.target.projectId
    )
      throw new Error("指令任务需要有效的 Project 和 Provider");
    if (!host.getProject || !host.validateAgentConfiguration)
      throw new Error("指令任务目标验证不可用");
    const project = await host.getProject(target.projectId);
    if (!project || project.archivedAt) throw new Error("指令任务 Project 不可用");
    const root =
      project.rootPath ?? resolveManagedProjectStorageRoot(host.paseoHome, target.projectId);
    if (path.resolve(target.cwd) !== path.resolve(root))
      throw new Error("指令任务 Project 目录不匹配");
    if (!(await stat(target.cwd).catch(() => null))?.isDirectory())
      throw new Error("指令任务 Project 目录不存在");
    if (target.workspaceId && !(await workspaceMatches(target.workspaceId, target)))
      throw new Error("指令任务工作区与 Project 不匹配或不可用");
    // Mirror runtime convergence: candidates from other providers are ignored (switching
    // providers is too costly), so they must not be validated as fallbacks.
    const candidates = convergeCandidatesToPrimaryProvider(orderedModelCandidates(target));
    const results = await Promise.all(
      (candidates.length ? candidates : [{ provider: target.provider, model: target.model }]).map(
        async (candidate) =>
          host.validateAgentConfiguration!({
            provider: candidate.provider,
            cwd: target.cwd,
            ...(candidate.model ? { model: candidate.model } : {}),
            ...(candidate.provider === target.provider && target.modeId
              ? { modeId: target.modeId }
              : {}),
            ...(candidate.provider === target.provider && target.thinkingOptionId
              ? { thinkingOptionId: target.thinkingOptionId }
              : {}),
            providerOptions: modelScenarioProviderOptions({
              ...target,
              provider: candidate.provider,
            }),
          }),
      ),
    );
    if (results.every((issues) => issues.length))
      throw new Error(
        results
          .flat()
          .map((issue) => issue.message)
          .join("; "),
      );
  }
  async function canReuse(agentId: string, target: LarkCommandNativeTarget) {
    const agent = host.manager.getAgent(agentId);
    if (!agent?.workspaceId) return false;
    if (target.models?.length) return routedWorkspaceMatches(agent, target);
    const info = agent.runtimeInfo;
    const configured = configuredTargetPairs(agent, target);
    const reported = [
      [info?.provider, target.provider],
      [info?.model, target.model],
      [info?.modeId, target.modeId],
      [info?.thinkingOptionId, target.thinkingOptionId],
    ];
    return (
      // Only concrete effective targets constrain reuse; null runtime fields are unreported.
      configured.every(([actual, expected]) => expected === null || actual === expected) &&
      modelScenarioOptionsMatch(
        modelScenarioProviderOptions(target),
        agent.config.providerOptions,
        agent.effectiveOptions,
      ) &&
      reported.every(
        ([actual, expected]) => expected === null || actual == null || actual === expected,
      ) &&
      (!target.workspaceId || agent.workspaceId === target.workspaceId) &&
      (await workspaceMatches(agent.workspaceId, target))
    );
  }
  function configuredTargetPairs(
    agent: NonNullable<ReturnType<LarkCommandNativeHost["manager"]["getAgent"]>>,
    target: LarkCommandNativeTarget,
  ) {
    const info = agent.runtimeInfo;
    return [
      [agent.provider, target.provider],
      [agent.config.model, target.model],
      [agent.config.modeId ?? agent.currentModeId ?? info?.modeId, target.modeId],
      [agent.currentModeId ?? info?.modeId ?? agent.config.modeId, target.modeId],
      [agent.config.thinkingOptionId ?? info?.thinkingOptionId, target.thinkingOptionId],
      [path.resolve(agent.cwd), path.resolve(target.cwd)],
    ];
  }
  async function routedWorkspaceMatches(
    agent: NonNullable<ReturnType<LarkCommandNativeHost["manager"]["getAgent"]>>,
    target: LarkCommandNativeTarget,
  ) {
    return (
      path.resolve(agent.cwd) === path.resolve(target.cwd) &&
      (!target.workspaceId || agent.workspaceId === target.workspaceId) &&
      Boolean(agent.workspaceId && (await workspaceMatches(agent.workspaceId, target)))
    );
  }
  async function labelReusableAgent(agentId: string, target: LarkCommandNativeTarget) {
    await host.manager.setLabels?.(agentId, target.labels);
  }
  async function reusableAgentId(
    agentId: string | null,
    target: LarkCommandNativeTarget,
    admission: LarkCommandRunInput["admission"],
  ): Promise<string | null> {
    if (!agentId) return null;
    const record = await admission.wait(host.getStoredAgent(agentId));
    if (record?.archivedAt) return null;
    if (!host.manager.getAgent(agentId)) {
      try {
        await admission.wait(host.ensureLoaded(agentId));
      } catch (error) {
        admission.assertActive();
        if (error instanceof AgentNotFoundError && error.message === `Agent not found: ${agentId}`)
          return null;
        // The native loader's archived error is untyped; verify it against current storage.
        if (
          error instanceof Error &&
          error.message === `Agent is archived: ${agentId}` &&
          (await admission.wait(host.getStoredAgent(agentId)))?.archivedAt
        )
          return null;
        throw error;
      }
    }
    return (await admission.wait(canReuse(agentId, target))) ? agentId : null;
  }
  return {
    validate,
    async resolveConfig<T extends LarkCommandConfigCreateInput>(config: T): Promise<T> {
      const resolved = host.resolve(config, "", {});
      await validateTarget(config, resolved);
      const target = await effectiveTarget(resolved!);
      await validateTarget(config, target);
      const review = target.review ?? config.target.review;
      return structuredClone({
        ...config,
        target: {
          ...config.target,
          provider: target.provider,
          model: target.model,
          modeId: target.modeId,
          thinkingOptionId:
            config.target.modelScenarioId || config.target.models?.length
              ? (config.target.thinkingOptionId ?? null)
              : target.thinkingOptionId,
          speed: config.target.speed,
          planMode: config.target.planMode,
          models: config.target.models,
          cwd: target.cwd,
          projectId: target.projectId,
          workspaceId: target.workspaceId,
          ...(review !== undefined ? { review } : {}),
        },
      });
    },
    async run(input: LarkCommandRunInput) {
      const { admission, execution, event } = input;
      const config = execution.configurationSnapshot;
      admission.assertActive();
      await admission.wait(validate(config));
      const source = await admission.wait(host.attachments(input));
      const failures = source.statuses.filter((status) => status.status === "failed");
      if (failures.length)
        throw new Error(
          `指令任务附件读取失败：${failures.map((status) => status.error || `${status.type}: ${status.key}`).join("; ")}`,
        );
      const prompt = await admission.wait(
        prepareLarkCommandPrompt(config, source, event, host.paseoHome),
      );
      const identity = commandIdentity(config);
      const botLabels =
        identity.type === "bot"
          ? createLarkAgentBotLabels(
              requireLarkTaskBotIdentity({
                task: { botId: identity.botId },
                configuredBotId: identity.botId,
                bot: host.getBot?.(identity.botId) ?? null,
              }),
            )
          : {};
      const resolvedTarget = host.resolve(config, prompt.text, {
        channel: "lark",
        "lark.commandConfigId": config.id,
        "lark.commandExecutionId": execution.id,
        "lark.commandIdentity": commandIdentityKey(config),
        ...botLabels,
        "lark.commandRetention": JSON.stringify({
          projectId: config.target.projectId,
          autoArchiveAgent: config.autoArchiveAgent ?? false,
          autoDeleteAgent: config.autoDeleteAgent ?? false,
          autoArchiveDays: config.autoArchiveDays ?? 1,
        }),
        "lark.chatId": event.chatId,
      });
      if (!resolvedTarget) throw new Error("指令任务 Agent 目标不可用");
      const target = await admission.wait(effectiveTarget(resolvedTarget));
      await admission.wait(validateTarget(config, target));
      let agentId = await reusableAgentId(input.agentId, target, admission);
      if (agentId) {
        await admission.wait(labelReusableAgent(agentId, target));
        await input.onAgent(agentId);
      } else {
        // Do not race creation: onAgent fences and cancels an Agent created after a pause/delete.
        const { snapshot, initialPromptError } = await host.createAgent({
          kind: "mcp",
          provider: target.provider,
          cwd: target.cwd,
          workspaceId: target.workspaceId ?? undefined,
          projectId: target.projectId ?? undefined,
          ...taskWorkspaceNaming(target, event.text, config.name),
          title: `指令：${config.name}`,
          labels: target.labels,
          config: {
            ...(target.model ? { model: target.model } : {}),
            ...(target.modeId ? { modeId: target.modeId } : {}),
            ...(target.thinkingOptionId ? { thinkingOptionId: target.thinkingOptionId } : {}),
            providerOptions: modelScenarioProviderOptions(target),
            systemPrompt: prompt.systemPrompt,
          },
          background: false,
          notifyOnFinish: false,
          promptFailure: "throw",
        });
        agentId = snapshot.id;
        await input.onAgent(agentId);
        if (initialPromptError) throw new Error("指令任务 Agent 启动失败");
      }
      admission.assertActive();
      const initialPrompt = host.preparePrompt
        ? await admission.wait(host.preparePrompt(input, agentId, target.initialPrompt))
        : target.initialPrompt;
      admission.assertActive();
      const result = await admission.wait(
        host.manager.runAgent(agentId, withLarkImagePrompt(initialPrompt, prompt.images), {
          startupSignal: admission.signal,
          uploadedImages: prompt.uploadedImages,
          clientMessageId: `lark-command-${execution.id}`,
          invocationAttribution: commandUsageAttribution(execution),
        }),
      );
      admission.assertActive();
      if (result.canceled) throw new Error("指令任务 Agent 已取消");
      return { agentId, text: result.finalText || "指令已完成，本轮没有文字回答。" };
    },
  };
}
