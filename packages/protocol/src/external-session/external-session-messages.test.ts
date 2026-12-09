import { describe, expect, it } from "vitest";
import { validateWSOutboundMessage } from "../validation/ws-outbound.js";
import {
  EXTERNAL_SESSION_INPUT_LIMIT,
  ExternalSessionAttachRequestSchema,
  ExternalSessionAttachResponseSchema,
  ExternalSessionBindingSchema,
  ExternalSessionDescriptorSchema,
  ExternalSessionDetachRequestSchema,
  ExternalSessionDetachResponseSchema,
  ExternalSessionDiscoverRequestSchema,
  ExternalSessionDiscoverResponseSchema,
  ExternalSessionListRequestSchema,
  ExternalSessionListResponseSchema,
  ExternalSessionSendRequestSchema,
  ExternalSessionSendResponseSchema,
} from "./external-session-messages.js";

function identity() {
  return {
    pid: 1001,
    startTime: 1_000_000,
    executable: "claude",
    uid: 501,
    sourceEndpoint: "/dev/ttys001",
    nativeSession: "sess-a",
  };
}

function binding() {
  return {
    bindingId: "b-1",
    ...identity(),
    exclusiveLease: true,
    shared: false,
    generation: 1,
    cursor: 0,
    maxCursor: 10_000,
    leasedUntil: 2_000_000,
    attachedAt: 1_000_000,
  };
}

describe("external-session-messages", () => {
  it.each([
    ["externalSession.attach.response", { ok: true, binding: binding() }],
    ["externalSession.attach.response", { ok: false, reason: "isolation-refused" }],
    ["externalSession.send.response", { ok: true, binding: binding() }],
    ["externalSession.send.response", { ok: false, reason: "stale-identity" }],
  ])("generated wire validator accepts %s with outcome %j", (type, outcome) => {
    const envelope = {
      type: "session",
      message: { type, payload: { requestId: "r", outcome } },
    };
    expect(validateWSOutboundMessage(envelope)).toEqual({
      success: true,
      data: envelope,
      skipped: [],
    });
  });

  it.each(["externalSession.attach.response", "externalSession.send.response"])(
    "generated wire validator rejects invalid outcomes in %s",
    (type) => {
      for (const outcome of [
        { ok: "true", binding: binding() },
        { ok: "false", reason: "isolation-refused" },
        { ok: true },
        { ok: false, reason: "unknown-reason" },
      ]) {
        expect(
          validateWSOutboundMessage({
            type: "session",
            message: { type, payload: { requestId: "r", outcome } },
          }).success,
        ).toBe(false);
      }
    },
  );

  it("discover request/response 只含脱敏会话，拒绝 input 字段", () => {
    const descriptor = { identity: identity(), exclusiveLease: true, shared: false };
    expect(ExternalSessionDescriptorSchema.parse(descriptor)).toEqual(descriptor);
    // 会话描述中混入 input 字段会被 strict 拒绝。
    expect(() =>
      ExternalSessionDescriptorSchema.parse({ ...descriptor, input: "secret" }),
    ).toThrow();
    expect(
      ExternalSessionDiscoverResponseSchema.parse({
        type: "externalSession.discover.response",
        payload: { requestId: "r", sessions: [descriptor] },
      }),
    ).toMatchObject({ payload: { sessions: [descriptor] } });
  });

  it("binding 只含租约/游标元数据，拒绝 input 字段", () => {
    expect(ExternalSessionBindingSchema.parse(binding())).toEqual(binding());
    expect(() => ExternalSessionBindingSchema.parse({ ...binding(), input: "secret" })).toThrow();
  });

  it("list request/response 返回绑定列表", () => {
    const parsed = ExternalSessionListResponseSchema.parse({
      type: "externalSession.list.response",
      payload: { requestId: "r", bindings: [binding()] },
    });
    expect(parsed.payload.bindings).toHaveLength(1);
    expect(
      ExternalSessionListRequestSchema.parse({
        type: "externalSession.list.request",
        requestId: "r",
      }),
    ).toMatchObject({ type: "externalSession.list.request" });
  });

  it("attach request 解析 identity 与可选租约参数", () => {
    const parsed = ExternalSessionAttachRequestSchema.parse({
      type: "externalSession.attach.request",
      requestId: "r",
      identity: identity(),
      exclusiveLease: true,
      requireIsolation: false,
      maxCursor: 500,
      leaseTtlMs: 30_000,
    });
    expect(parsed.identity.pid).toBe(1001);
    expect(parsed.maxCursor).toBe(500);
  });

  it("attach response 区分成功与拒绝 outcome", () => {
    const ok = ExternalSessionAttachResponseSchema.parse({
      type: "externalSession.attach.response",
      payload: { requestId: "r", outcome: { ok: true, binding: binding() } },
    });
    expect(ok.payload.outcome.ok).toBe(true);
    const rejected = ExternalSessionAttachResponseSchema.parse({
      type: "externalSession.attach.response",
      payload: { requestId: "r", outcome: { ok: false, reason: "isolation-refused" } },
    });
    expect(rejected.payload.outcome).toEqual({ ok: false, reason: "isolation-refused" });
  });

  it("send request 接受 input，超过长度上限抛错", () => {
    const base = {
      type: "externalSession.send.request",
      requestId: "r",
      bindingId: "b-1",
      expectedGeneration: 1,
      expectedCursor: 0,
      snapshot: identity(),
    };
    expect(ExternalSessionSendRequestSchema.parse({ ...base, input: "status" }).input).toBe(
      "status",
    );
    expect(() =>
      ExternalSessionSendRequestSchema.parse({
        ...base,
        input: "x".repeat(EXTERNAL_SESSION_INPUT_LIMIT + 1),
      }),
    ).toThrow();
  });

  it("send response 拒绝 input 内容", () => {
    const parsed = ExternalSessionSendResponseSchema.parse({
      type: "externalSession.send.response",
      payload: { requestId: "r", outcome: { ok: false, reason: "stale-identity" } },
    });
    expect(parsed.payload.outcome).toEqual({ ok: false, reason: "stale-identity" });
    expect(JSON.stringify(parsed)).not.toContain("input");
  });

  it("detach request/response 返回 detached 布尔值", () => {
    expect(
      ExternalSessionDetachRequestSchema.parse({
        type: "externalSession.detach.request",
        requestId: "r",
        bindingId: "b-1",
      }).bindingId,
    ).toBe("b-1");
    const parsed = ExternalSessionDetachResponseSchema.parse({
      type: "externalSession.detach.response",
      payload: { requestId: "r", detached: false },
    });
    expect(parsed.payload.detached).toBe(false);
  });

  it("discover request schema 校验 type 与 requestId", () => {
    expect(
      ExternalSessionDiscoverRequestSchema.parse({
        type: "externalSession.discover.request",
        requestId: "r",
      }),
    ).toMatchObject({ type: "externalSession.discover.request" });
  });
});
