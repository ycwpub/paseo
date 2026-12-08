import { describe, expect, it } from "vitest";
import { runLocalModelApiStatus, resolveModelApiStatusFromEnv } from "./command.js";
import type { ModelApiConfig } from "./config.js";

function makeConfig(overrides: Partial<ModelApiConfig> = {}): ModelApiConfig {
  return {
    clientToken: "secret-token-123",
    grants: [
      { alias: "default", model: "anthropic/claude-sonnet-4-20250514" },
      { alias: "fast", model: "anthropic/claude-haiku-4-20250514" },
    ],
    maxBodyBytes: 1_000_000,
    maxConcurrency: 4,
    defaultDeadlineMs: 300_000,
    provider: "mir",
    ...overrides,
  };
}

describe("runLocalModelApiStatus", () => {
  it("Claude 独立零工具 provider 受支持", () => {
    const view = runLocalModelApiStatus(makeConfig({ provider: "claude" }));
    expect(view.providerSupported).toBe(true);
  });

  it.each(["mir", "mojo", "dsh", "codex"])("未证明零工具的 %s 不伪称 B17 支持", (provider) => {
    expect(runLocalModelApiStatus(makeConfig({ provider })).providerSupported).toBe(false);
  });

  it("provider 未受支持时 providerSupported 为 false", () => {
    const view = runLocalModelApiStatus(makeConfig({ provider: "unknown-provider" }));
    expect(view.providerSupported).toBe(false);
  });

  it("grantAliases 仅含 alias，不含真实 model", () => {
    const view = runLocalModelApiStatus(makeConfig());
    expect(view.grantAliases).toEqual(["default", "fast"]);
  });

  it("clientTokenSet 反映 clientToken 是否非空", () => {
    expect(runLocalModelApiStatus(makeConfig({ clientToken: "x" })).clientTokenSet).toBe(true);
    expect(runLocalModelApiStatus(makeConfig({ clientToken: "" })).clientTokenSet).toBe(false);
  });

  it("序列化视图不含 clientToken 与 grant.model 明文", () => {
    const config = makeConfig();
    const serialized = JSON.stringify(runLocalModelApiStatus(config));
    expect(serialized).not.toContain(config.clientToken);
    expect(serialized).not.toContain(config.grants[0].model);
    expect(serialized).not.toContain(config.grants[1].model);
  });
});

describe("resolveModelApiStatusFromEnv", () => {
  it("未提供（缺少 PASEO_MODEL_API_* 配置）返回 null", () => {
    expect(resolveModelApiStatusFromEnv({})).toBeNull();
  });

  it("仅提供 token 但缺 grants 时返回 null", () => {
    expect(
      resolveModelApiStatusFromEnv({
        PASEO_MODEL_API_CLIENT_TOKEN: "secret",
      }),
    ).toBeNull();
  });

  it("提供完整配置返回脱敏视图", () => {
    const view = resolveModelApiStatusFromEnv({
      PASEO_MODEL_API_CLIENT_TOKEN: "secret",
      PASEO_MODEL_API_GRANTS:
        "default=anthropic/claude-sonnet-4-20250514,fast=anthropic/claude-haiku-4-20250514",
      PASEO_MODEL_API_PROVIDER: "mojo",
    });
    expect(view).not.toBeNull();
    expect(view).toMatchObject({
      provider: "mojo",
      providerSupported: false,
      grantAliases: ["default", "fast"],
      clientTokenSet: true,
    });
    // 脱敏：视图对象不应包含 clientToken 明文与 grant.model。
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain("secret");
    expect(serialized).not.toContain("anthropic/claude-sonnet-4-20250514");
    expect(serialized).not.toContain("anthropic/claude-haiku-4-20250514");
  });
});
