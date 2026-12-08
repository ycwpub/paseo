import { describe, expect, it } from "vitest";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "../messages.js";
import {
  MODEL_API_INVOCATION_LIST_LIMIT,
  MODEL_API_RESULT_ERROR_LIMIT,
  ModelApiInvocationsListResponseSchema,
  ModelApiInvocationViewSchema,
  ModelApiStatusGetResponseSchema,
  ModelApiStatusViewSchema,
} from "./model-api-messages.js";

describe("model-api 只读状态协议", () => {
  it("状态视图为脱敏 strict 结构，拒绝 clientToken 明文字段", () => {
    const view = {
      provider: "mir",
      providerSupported: true,
      grantAliases: ["default", "fast"],
      maxBodyBytes: 1_000_000,
      maxConcurrency: 4,
      defaultDeadlineMs: 300_000,
      clientTokenSet: true,
    };
    expect(ModelApiStatusViewSchema.safeParse(view).success).toBe(true);
    expect(ModelApiStatusViewSchema.safeParse({ ...view, clientToken: "secret" }).success).toBe(
      false,
    );
    expect(ModelApiStatusViewSchema.safeParse({ ...view, extra: true }).success).toBe(false);
  });

  it("status.get 响应支持未启用（enabled=false, view=null）", () => {
    const parsed = ModelApiStatusGetResponseSchema.parse({
      type: "modelApi.status.get.response",
      payload: { requestId: "req-1", enabled: false, view: null },
    });
    expect(parsed.payload).toMatchObject({ enabled: false, view: null });
  });

  it("调用列表数量上限与 result/error 长度上限生效", () => {
    const invocation = {
      id: "inv-1",
      model: "anthropic/claude-sonnet-4-20250514",
      status: "completed",
      createdAt: 1,
      deadlineAt: 2,
      result: "x".repeat(MODEL_API_RESULT_ERROR_LIMIT),
      error: null,
    };
    expect(ModelApiInvocationViewSchema.safeParse(invocation).success).toBe(true);
    expect(
      ModelApiInvocationViewSchema.safeParse({
        ...invocation,
        result: "x".repeat(MODEL_API_RESULT_ERROR_LIMIT + 1),
      }).success,
    ).toBe(false);
    const invocations = Array.from({ length: MODEL_API_INVOCATION_LIST_LIMIT }, (_, i) => ({
      ...invocation,
      id: `inv-${i}`,
    }));
    expect(
      ModelApiInvocationsListResponseSchema.safeParse({
        type: "modelApi.invocations.list.response",
        payload: { requestId: "req-2", invocations },
      }).success,
    ).toBe(true);
    expect(
      ModelApiInvocationsListResponseSchema.safeParse({
        type: "modelApi.invocations.list.response",
        payload: { requestId: "req-2", invocations: [...invocations, invocation] },
      }).success,
    ).toBe(false);
  });

  it("modelApi.* 消息已注册进会话 wire 联合类型", () => {
    expect(
      SessionInboundMessageSchema.safeParse({
        type: "modelApi.status.get.request",
        requestId: "req-3",
      }).success,
    ).toBe(true);
    expect(
      SessionInboundMessageSchema.safeParse({
        type: "modelApi.invocations.list.request",
        requestId: "req-4",
      }).success,
    ).toBe(true);
    expect(
      SessionOutboundMessageSchema.safeParse({
        type: "modelApi.status.get.response",
        payload: { requestId: "req-3", enabled: false, view: null },
      }).success,
    ).toBe(true);
    expect(
      SessionOutboundMessageSchema.safeParse({
        type: "status",
        payload: {
          status: "server_info",
          serverId: "host",
          features: { modelApi: true },
        },
      }).success,
    ).toBe(true);
  });
});
