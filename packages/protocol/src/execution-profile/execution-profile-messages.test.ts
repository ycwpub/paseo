import { describe, expect, it } from "vitest";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "../messages.js";
import {
  ExecutionProfileGetResponseSchema,
  ExecutionProfileSetRequestSchema,
  ExecutionProfileSetResponseSchema,
} from "./execution-profile-messages.js";

describe("execution-profile 执行配置协议", () => {
  it("get/set 均为 strict 结构，拒绝未知字段", () => {
    expect(
      ExecutionProfileGetResponseSchema.safeParse({
        type: "executionProfile.get.response",
        payload: { requestId: "req-1", zeroInjection: false },
      }).success,
    ).toBe(true);
    expect(
      ExecutionProfileGetResponseSchema.safeParse({
        type: "executionProfile.get.response",
        payload: { requestId: "req-1", zeroInjection: false, extra: true },
      }).success,
    ).toBe(false);
  });

  it("set.request 要求 zeroInjection 为布尔，非布尔被拒绝", () => {
    expect(
      ExecutionProfileSetRequestSchema.safeParse({
        type: "executionProfile.set.request",
        requestId: "req-2",
        zeroInjection: true,
      }).success,
    ).toBe(true);
    expect(
      ExecutionProfileSetRequestSchema.safeParse({
        type: "executionProfile.set.request",
        requestId: "req-2",
        zeroInjection: "yes",
      }).success,
    ).toBe(false);
  });

  it("set.response 返回保存后的 zeroInjection", () => {
    const parsed = ExecutionProfileSetResponseSchema.parse({
      type: "executionProfile.set.response",
      payload: { requestId: "req-3", zeroInjection: true },
    });
    expect(parsed.payload).toEqual({ requestId: "req-3", zeroInjection: true });
  });

  it("executionProfile.* 消息已注册进会话 wire 联合类型", () => {
    expect(
      SessionInboundMessageSchema.safeParse({
        type: "executionProfile.get.request",
        requestId: "req-4",
      }).success,
    ).toBe(true);
    expect(
      SessionInboundMessageSchema.safeParse({
        type: "executionProfile.set.request",
        requestId: "req-5",
        zeroInjection: true,
      }).success,
    ).toBe(true);
    expect(
      SessionOutboundMessageSchema.safeParse({
        type: "executionProfile.get.response",
        payload: { requestId: "req-4", zeroInjection: false },
      }).success,
    ).toBe(true);
    expect(
      SessionOutboundMessageSchema.safeParse({
        type: "executionProfile.set.response",
        payload: { requestId: "req-5", zeroInjection: true },
      }).success,
    ).toBe(true);
    expect(
      SessionOutboundMessageSchema.safeParse({
        type: "status",
        payload: {
          status: "server_info",
          serverId: "host",
          features: { executionProfile: true },
        },
      }).success,
    ).toBe(true);
  });
});
