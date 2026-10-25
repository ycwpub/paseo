import { describe, expect, it } from "vitest";

import { resolveExternalProxyUiState } from "./external-proxy-model";

describe("resolveExternalProxyUiState", () => {
  it("enables the switch on Debian and reflects persisted state", () => {
    expect(
      resolveExternalProxyUiState({
        featureAdvertised: true,
        configuredEnabled: true,
      }),
    ).toEqual({
      available: true,
      enabled: true,
      switchDisabled: false,
      hint: "所有 Project 请求均通过外部代理，并应用各 Project 的白名单和黑名单。",
    });
  });

  it("defaults the Debian switch off", () => {
    expect(
      resolveExternalProxyUiState({
        featureAdvertised: true,
        configuredEnabled: undefined,
      }),
    ).toEqual({
      available: true,
      enabled: false,
      switchDisabled: false,
      hint: "关闭时记录遵循代理配置的 Project 请求，不拦截；可基于请求历史配置黑白名单。",
    });
  });

  it("disables and forces the switch off on unavailable or old servers", () => {
    expect(
      resolveExternalProxyUiState({
        featureAdvertised: false,
        configuredEnabled: true,
      }),
    ).toEqual({
      available: false,
      enabled: false,
      switchDisabled: true,
      hint: "外部代理需要 Debian、VE Linux 或通过网络隔离自检的 macOS Host。",
    });
  });
});
