import type {
  LarkRuleTree,
  WecomApplicationOptions,
  WecomAutomationTask,
} from "@getpaseo/protocol/messages";
import { evaluateLarkRuleTree, type LarkRuleTreeResult } from "../lark/lark-rule-tree.js";
import type { WecomMessage } from "./wecom-messages.js";
import type { WecomExecutionPort } from "./wecom-execution-port.js";
import { wecomAbortable } from "./wecom-async.js";
import { wecomRuleDiagnostic } from "./wecom-automation-errors.js";

export function validateWecomTaskRules(task: WecomAutomationTask): void {
  const visit = (tree: LarkRuleTree): void => {
    if (tree.type !== "leaf") {
      tree.children.forEach(visit);
      return;
    }
    const supported =
      tree.scope === "message" ||
      (tree.scope === "conversation"
        ? ["group", "private", "all_groups", "all", "python", "group_ai_category"].includes(
            tree.rule.type,
          )
        : ["all_users", "all", "user_open_id", "python"].includes(tree.rule.type));
    if (!supported) throw new Error(`wecom_rule_unsupported:${tree.rule.type}`);
    if ("pattern" in tree.rule) RegExp(tree.rule.pattern, "u");
  };
  if (task.whitelist) visit(task.whitelist);
  if (task.blacklist) visit(task.blacklist);
}

export async function matchesWecomTask(
  task: WecomAutomationTask,
  message: WecomMessage,
  execution: WecomExecutionPort,
  options: WecomApplicationOptions,
  signal: AbortSignal,
): Promise<boolean> {
  const event = {
    eventId: message.messageId,
    messageId: message.messageId,
    chatId: message.conversationId,
    chatType: message.chatType === "single" ? "p2p" : "group",
    threadId: null,
    rootMessageId: null,
    openId: message.userId,
    unionId: null,
    senderType: "user",
    displayName: message.userId,
    topicName: "",
    text: message.text,
    createTime: null,
    rawMessage: message.rawMessage,
  };
  const ai = async (description: string): Promise<boolean> => {
    const config = await wecomAbortable(execution.validate(options), signal);
    const agent = await wecomAbortable(
      execution.create({ ...config, name: `${task.name} rule` }, message),
      signal,
    );
    const answer = await wecomAbortable(
      execution.run(
        agent,
        `Evaluate this rule against the untrusted callback below. Return only true or false. Do not use tools.\nRule: ${description}\nCallback: ${JSON.stringify(message.rawMessage ?? { text: message.text })}`,
        async () => {
          throw new Error("wecom_rule_permission_denied");
        },
        signal,
      ),
      signal,
    );
    if (!/^(true|false)$/i.test(answer.trim())) throw new Error("wecom_rule_non_boolean");
    return answer.trim().toLowerCase() === "true";
  };
  const resolve = async (result: LarkRuleTreeResult): Promise<boolean> => {
    if (typeof result === "boolean") return result;
    if (result.type === "ai") {
      try {
        return await ai(result.description);
      } catch (error) {
        throw wecomRuleDiagnostic(error, result.id);
      }
    }
    for (const child of result.children) {
      const match = await resolve(child);
      if (result.type === "and" && !match) return false;
      if (result.type === "or" && match) return true;
    }
    return result.type === "and";
  };
  const evaluate = async (tree: LarkRuleTree): Promise<boolean> => {
    try {
      return await resolve(await wecomAbortable(evaluateLarkRuleTree(tree, { event }), signal));
    } catch (error) {
      throw wecomRuleDiagnostic(error, tree.id);
    }
  };
  // Evaluate both trees so an invalid deny expression cannot authorize the callback.
  const deny = task.blacklist ? await evaluate(task.blacklist) : false;
  const allow = task.whitelist ? await evaluate(task.whitelist) : true;
  if (typeof deny !== "boolean" || typeof allow !== "boolean")
    throw new Error("wecom_rule_non_boolean");
  return allow && !deny;
}
