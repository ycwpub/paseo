import path from "node:path";
import type pino from "pino";
import {
  alertTroubleshooterPromptVariableName,
  type LarkGroupMessageProcessor,
} from "@getpaseo/protocol/messages";
import {
  formatLarkGroupCategoryPolicy,
  formatLarkQuestionTypePolicy,
  formatLarkUserPrompt,
  type NormalizedLarkMessageEvent,
} from "./lark-message-format.js";
import { appendLarkSubstituteMessageContext } from "./lark-substitute-message-context.js";
import { getLarkGroupMessageProcessorAudience } from "./lark-group-message-processor-matcher.js";
import { LARK_SUBSTITUTE_SKIP_ANSWER } from "./lark-private-substitute-answer.js";
import { resolveLarkTargetProjectId } from "./lark-project-target.js";
import { readProjectConfigForProject } from "../../project/project-config-storage.js";
import { FileBackedProjectRegistry } from "../../workspace-registry.js";

export function renderLarkGroupMessageProcessorTemplate(
  template: string,
  variables: Record<string, string | undefined>,
): string {
  const missing = new Set<string>();
  const rendered = template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/gu, (_match, name: string) => {
    const value = Object.hasOwn(variables, name) ? variables[name] : undefined;
    if (value === undefined) {
      missing.add(name);
      return "";
    }
    return value;
  });
  if (missing.size)
    throw new Error(`处理提示词包含未知变量或缺少原始数据：${[...missing].join("、")}`);
  return rendered;
}

export async function readLarkGroupMessageProcessorProjectVariables(input: {
  processor: LarkGroupMessageProcessor;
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
  const result = readProjectConfigForProject({ paseoHome: input.paseoHome, project });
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

export function formatLarkGroupMessageProcessorPrompt(input: {
  processor: LarkGroupMessageProcessor;
  event: NormalizedLarkMessageEvent;
  supplementalEvents: readonly NormalizedLarkMessageEvent[];
  audience: ReturnType<typeof getLarkGroupMessageProcessorAudience>;
  chatName: string | null;
  projectVariables: Record<string, string>;
}): string {
  const { processor, event } = input;
  const context = appendLarkSubstituteMessageContext({
    prompt: formatLarkUserPrompt(event),
    latestEvent: event,
    supplementalEvents: input.supplementalEvents,
  });
  const variables = {
    ...input.projectVariables,
    message: event.rawMessage ? JSON.stringify(event.rawMessage) : undefined,
    message_text: event.text,
    message_id: event.messageId,
    message_time:
      event.createTime !== null && Number.isFinite(event.createTime)
        ? new Date(
            event.createTime < 10_000_000_000 ? event.createTime * 1_000 : event.createTime,
          ).toISOString()
        : "",
    chat_id: event.chatId,
    chat_name: input.chatName ?? "",
    sender_open_id: event.openId ?? "",
    sender_name: event.displayName,
    processor_name: processor.name,
    context,
  };
  const aiFilter = renderLarkGroupMessageProcessorTemplate(
    processor.aiFilterPrompt.trim(),
    variables,
  );
  const replyPrompt = renderLarkGroupMessageProcessorTemplate(
    processor.replyPrompt.trim(),
    variables,
  );
  return [
    context,
    "",
    "<lark_group_message_processor>",
    ...formatLarkQuestionTypePolicy({
      questionAllowRules: processor.questionAllowlist?.map((rule) => rule.description),
      questionDenyRules: processor.questionDenylist?.map((rule) => rule.description),
    }),
    ...formatLarkGroupCategoryPolicy({
      groupAllowRules: input.audience.groupAllowRules,
      groupDenyRules: input.audience.groupDenyRules,
      groupContext: { chatId: event.chatId, name: input.chatName },
    }),
    aiFilter
      ? `先判断是否需要处理当前消息。判断规则：${aiFilter}。若无需处理，只输出 ${LARK_SUBSTITUTE_SKIP_ANSWER}。`
      : "请处理当前群消息。",
    `回答要求：${replyPrompt}`,
    "如需回答，直接输出最终面向群成员的回答，不要描述处理过程。",
    "</lark_group_message_processor>",
  ].join("\n");
}
