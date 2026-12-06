export function createLarkCliAuthenticationEnvironment(
  source: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...source, BYTEDCLI_NO_AUTO_UPGRADE: "1" };
  // Host OAuth and document reads use the CLI's saved personal session.
  // Project application credentials select external identity mode instead.
  for (const key of [
    "LARKSUITE_CLI_USER_ACCESS_TOKEN",
    "LARKSUITE_CLI_APP_ID",
    "LARKSUITE_CLI_BRAND",
    "LARKSUITE_CLI_APP_SECRET",
    "LARKSUITE_CLI_TENANT_ACCESS_TOKEN",
    "LARK_CLI_APP_ID",
    "LARK_CLI_APP_SECRET",
    "FEISHU_BOT_APP_ID",
    "FEISHU_BOT_APP_SECRET",
  ]) {
    delete env[key];
  }
  return env;
}
