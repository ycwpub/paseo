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
  LARK_P2P_CHAT: "无法打开与该用户的私聊，请重试；若登录已失效，请重新扫码。",
  LARK_DIRECTORY_TIMEOUT: "群聊或用户搜索超时，请重试；也可输入更完整的名称缩小搜索范围。",
  LARK_PROFILE_QUERY: "请输入有效的用户 ID。",
  LARK_HISTORY_INCOMPLETE: "部分历史消息未读取成功，请重试；本次未返回完整历史。",
  LARK_THREAD_INCOMPLETE: "话题消息未完整读取，请重试。",
  LARK_BACKFILL_GAP: "部分消息尚未读取完整，请稍后重试。",
  LARK_HISTORY_CURSOR_INVALID: "历史读取游标无效，请重新读取此会话历史。",
  LARK_GATEWAY_HTTP: "飞书网关请求失败，请稍后重试。",
  LARK_GATEWAY_STATUS: "飞书网关暂时不可用，请稍后重试。",
  LARK_BAD_RESPONSE: "飞书返回数据格式异常，请稍后重试。",
  LARK_STOPPED: "个人账号连接已停止，请重新连接。",
  LARK_CHAT_OPEN_ID: "无法确认原群会话，请重试。",
  LARK_APP_KEY_FAILED: "无法读取个人账号连接参数，请重新扫码或导入 Cookie。",
  LARK_USER_ID_MISSING: "个人账号信息不完整，请重新扫码登录。",
  LARK_USER_INFO_FAILED: "个人账号信息读取失败，请重试；若登录已失效，请重新扫码。",
};
const networkCodes = new Set([
  "ENOTFOUND",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "ENETUNREACH",
  "ENETDOWN",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);
function errorCode(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  if ("code" in error && error.code !== undefined) return String(error.code);
  const cause = "cause" in error ? (error as { cause?: unknown }).cause : undefined;
  if (cause && typeof cause === "object" && "code" in cause && cause.code !== undefined)
    return String(cause.code);
  return "";
}
// Log only a stable code/name: remote errors may contain Cookie, ticket or URL query credentials.
export function personalErrorCode(error: unknown): string {
  if (error instanceof LarkUserError) return "LARK_USER_ERROR";
  const code = errorCode(error);
  if (code) return code;
  if (error instanceof Error) return error.name;
  return typeof error;
}
// Remote errors may contain Cookie, ticket or URL query credentials. Never forward their text.
export function safePersonalError(error: unknown): string {
  if (error instanceof LarkUserError) return error.message;
  const code = errorCode(error);
  const mapped = messages[code];
  if (mapped) return mapped;
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"))
    return "飞书请求超时，请重试。";
  if (
    networkCodes.has(code) ||
    (error instanceof Error &&
      error.name === "TypeError" &&
      /fetch failed|network/iu.test(error.message))
  )
    return "无法连接飞书服务，请检查网络后重试。";
  return "个人账号操作失败，请重试；若登录已失效，请重新扫码。";
}
