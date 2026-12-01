export function bytedcliLarkAuthNoticeLabels(
  state: "error" | "needs_authorization",
  authorizationUrl: string | null,
) {
  return state === "error"
    ? { title: "无法检查 bytedcli 飞书授权", actionLabel: "重新检查", canVerify: false }
    : {
        title: "bytedcli 飞书需要授权",
        actionLabel: authorizationUrl ? "打开授权链接" : "生成授权链接",
        canVerify: true,
      };
}
