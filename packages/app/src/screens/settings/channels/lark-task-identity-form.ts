import type { LarkRuleTree } from "@getpaseo/protocol/messages";
import { migrateLarkTriggerRules } from "@getpaseo/protocol/channel/lark/trigger-rules";
import { resolveLarkRuleFormTrees, type LarkRuleFormFields } from "./lark-rule-tree-form-model";
import {
  LarkTaskIdentitySchema,
  assertLarkTaskIdentityPair,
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

export function taskIdentityFormFields(
  input: LarkTaskIdentityForm & { botId?: string | null },
  allowBotReply = false,
): LarkTaskIdentityForm {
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
  if (!input.readIdentity && !input.replyIdentity) return fields;
  // Keep the reader's directory and rules authoritative when editing older mixed identities.
  const { read, reply } = resolveLarkTaskIdentities({ ...input, botId: input.botId ?? "" });
  const selectedReply =
    allowBotReply && read.type === "user" && reply.type === "bot" ? reply : read;
  return {
    ...fields,
    readIdentity: read,
    replyIdentity: selectedReply,
    ...(fields.replyChatBindings
      ? { replyChatBindings: pairReplyChats(fields.replyChatBindings, read, selectedReply, reply) }
      : {}),
    ...(fields.identityBindings
      ? {
          identityBindings: fields.identityBindings.map((entry) =>
            normalizeDirectoryBinding(entry, allowBotReply),
          ),
        }
      : {}),
  };
}

export function taskFormIdentities(form: IdentityForm, allowBotReply = false) {
  const { read, reply } = resolveLarkTaskIdentities({ ...form, botId: form.botId ?? "" });
  return {
    read,
    reply: allowBotReply && read.type === "user" && reply.type === "bot" ? reply : read,
  };
}

export function switchTaskIdentity<T extends IdentityForm>(
  form: T,
  next: LarkTaskIdentity,
  allowBotReply = false,
): T & IdentityForm {
  form = migrateLarkTriggerRules(form);
  const current = taskFormIdentities(form, allowBotReply);
  const oldKey = larkTaskIdentityKey(current.read);
  const nextKey = larkTaskIdentityKey(next);
  const normalized = { ...form, ...taskIdentityFormFields(form, allowBotReply) };
  if (oldKey === nextKey)
    return { ...normalized, readIdentity: next, replyIdentity: current.reply };
  const saved: LarkTaskDirectoryBinding = {
    identity: current.read,
    ...resolveLarkRuleFormTrees(form),
    listenChats: form.listenChats ?? [],
    replyChatBindings: normalized.replyChatBindings ?? [],
  };
  const bindings = [
    ...(normalized.identityBindings ?? []).filter(
      (entry) => larkTaskIdentityKey(entry.identity) !== oldKey,
    ),
    saved,
  ];
  const restored = bindings.find((entry) => larkTaskIdentityKey(entry.identity) === nextKey);
  return {
    ...normalized,
    readIdentity: next,
    replyIdentity: next,
    identityBindings: bindings,
    ...(next.type === "bot" ? { botId: next.botId } : {}),
    audienceAllowTree: restored?.audienceAllowTree ?? null,
    audienceDenyTree: restored?.audienceDenyTree ?? null,
    messageAllowTree: restored?.messageAllowTree ?? null,
    messageDenyTree: restored?.messageDenyTree ?? null,
    listenChats: restored?.listenChats ?? [],
    replyChatBindings: pairReplyChats(restored?.replyChatBindings ?? [], next, next, next),
  };
}

export function switchTaskReplyIdentity<T extends IdentityForm>(
  form: T,
  next: LarkTaskIdentity,
): T {
  const { read, reply } = taskFormIdentities(form, true);
  assertLarkTaskIdentityPair(read, next, true);
  if (larkTaskIdentityKey(reply) === larkTaskIdentityKey(next)) return form;
  return {
    ...form,
    replyIdentity: next,
    ...(next.type === "bot" ? { botId: next.botId } : {}),
    replyChatBindings: [],
    identityBindings: form.identityBindings?.map((entry) =>
      larkTaskIdentityKey(entry.identity) === larkTaskIdentityKey(read)
        ? { ...entry, replyChatBindings: [] }
        : entry,
    ),
  };
}

export function buildTaskIdentityInput(
  form: IdentityForm,
  supported?: boolean,
  allowBotReply = false,
): LarkTaskIdentityForm {
  if (!form.readIdentity && !form.replyIdentity) return taskIdentityFormFields(form);
  if (supported === false) throw new Error("请更新宿主后再切换任务身份");
  if (allowBotReply) {
    const { read, reply } = resolveLarkTaskIdentities({ ...form, botId: form.botId ?? "" });
    assertLarkTaskIdentityPair(read, reply, true);
  }
  let fields = taskIdentityFormFields(form, allowBotReply);
  const selected = taskFormIdentities(form, allowBotReply);
  if (selected.read.type === "user" && selected.reply.type === "bot") {
    fields = {
      ...fields,
      replyChatBindings: [],
      identityBindings: fields.identityBindings?.map((entry) =>
        larkTaskIdentityKey(entry.identity) === larkTaskIdentityKey(selected.read)
          ? { ...entry, replyChatBindings: [] }
          : entry,
      ),
    };
  }
  const normalized = { ...form, ...fields };
  const { read, reply } = taskFormIdentities(normalized, allowBotReply);
  LarkTaskIdentitySchema.parse(read);
  LarkTaskIdentitySchema.parse(reply);
  validateTaskIdentityForm(normalized, read, reply);
  return fields;
}

function normalizeDirectoryBinding(
  entry: LarkTaskDirectoryBinding,
  allowBotReply: boolean,
): LarkTaskDirectoryBinding {
  if (!entry.replyChatBindings) return entry;
  return {
    ...entry,
    replyChatBindings: entry.replyChatBindings.flatMap((mapping) => {
      const reply = mapping.replyIdentity ?? entry.identity;
      if (allowBotReply && entry.identity.type === "user" && reply.type === "bot")
        return pairReplyChats([mapping], entry.identity, reply, reply);
      return pairReplyChats([mapping], entry.identity, entry.identity, entry.identity);
    }),
  };
}

function pairReplyChats(
  entries: LarkTaskReplyChatBinding[],
  identity: LarkTaskIdentity,
  reply: LarkTaskIdentity,
  originalReply: LarkTaskIdentity,
): LarkTaskReplyChatBinding[] {
  const key = larkTaskIdentityKey(identity);
  return entries
    .filter(
      (entry) =>
        larkTaskIdentityKey(entry.readIdentity ?? identity) === key &&
        larkTaskIdentityKey(entry.replyIdentity ?? originalReply) === larkTaskIdentityKey(reply),
    )
    .map((entry) => bindReplyChat(entry, identity, reply));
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
  if (reply.type === "bot" && /^\d+$/u.test(entry.destinationChatId))
    throw new Error("机器人回答会话不能使用个人账号的数字 ID，请选择机器人可访问的群聊");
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
