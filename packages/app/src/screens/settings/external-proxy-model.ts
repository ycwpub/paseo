export interface ResolveExternalProxyUiStateInput {
  featureAdvertised: boolean;
  configuredEnabled: boolean | undefined;
}

export interface ExternalProxyUiState {
  available: boolean;
  enabled: boolean;
  switchDisabled: boolean;
  hint: string;
}

export function resolveExternalProxyUiState(
  input: ResolveExternalProxyUiStateInput,
): ExternalProxyUiState {
  if (!input.featureAdvertised) {
    return {
      available: false,
      enabled: false,
      switchDisabled: true,
      hint: "外部代理需要 Debian、VE Linux 或通过网络隔离自检的 macOS Host。",
    };
  }
  const enabled = input.configuredEnabled === true;
  return {
    available: true,
    enabled,
    switchDisabled: false,
    hint: enabled
      ? "所有 Project 请求均通过外部代理，并应用各 Project 的白名单和黑名单。"
      : "关闭时记录遵循代理配置的 Project 请求，不拦截；可基于请求历史配置黑白名单。",
  };
}
