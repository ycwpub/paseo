const messages = new Map<string, string>([
  ["需要主机管理权限", "需要主机管理权限"],
  ["wecom_management_required", "需要主机管理权限"],
  ["wecom_management_revoked", "主机管理权限已撤销，请重新打开申请页"],
  ["wecom_project_not_found", "Project 不存在或已归档，请重新选择"],
  ["wecom_project_directory_mismatch", "工作目录与 Project 目录不一致，请重新选择 Project"],
  ["wecom_project_directory_missing", "工作目录不存在或不是目录，请检查所选 Project"],
  ["wecom_project_required", "请选择 Project 或填写工作目录"],
  ["wecom_provider_required", "请选择 Agent / Provider"],
  ["wecom_execution_configuration_invalid", "Agent 或模型不可用，请检查所选配置"],
  ["wecom_bot_already_configured", "此主机已配置企业微信机器人，请返回概览绑定身份或续办"],
  ["wecom_existing_bot_required", "请先配置已有机器人的 Bot ID 和 Secret"],
  ["wecom_bot_already_owned", "此机器人已绑定本人身份，请返回概览"],
  ["wecom_application_busy", "企业微信申请正在处理，请稍后重试"],
  ["wecom_application_resume_required", "此主机已有待续办申请，请使用原管理身份续办或取消"],
  ["wecom_application_not_found", "未找到申请任务，请确认任务 ID 和主机管理身份"],
  ["wecom_application_interrupted", "申请被中断，请重试此任务继续"],
  ["wecom_application_expired", "申请已过期，请返回后重新申请"],
  ["wecom_qr_expired", "授权二维码已过期，请刷新二维码"],
  ["wecom_qr_request_timeout", "获取企业微信授权二维码超时，请检查网络后重试"],
  ["wecom_qr_request_failed", "无法获取企业微信授权二维码，请检查网络后重试"],
  ["wecom_qr_invalid_response", "企业微信授权服务返回异常，请稍后重试"],
]);

/** Only fixed local messages reach the UI; never forward provider or upstream response text. */
export function wecomApplicationErrorMessage(error: unknown): string {
  let code = "";
  if (error instanceof Error) code = error.message;
  else if (typeof error === "string") code = error;
  return messages.get(code) ?? "企业微信申请操作失败，请检查当前步骤并重试";
}
