import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MODEL_API_RESULT_ERROR_LIMIT } from "@getpaseo/protocol/model-api/model-api-messages";
import type { SessionInboundMessage } from "../messages.js";
import type { ProviderRuntimeSettings } from "../agent/provider-launch-config.js";
import { ModelApiSession, sanitizeModelInvocation } from "./model-api-session.js";
import { ModelApiManager } from "./manager.js";
import { createModelInvocationService, type ModelInvocationService } from "./service.js";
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
    grants: [{ alias: "default", model: "anthropic/claude-sonnet-4-20250514" }],
    maxBodyBytes: 1_000_000,
    maxConcurrency: 4,
    defaultDeadlineMs: 300_000,
    provider: "claude",
    ...overrides,
  };
}

function makeService(): ModelInvocationService {
  return createModelInvocationService({ maxConcurrency: 4, defaultDeadlineMs: 300_000 });
}

function makeManager(
  options: {
    config?: ModelApiConfig;
    service?: ModelInvocationService;
    settings?: ProviderRuntimeSettings;
  } = {},
): ModelApiManager {
  const home = mkdtempSync(path.join(os.tmpdir(), "paseo-model-api-session-"));
  roots.push(home);
  const config = options.config ?? makeConfig();
  const configPath = modelApiConfigPath(home);
  mkdirSync(path.dirname(configPath), { recursive: true });
  writeFileSync(configPath, JSON.stringify(config));
  return new ModelApiManager({
    paseoHome: home,
    service: options.service ?? makeService(),
    resolveRuntimeSettings: () => options.settings,
    createInfer: async () => async () => "",
  });
}

function makeSession(runtime: ModelApiManager | undefined) {
  const emitted: unknown[] = [];
  const session = new ModelApiSession(runtime, (message) => emitted.push(message));
  return {
    session,
    last: () => emitted[emitted.length - 1],
    all: () => emitted,
  };
}

