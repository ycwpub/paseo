export class LarkUserError extends Error {}
const messages: Record<string, string> = {
  LARK_MEMBERS_QUERY: "群聊 ID 无效。",
  LARK_MEMBERS_INCOMPLETE: "群成员未完整读取，成员规则未执行；请重试。",
  LARK_SESSION_MISSING: "Cookie 中缺少 session，请复制完整 Cookie。",
  LARK_TICKET_FAILED: "个人账号登录已失效，请重新扫码登录。",
  LARK_QR_INIT_FAILED: "获取个人账号登录二维码失败，请重试。",
  LARK_APP_KEY_MISSING: "无法读取个人账号连接参数，请重新扫码或导入 Cookie。",
  LARK_SEND_REJECTED: "飞书未返回有效消息 ID，请在飞书核对发送结果。",
  LARK_CHAT_PAGINATION: "个人会话列表分页失败，请重试；本次未返回完整列表。",
  LARK_CHAT_INCOMPLETE: "部分个人会话详情未读取成功，请重试；本次未返回完整列表。",
  LARK_CONTACT_QUERY: "请输入有效的联系人姓名或邮箱。",
  LARK_CONTACT_SEARCH: "联系人搜索失败，请重试；若登录已失效，请重新扫码。",
  LARK_CONTACT_PAGINATION: "联系人搜索分页失败，请重试；本次未返回完整结果。",
  LARK_CONTACT_LIMIT: "匹配的联系人较多，请输入更完整的姓名或邮箱缩小搜索范围。",
  LARK_GROUP_QUERY: "请输入有效的群名称或群聊 ID。",
  LARK_GROUP_SEARCH: "群聊搜索失败，请重试；若登录已失效，请重新扫码。",
  LARK_GROUP_PAGINATION: "群聊搜索分页失败，请重试；本次未返回完整结果。",
  LARK_GROUP_LIMIT: "匹配的群聊较多，请输入更完整的群名称缩小搜索范围。",
  LARK_GROUP_LOOKUP: "群聊 ID 查询未返回有效数据，请改用群名称查询或重试。",
  LARK_DIRECTORY_TIMEOUT: "群聊或用户搜索超时，请重试；也可输入更完整的名称缩小搜索范围。",
};
// Remote errors may contain Cookie, ticket or URL query credentials. Never forward their text.
export function safePersonalError(error: unknown): string {
  if (error instanceof LarkUserError) return error.message;
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  return messages[code] ?? "个人账号操作失败，请重试；若登录已失效，请重新扫码。";
}
