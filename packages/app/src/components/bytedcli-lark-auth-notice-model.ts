export function bytedcliLarkAuthNoticeLabels(
  state: "error" | "needs_authorization" | "needs_refresh",
  authorizationUrl: string | null,
) {
  if (state === "error") {
    return { title: "无法检查 bytedcli 飞书授权", actionLabel: "重新检查", canVerify: false };
  }
  if (state === "needs_refresh") {
    return { title: "bytedcli 飞书凭证已过期", actionLabel: "刷新凭证", canVerify: false };
  }
  return {
    title: "bytedcli 飞书需要授权",
    actionLabel: authorizationUrl ? "打开授权链接" : "生成授权链接",
    canVerify: true,
  };
}
