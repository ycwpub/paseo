import type { LarkRuleTree } from "@getpaseo/protocol/messages";
import { migrateLarkTriggerRules } from "@getpaseo/protocol/channel/lark/trigger-rules";
import { resolveLarkRuleFormTrees, type LarkRuleFormFields } from "./lark-rule-tree-form-model";
import {
  LarkTaskIdentitySchema,
  larkTaskIdentityKey,
  resolveLarkTaskIdentities,
  type LarkTaskIdentity,
  type LarkTaskDirectoryBinding,
  type LarkTaskReplyChatBinding,
} from "@getpaseo/protocol/channel/lark/task-identity";

export interface LarkTaskIdentityForm {
  readIdentity?: LarkTaskIdentity;
  replyIdentity?: LarkTaskIdentity;
  identityBindings?: LarkTaskDirectoryBinding[];
  listenChats?: string[];
  replyChatBindings?: LarkTaskReplyChatBinding[];
  triggerPrefix?: string;
  replyMode?: "direct" | "quote" | "thread";
  replyInTopic?: boolean;
  sendMode?: "auto" | "review";
}

type IdentityForm = LarkTaskIdentityForm &
  LarkRuleFormFields & {
    botId: string | null;
    audienceAllowTree?: LarkRuleTree | null;
    audienceDenyTree?: LarkRuleTree | null;
    messageAllowTree?: LarkRuleTree | null;
    messageDenyTree?: LarkRuleTree | null;
    answerEvaluationEnabled?: boolean;
  };

export function taskIdentityFormFields(input: LarkTaskIdentityForm): LarkTaskIdentityForm {
  const fields: LarkTaskIdentityForm = {};
  for (const key of [
    "readIdentity",
    "replyIdentity",
    "identityBindings",
    "listenChats",
    "replyChatBindings",
    "triggerPrefix",
    "replyMode",
    "replyInTopic",
    "sendMode",
  ] as const) {
    if (input[key] !== undefined) Object.assign(fields, { [key]: input[key] });
  }
  return fields;
}

export function taskFormIdentities(form: IdentityForm) {
  return resolveLarkTaskIdentities({ ...form, botId: form.botId ?? "" });
}

export function switchTaskReadIdentity<T extends IdentityForm>(
  form: T,
  next: LarkTaskIdentity,
): T & IdentityForm {
  form = migrateLarkTriggerRules(form);
  const current = taskFormIdentities(form);
  const oldKey = larkTaskIdentityKey(current.read);
  const nextKey = larkTaskIdentityKey(next);
  if (oldKey === nextKey) return form;
  const nextReply = larkTaskIdentityKey(current.reply) === oldKey ? next : current.reply;
  const saved: LarkTaskDirectoryBinding = {
    identity: current.read,
    ...resolveLarkRuleFormTrees(form),
    listenChats: form.listenChats ?? [],
    replyChatBindings: (form.replyChatBindings ?? []).map((entry) =>
      bindReplyChat(
        entry,
        entry.readIdentity ?? current.read,
        entry.replyIdentity ?? current.reply,
      ),
    ),
  };
  const bindings = [
    ...(form.identityBindings ?? []).filter(
      (entry) => larkTaskIdentityKey(entry.identity) !== oldKey,
    ),
    saved,
  ];
  const restored = bindings.find((entry) => larkTaskIdentityKey(entry.identity) === nextKey);
  return {
    ...form,
    readIdentity: next,
    replyIdentity: nextReply,
    identityBindings: bindings,
    ...(next.type === "bot" ? { botId: next.botId } : {}),
    audienceAllowTree: restored?.audienceAllowTree ?? null,
    audienceDenyTree: restored?.audienceDenyTree ?? null,
    messageAllowTree: restored?.messageAllowTree ?? null,
    messageDenyTree: restored?.messageDenyTree ?? null,
    listenChats: restored?.listenChats ?? [],
    replyChatBindings: (restored?.replyChatBindings ?? []).filter(
      (entry) =>
        (!entry.readIdentity || larkTaskIdentityKey(entry.readIdentity) === nextKey) &&
        (!entry.replyIdentity ||
          larkTaskIdentityKey(entry.replyIdentity) === larkTaskIdentityKey(nextReply)),
    ),
  };
}

