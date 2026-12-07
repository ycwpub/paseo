import type { SelectFieldOption } from "@/components/ui/select-field";
import type {
  LarkSubstituteConversationRuleType,
  LarkSubstituteMessageRuleType,
  LarkSubstituteUserRuleType,
} from "./lark-substitute-rule-form-model";

const CONVERSATION_TYPE_OPTIONS: SelectFieldOption<LarkSubstituteConversationRuleType>[] = [
  { id: "group", value: "group", label: "群", description: "选择一个具体群" },
  {
    id: "group_ai_category",
    value: "group_ai_category",
    label: "群 AI 分类",
    description: "由 Agent 根据群名称和消息内容进行语义分类",
  },
  {
    id: "group_name_regex",
    value: "group_name_regex",
    label: "群名称正则表达式",
    description: "使用正则表达式匹配群名称",
  },
  {
    id: "group_first_message_regex",
    value: "group_first_message_regex",
    label: "群首条消息正则",
    description: "使用正则表达式匹配群内最早的一条消息内容",
  },
  { id: "private", value: "private", label: "私聊", description: "匹配授权用户收到的私聊" },
  { id: "bot", value: "bot", label: "机器人", description: "匹配由飞书机器人发送的消息" },
  {
    id: "all_groups",
    value: "all_groups",
    label: "全部群",
    description: "匹配机器人可访问的全部群聊",
  },
  {
    id: "all",
    value: "all",
    label: "全部（群+用户+机器人）",
    description: "匹配群、用户私聊和机器人消息",
  },
  {
    id: "python",
    value: "python",
    label: "Python 脚本",
    description: "脚本接收群 chat_id 字符串，返回布尔表示是否命中",
  },
];

const USER_TYPE_OPTIONS: SelectFieldOption<LarkSubstituteUserRuleType>[] = [
  {
    id: "all_users",
    value: "all_users",
    label: "全部用户",
    description: "匹配会话范围内的全部发言用户",
  },
  {
    id: "user_name",
    value: "user_name",
    label: "用户名称",
    description: "按通讯录名称或消息发送者名称匹配",
  },
  {
    id: "user_open_id",
    value: "user_open_id",
    label: "用户 open_id",
    description: "根据用户名、邮箱或 ou_xxx 搜索并保存唯一 open_id",
  },
  {
    id: "bot_app_id",
    value: "bot_app_id",
    label: "机器人 app_id",
    description: "按发送机器人的 app_id 精确匹配",
  },
  {
    id: "bot_name",
    value: "bot_name",
    label: "机器人名称",
    description: "按消息发送机器人的名称匹配",
  },
  { id: "all_bots", value: "all_bots", label: "全部机器人", description: "匹配全部机器人发送者" },
  { id: "all", value: "all", label: "全部（机器人+用户）", description: "匹配机器人和用户发送者" },
  {
    id: "python",
    value: "python",
    label: "Python 脚本",
    description: "脚本接收发送人 open_id 字符串，返回布尔表示是否命中",
  },
];

const MESSAGE_TYPE_OPTIONS: SelectFieldOption<LarkSubstituteMessageRuleType>[] = [
  {
    id: "ai",
    value: "ai",
    label: "AI 语义",
    description: "由 Agent 根据消息内容语义判断是否命中",
  },
  {
    id: "regex",
    value: "regex",
    label: "正则表达式",
    description: "使用正则表达式匹配消息内容",
  },
  {
    id: "python",
    value: "python",
    label: "Python 脚本",
    description: "脚本接收消息文本字符串，返回布尔表示是否命中",
  },
  {
    id: "equals",
    value: "equals",
    label: "完全相等",
    description: "消息文本与匹配内容完全相同",
  },
  {
    id: "contains",
    value: "contains",
    label: "包含",
    description: "消息文本包含匹配内容",
  },
  {
    id: "not_contains",
    value: "not_contains",
    label: "不包含",
    description: "消息文本不包含匹配内容",
  },
  {
    id: "starts_with",
    value: "starts_with",
    label: "固定开头",
    description: "消息文本以匹配内容开头",
  },
  {
    id: "ends_with",
    value: "ends_with",
    label: "固定结尾",
    description: "消息文本以匹配内容结尾",
  },
];

const GROUP_CONVERSATION_OPTIONS = CONVERSATION_TYPE_OPTIONS.filter((option) =>
  [
    "group",
    "group_ai_category",
    "group_name_regex",
    "group_first_message_regex",
    "all_groups",
    "python",
  ].includes(option.value),
);

export function getLarkSubstituteRuleListOptions({
  groupOnly = false,
}: { groupOnly?: boolean } = {}) {
  return {
    conversation: groupOnly ? GROUP_CONVERSATION_OPTIONS : CONVERSATION_TYPE_OPTIONS,
    user: USER_TYPE_OPTIONS,
    message: MESSAGE_TYPE_OPTIONS,
  };
}
