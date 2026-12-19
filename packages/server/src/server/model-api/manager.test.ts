import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelApiManager } from "./manager.js";
import { createModelInvocationService } from "./service.js";
import { modelApiConfigPath } from "./store.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function makeManager(home = mkdtempSync(path.join(os.tmpdir(), "paseo-model-api-manager-"))) {
  roots.push(home);
  const service = createModelInvocationService({ maxConcurrency: 4, defaultDeadlineMs: 30_000 });
  const createInfer = vi.fn(async () => async () => "");
  const manager = new ModelApiManager({
    paseoHome: home,
    service,
    resolveRuntimeSettings: () => undefined,
    createInfer,
  });
  return { home, manager, service, createInfer };
}

const BASE_INPUT = {
  enabled: true,
  provider: "claude",
  grants: [{ alias: "default", model: "claude-sonnet-4-5" }],
  maxBodyBytes: 1_000_000,
  maxConcurrency: 4,
  defaultDeadlineMs: 30_000,
};

describe("ModelApiManager", () => {
  it("尚未配置时返回关闭状态与空视图", () => {
    const { manager } = makeManager();
    expect(manager.getConfig()).toBeUndefined();
    expect(manager.isEnabled()).toBe(false);
    expect(manager.getConfigView()).toBeNull();
    expect(manager.getStatusView()).toBeNull();
  });

  it("首次保存需要 clientToken，保存后持久化并即时生效", () => {
    const { home, manager } = makeManager();
    expect(() => manager.saveConfig(BASE_INPUT)).toThrow("Token");
    const view = manager.saveConfig(BASE_INPUT, "secret-token");
    expect(view).toMatchObject({
      enabled: true,
      provider: "claude",
      clientTokenSet: true,
      providerSupported: true,
      grants: [{ alias: "default", model: "claude-sonnet-4-5" }],
    });
    expect(manager.isEnabled()).toBe(true);
    expect(manager.getConfig()?.clientToken).toBe("secret-token");
    const persisted = JSON.parse(readFileSync(modelApiConfigPath(home), "utf8"));
    expect(persisted).toMatchObject({ enabled: true, clientToken: "secret-token" });
    expect(JSON.stringify(view)).not.toContain("secret-token");
  });

  it("关闭开关保留 token 并动态生效", () => {
    const { manager } = makeManager();
    manager.saveConfig(BASE_INPUT, "secret-token");
    const disabled = manager.saveConfig({ ...BASE_INPUT, enabled: false });
    expect(disabled).toMatchObject({ enabled: false, clientTokenSet: true });
    expect(manager.isEnabled()).toBe(false);
    expect(manager.getConfig()?.clientToken).toBe("secret-token");
  });

  it("更换 token 时覆盖旧 token，省略时沿用旧 token", () => {
    const { manager } = makeManager();
    manager.saveConfig(BASE_INPUT, "token-1");
    manager.saveConfig({ ...BASE_INPUT, maxConcurrency: 8 });
    expect(manager.getConfig()?.clientToken).toBe("token-1");
    manager.saveConfig({ ...BASE_INPUT, maxConcurrency: 8 }, "token-2");
    expect(manager.getConfig()?.clientToken).toBe("token-2");
  });

  it("拒绝不支持的 provider 和重复别名", () => {
    const { manager } = makeManager();
    expect(() => manager.saveConfig({ ...BASE_INPUT, provider: "mir" }, "token")).toThrow("不支持");
    expect(() =>
      manager.saveConfig(
        {
          ...BASE_INPUT,
          grants: [
            { alias: "same", model: "a" },
            { alias: "same", model: "b" },
          ],
        },
        "token",
      ),
    ).toThrow("重复");
    expect(manager.getConfig()).toBeUndefined();
  });

  it("从已有配置文件加载并根据所选 provider 创建推理后端", async () => {
    const { home, manager, createInfer } = makeManager();
    // 重新写一份配置后再创建 manager
    const configPath = modelApiConfigPath(home);
    mkdirSync(path.dirname(configPath), { recursive: true });
    writeFileSync(configPath, JSON.stringify({ ...BASE_INPUT, clientToken: "saved-token" }));
    const reloaded = makeManager(home);
    reloaded.manager.saveConfig({ ...BASE_INPUT, enabled: true });
    expect(reloaded.manager.isEnabled()).toBe(true);
    await reloaded.manager.infer(
      { model: "default", messages: [{ role: "user", content: "hi" }] },
      "claude-sonnet-4-5",
      new AbortController().signal,
    );
    expect(reloaded.createInfer).toHaveBeenCalledTimes(1);
    expect(reloaded.createInfer).toHaveBeenCalledWith("claude", undefined);
    // 未使用旧 manager 的 mock
    expect(manager).not.toBe(reloaded.manager);
    expect(createInfer).not.toHaveBeenCalled();
  });

  it("关闭时不执行推理", async () => {
    const { manager } = makeManager();
    manager.saveConfig({ ...BASE_INPUT, enabled: false }, "token");
    await expect(
      manager.infer(
        { model: "default", messages: [{ role: "user", content: "hi" }] },
        "claude-sonnet-4-5",
        new AbortController().signal,
      ),
    ).rejects.toThrow("未开启");
  });
});