export function buildTaskIdentityInput(
  form: IdentityForm,
  supported?: boolean,
): LarkTaskIdentityForm {
  if (!form.readIdentity && !form.replyIdentity) return taskIdentityFormFields(form);
  if (supported === false) throw new Error("请更新宿主后再切换任务身份");
  const { read, reply } = taskFormIdentities(form);
  LarkTaskIdentitySchema.parse(read);
  LarkTaskIdentitySchema.parse(reply);
  validateTaskIdentityForm(form, read, reply);
  return {
    ...taskIdentityFormFields(form),
    readIdentity: read,
    replyIdentity: reply,
    ...(form.replyChatBindings
      ? {
          replyChatBindings: form.replyChatBindings.map((entry) =>
            bindReplyChat(entry, read, reply),
          ),
        }
      : {}),
  };
}

function bindReplyChat(
  entry: LarkTaskReplyChatBinding,
  read: LarkTaskIdentity,
  reply: LarkTaskIdentity,
): LarkTaskReplyChatBinding {
  return { ...entry, readIdentity: read, replyIdentity: reply };
}

function validateTaskIdentityForm(
  form: IdentityForm,
  read: LarkTaskIdentity,
  reply: LarkTaskIdentity,
): void {
  if (reply.type === "user" && form.answerEvaluationEnabled)
    throw new Error("用户身份不支持机器人 CardKit 评价按钮，请关闭回答评价后保存");
  if (read.type === "user" && (form.listenChats ?? []).some((id) => !/^\d+$/u.test(id)))
    throw new Error("个人账号监听会话必须使用该账号目录中的数字 ID");
  if (read.type === "user") {
    for (const tree of [
      form.audienceAllowTree,
      form.audienceDenyTree,
      form.messageAllowTree,
      form.messageDenyTree,
    ])
      validatePersonalTree(tree);
  }
  for (const entry of form.replyChatBindings ?? []) {
    validateReplyChat(entry, read, reply);
  }
  if (larkTaskIdentityKey(read) !== larkTaskIdentityKey(reply) && !form.replyChatBindings?.length)
    throw new Error("读取与回答身份不同，请配置原会话到回答会话的映射");
}

function validateReplyChat(
  entry: LarkTaskReplyChatBinding,
  read: LarkTaskIdentity,
  reply: LarkTaskIdentity,
): void {
  if (
    (entry.readIdentity && larkTaskIdentityKey(entry.readIdentity) !== larkTaskIdentityKey(read)) ||
    (entry.replyIdentity && larkTaskIdentityKey(entry.replyIdentity) !== larkTaskIdentityKey(reply))
  )
    throw new Error("回答会话映射属于其他身份，请重新配置");
  if (!entry.sourceChatId.trim() || !entry.destinationChatId.trim())
    throw new Error("请填写完整的回答会话映射");
  if (read.type === "user" && !/^\d+$/u.test(entry.sourceChatId))
    throw new Error("个人账号原会话必须使用数字 ID");
  if (reply.type === "user" && !/^\d+$/u.test(entry.destinationChatId))
    throw new Error("个人账号回答会话必须使用数字 ID");
}

function validatePersonalTree(tree: LarkRuleTree | null | undefined): void {
  if (!tree) return;
  if (tree.type !== "leaf") {
    tree.children.forEach(validatePersonalTree);
    return;
  }
  const rule = tree.rule;
  if (rule.type === "user_email" || rule.type === "bot_app_id")
    throw new Error("个人账号规则不能使用机器人邮箱或应用目录");
  let id: string | null = null;
  if ("openId" in rule) id = rule.openId;
  else if ("chatId" in rule) id = rule.chatId;
  if (id && !/^\d+$/u.test(id)) throw new Error("个人账号规则必须使用该账号目录中的数字 ID");
}
