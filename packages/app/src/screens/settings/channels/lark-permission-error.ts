const USER_OAUTH_REQUIRED_ERROR_MARKERS = [
  "飞书用户身份未授权或已失效",
  "请先完成 OAuth 授权",
  "请先为 App ID",
  "用户身份权限",
  "缺少",
  "未授权",
  "已过期",
  "重新授权",
  "99991679",
];

const BOT_PERMISSION_ERROR_MARKERS = [
  "飞书机器人应用身份权限不足",
  "请更新机器人权限",
  "当前飞书机器人无法写入",
];

const USER_OAUTH_TEMPORARY_ERROR_MARKERS = [
  "飞书用户授权校验暂时失败",
  "ENETUNREACH",
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "ENOTFOUND",
  "status code 500",
  "status code 502",
  "status code 503",
  "status code 504",
];

export function isLarkUserOAuthRequiredError(message: string): boolean {
  if (isLarkBotPermissionRequiredError(message) || message.includes("under the tenant identity")) {
    return false;
  }
  return (
    ((message.includes("OAuth") || message.includes("用户身份权限")) &&
      USER_OAUTH_REQUIRED_ERROR_MARKERS.some((marker) => message.includes(marker))) ||
    message.includes("应用未获取所需的用户授权") ||
    /request user re-authorization|required one of.*privileges under the user identity/iu.test(
      message,
    )
  );
}

export function isLarkUserOAuthTemporaryError(message: string): boolean {
  return (
    USER_OAUTH_TEMPORARY_ERROR_MARKERS.some((marker) => message.includes(marker)) ||
    /(?:timeout|timed out|network|fetch failed|暂时无法连接|网络不可达)/iu.test(message)
  );
}

export function isLarkBotPermissionRequiredError(message: string): boolean {
  return BOT_PERMISSION_ERROR_MARKERS.some((marker) => message.includes(marker));
}