describe("ModelApiSession", () => {
  it("未启用（无 runtime）返回 enabled=false 与空列表", () => {
    const { session, last } = makeSession(undefined);
    session.dispatch({
      type: "modelApi.status.get.request",
      requestId: "s1",
    } as SessionInboundMessage);
    expect(last()).toMatchObject({
      type: "modelApi.status.get.response",
      payload: { requestId: "s1", enabled: false, view: null },
    });
    session.dispatch({
      type: "modelApi.invocations.list.request",
      requestId: "s2",
    } as SessionInboundMessage);
    expect(last()).toMatchObject({
      type: "modelApi.invocations.list.response",
      payload: { requestId: "s2", invocations: [] },
    });
  });

  it("启用返回脱敏状态视图，不含 clientToken 明文", () => {
    const config = makeConfig();
    const { session, last } = makeSession(makeManager({ config }));
    session.dispatch({
      type: "modelApi.status.get.request",
      requestId: "s3",
    } as SessionInboundMessage);
    expect(last()).toMatchObject({
      type: "modelApi.status.get.response",
      payload: { requestId: "s3", enabled: true },
    });
    const serialized = JSON.stringify(last());
    expect(serialized).not.toContain(config.clientToken);
    expect(serialized).not.toContain(config.grants[0].model);
  });

  it("配置为关闭时 status enabled=false 但仍返回脱敏视图", () => {
    const { session, last } = makeSession(makeManager({ config: makeConfig({ enabled: false }) }));
    session.dispatch({
      type: "modelApi.status.get.request",
      requestId: "s3b",
    } as SessionInboundMessage);
    expect(last()).toMatchObject({
      payload: { enabled: false, view: { provider: "claude" } },
    });
  });

  it("调用列表对 result/error 做长度上限截断", () => {
    const service = makeService();
    service.start({ id: "inv-1", model: "default" });
    service.complete("inv-1", "r".repeat(MODEL_API_RESULT_ERROR_LIMIT + 100));
    service.start({ id: "inv-2", model: "default" });
    service.fail("inv-2", "e".repeat(MODEL_API_RESULT_ERROR_LIMIT + 100));
    const { session, last } = makeSession(makeManager({ config: makeConfig(), service }));
    session.dispatch({
      type: "modelApi.invocations.list.request",
      requestId: "s4",
    } as SessionInboundMessage);
    const invocations = (
      last() as { payload: { invocations: { result: string | null; error: string | null }[] } }
    ).payload.invocations;
    expect(invocations).toHaveLength(2);
    expect(invocations[0].result).toHaveLength(MODEL_API_RESULT_ERROR_LIMIT);
    expect(invocations[1].error).toHaveLength(MODEL_API_RESULT_ERROR_LIMIT);
  });

  it("非 modelApi.* 消息不处理", () => {
    const { session, all } = makeSession(undefined);
    const result = session.dispatch({
      type: "daemon.get_status.request",
      requestId: "x",
    } as SessionInboundMessage);
    expect(result).toBeUndefined();
    expect(all()).toHaveLength(0);
  });

  it("状态视图与推理使用同一个 Host command 边界判断且不泄露 env", () => {
    const { session, last } = makeSession(
      makeManager({
        settings: {
          command: { mode: "replace", argv: ["claude", "--mcp-config", "private.json"] },
          env: { ANTHROPIC_AUTH_TOKEN: "private-test-token" },
        },
      }),
    );
    session.dispatch({
      type: "modelApi.status.get.request",
      requestId: "configured",
    } as SessionInboundMessage);
    expect(last()).toMatchObject({ payload: { view: { providerSupported: false } } });
    expect(JSON.stringify(last())).not.toContain("private-test-token");
    expect(JSON.stringify(last())).not.toContain("private.json");
  });

  it("config.get 返回可编辑配置但不泄露 token 明文，config.save 持久化并即时生效", () => {
    const manager = makeManager();
    const { session, last } = makeSession(manager);
    session.dispatch({
      type: "modelApi.config.get.request",
      requestId: "cfg-get",
    } as SessionInboundMessage);
    expect(last()).toMatchObject({
      type: "modelApi.config.get.response",
      payload: {
        requestId: "cfg-get",
        config: { enabled: true, provider: "claude", clientTokenSet: true },
      },
    });
    expect(JSON.stringify(last())).not.toContain("secret-token-123");

    session.dispatch({
      type: "modelApi.config.save.request",
      requestId: "cfg-save",
      config: {
        enabled: false,
        provider: "codex",
        grants: [{ alias: "fast", model: "gpt-5-codex" }],
        maxBodyBytes: 2_000_000,
        maxConcurrency: 8,
        defaultDeadlineMs: 60_000,
      },
      clientToken: "new-secret-token",
    } as SessionInboundMessage);
    expect(last()).toMatchObject({
      type: "modelApi.config.save.response",
      payload: {
        requestId: "cfg-save",
        error: null,
        config: {
          enabled: false,
          provider: "codex",
          clientTokenSet: true,
          grants: [{ alias: "fast", model: "gpt-5-codex" }],
        },
      },
    });
    expect(manager.isEnabled()).toBe(false);
    expect(manager.getConfig()?.clientToken).toBe("new-secret-token");

    session.dispatch({
      type: "modelApi.config.save.request",
      requestId: "cfg-bad",
      config: {
        enabled: true,
        provider: "unknown",
        grants: [{ alias: "fast", model: "gpt-5-codex" }],
        maxBodyBytes: 2_000_000,
        maxConcurrency: 8,
        defaultDeadlineMs: 60_000,
      },
    } as SessionInboundMessage);
    expect(last()).toMatchObject({
      type: "modelApi.config.save.response",
      payload: { requestId: "cfg-bad", error: expect.stringContaining("不支持") },
    });
  });

  it("sanitizeModelInvocation 保留 null result/error 并截断超长值", () => {
    const invocation = {
      id: "i",
      model: "m",
      status: "running" as const,
      createdAt: 1,
      deadlineAt: 2,
      result: null,
      error: "x".repeat(MODEL_API_RESULT_ERROR_LIMIT + 5),
    };
    expect(sanitizeModelInvocation(invocation)).toMatchObject({
      result: null,
      error: "x".repeat(MODEL_API_RESULT_ERROR_LIMIT),
    });
  });
});
