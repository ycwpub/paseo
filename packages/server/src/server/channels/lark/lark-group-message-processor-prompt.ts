import path from "node:path";
import type pino from "pino";
import {
  alertTroubleshooterPromptVariableName,
  type LarkGroupMessageProcessor,
} from "@getpaseo/protocol/messages";
import {
  formatLarkGroupCategoryPolicy,
  formatLarkMessageTypePolicy,
  formatLarkUserPrompt,
  type NormalizedLarkMessageEvent,
} from "./lark-message-format.js";
import { resolveMessageRuleLists } from "./lark-substitute-rule-lists.js";
import {
  evaluateLarkMessageRuleConfig,
  resolveLarkMessageRuleDecision,
} from "./lark-message-rule-matcher.js";
import { buildLarkPromptVariables, renderLarkPromptTemplate } from "./lark-prompt-variables.js";
import { getLarkGroupMessageProcessorAudience } from "./lark-group-message-processor-matcher.js";
import { resolveLarkTargetProjectId } from "./lark-project-target.js";
import { readProjectConfigForProject } from "../../project/project-config-storage.js";
import { FileBackedProjectRegistry } from "../../workspace-registry.js";

export const renderLarkGroupMessageProcessorTemplate = renderLarkPromptTemplate;

export async function readLarkGroupMessageProcessorProjectVariables(input: {
  processor: Pick<LarkGroupMessageProcessor, "target">;
  paseoHome: string;
  logger: pino.Logger;
}): Promise<Record<string, string>> {
  const projectId = resolveLarkTargetProjectId(input.processor.target, input.paseoHome);
  if (!projectId) return {};
  // Read a fresh registry snapshot so renamed or relocated Projects take effect.
  const registry = new FileBackedProjectRegistry(
    path.join(input.paseoHome, "projects", "projects.json"),
    input.logger,
  );
  const stored = await registry.get(projectId);
  const project = stored ?? {
    projectId,
    rootPath:
      path.dirname(path.resolve(input.processor.target.cwd ?? "")) ===
      path.resolve(input.paseoHome, "projects")
        ? null
        : (input.processor.target.cwd ?? null),
  };
  const result = await readProjectConfigForProject({ paseoHome: input.paseoHome, project });
  if (!result.ok) throw new Error(`无法读取 Project 提示词变量：${result.error.code}`);
  const variables = result.config?.project?.variables ?? {};
  return {
    ...Object.fromEntries(
      Object.entries(variables).map(([name, value]) => [
        alertTroubleshooterPromptVariableName(name),
        value,
      ]),
    ),
    ...variables,
  };
}

export async function formatLarkGroupMessageProcessorPrompt(input: {
  processor: LarkGroupMessageProcessor;
  event: NormalizedLarkMessageEvent;
  supplementalEvents: readonly NormalizedLarkMessageEvent[];
  audience: Awaited<ReturnType<typeof getLarkGroupMessageProcessorAudience>>;
  chatName: string | null;
  projectVariables: Record<string, string>;
}): Promise<string> {
  const { processor, event } = input;
  const variables = await buildLarkPromptVariables({
    event,
    supplementalEvents: input.supplementalEvents,
    chatName: input.chatName,
    name: processor.name,
    projectVariables: input.projectVariables,
    promptVariables: processor.promptVariables,
  });
  const replyPrompt = renderLarkGroupMessageProcessorTemplate(
    processor.replyPrompt.trim(),
    variables,
  );
  const { allow, deny } = resolveMessageRuleLists(processor);
  const treeDecision =
    processor.messageAllowTree !== undefined || processor.messageDenyTree !== undefined
      ? resolveLarkMessageRuleDecision(await evaluateLarkMessageRuleConfig(processor, event))
      : null;
  if (treeDecision && !treeDecision.proceed)
    throw new Error("Message rule tree rejected before AI execution");
  return [
    ...(processor.includeCurrentMessage !== false ? [formatLarkUserPrompt(event)] : []),
    "",
    "<lark_group_message_processor>",
    ...formatLarkMessageTypePolicy({
      messageAllowRules:
        treeDecision?.aiAllowRules ??
        allow.filter((rule) => rule.type === "ai").map((rule) => rule.description),
      messageDenyRules:
        treeDecision?.aiDenyRules ??
        deny.filter((rule) => rule.type === "ai").map((rule) => rule.description),
    }),
    ...formatLarkGroupCategoryPolicy({
      groupAllowRules: input.audience.groupAllowRules,
      groupDenyRules: input.audience.groupDenyRules,
      groupContext: { chatId: event.chatId, name: input.chatName },
    }),
    "请处理当前群消息。",
    `回答要求：${replyPrompt}`,
    "如需回答，直接输出最终面向群成员的回答，不要描述处理过程。",
    "</lark_group_message_processor>",
  ].join("\n");
}
