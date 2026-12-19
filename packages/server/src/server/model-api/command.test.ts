import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runLocalModelApiStatus, resolveModelApiStatusFromHome } from "./command.js";
import type { ModelApiConfig } from "./config.js";
import { modelApiConfigPath } from "./store.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function makeConfig(overrides: Partial<ModelApiConfig> = {}): ModelApiConfig {
  return {
    enabled: true,
    clientToken: "secret-token-123",
    grants: [
      { alias: "default", model: "anthropic/claude-sonnet-4-20250514" },
      { alias: "fast", model: "anthropic/claude-haiku-4-20250514" },
    ],
    maxBodyBytes: 1_000_000,
    maxConcurrency: 4,
    defaultDeadlineMs: 300_000,
    provider: "claude",
    ...overrides,
  };
}

describe("runLocalModelApiStatus", () => {
  it("Claude 独立零工具 provider 受支持", () => {
    const view = runLocalModelApiStatus(makeConfig({ provider: "claude" }));
    expect(view.providerSupported).toBe(true);
  });

  it.each(["mir", "mojo", "dsh"])("未证明零工具的 %s 不伪称 B17 支持", (provider) => {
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

describe("resolveModelApiStatusFromHome", () => {
  it("未配置时返回 enabled=false 与 null 视图", () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "paseo-model-api-status-"));
    roots.push(home);
    expect(resolveModelApiStatusFromHome(home)).toEqual({ enabled: false, view: null });
  });

  it("从持久化配置文件读取脱敏状态", () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "paseo-model-api-status-"));
    roots.push(home);
    const configPath = modelApiConfigPath(home);
    mkdirSync(path.dirname(configPath), { recursive: true });
    writeFileSync(
      configPath,
      JSON.stringify({
        ...makeConfig({ provider: "claude" }),
      }),
    );
    const result = resolveModelApiStatusFromHome(home);
    expect(result.enabled).toBe(true);
    expect(result.view).toMatchObject({
      provider: "claude",
      providerSupported: true,
      grantAliases: ["default", "fast"],
      clientTokenSet: true,
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("secret-token-123");
    expect(serialized).not.toContain("anthropic/claude-sonnet-4-20250514");
  });

  it("配置为关闭时 enabled=false", () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "paseo-model-api-status-"));
    roots.push(home);
    const configPath = modelApiConfigPath(home);
    mkdirSync(path.dirname(configPath), { recursive: true });
    writeFileSync(configPath, JSON.stringify(makeConfig({ enabled: false })));
    expect(resolveModelApiStatusFromHome(home).enabled).toBe(false);
  });
});
