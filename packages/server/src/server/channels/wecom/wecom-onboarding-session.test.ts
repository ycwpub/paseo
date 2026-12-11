import { describe, expect, it, vi } from "vitest";
import { SessionAuthorization } from "../../authorization/index.js";
import { WecomOnboardingSession, wecomManagementAuthority } from "./wecom-onboarding-session.js";

function setup(management: boolean) {
  const emit = vi.fn();
  const service = {
    apply: vi.fn().mockReturnValue({ id: "application-1" }),
    getApplication: vi.fn().mockReturnValue({ id: "application-1" }),
    cancelApplication: vi.fn().mockResolvedValue({ id: "application-1", status: "cancelled" }),
    retryApplication: vi.fn().mockResolvedValue({ id: "application-1", status: "verifying" }),
    getStatus: vi.fn().mockReturnValue({ state: "disabled" }),
  };
  const session = new WecomOnboardingSession({
    service,
    emit,
    actor: "verified-principal",
    canManage: () => management,
  });
  return { emit, service, session };
}

describe("企业微信申请 RPC 接入", () => {
  it("可识别的申请错误给出具体处理方式，未知错误不泄露上游内容", async () => {
    const context = setup(true);
    context.service.apply.mockRejectedValueOnce(new Error("wecom_application_resume_required"));
    await context.session.handle({ type: "channel.wecom.apply_bot.request", requestId: "resume" });
    expect(context.emit).toHaveBeenCalledWith({
      type: "channel.wecom.apply_bot.response",
      payload: {
        requestId: "resume",
        application: null,
        error: "此主机已有待续办申请，请使用原管理身份续办或取消",
      },
    });
    context.service.apply.mockRejectedValueOnce(new Error("https://upstream/secret?token=private"));
    await context.session.handle({ type: "channel.wecom.apply_bot.request", requestId: "unknown" });
    expect(context.emit).toHaveBeenLastCalledWith({
      type: "channel.wecom.apply_bot.response",
      payload: {
        requestId: "unknown",
        application: null,
        error: "企业微信申请操作失败，请检查当前步骤并重试",
      },
    });
  });

  it("拒绝只读用户读取验证码和开始申请", async () => {
    const context = setup(false);
    await context.session.handle({ type: "channel.wecom.apply_bot.request", requestId: "r1" });
    await context.session.handle({
      type: "channel.wecom.get_bot_application.request",
      requestId: "r2",
      applicationId: "a1",
    });
    expect(context.service.apply).not.toHaveBeenCalled();
    expect(context.service.getApplication).not.toHaveBeenCalled();
    expect(context.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: { requestId: "r2", application: null, error: "需要主机管理权限" },
      }),
    );
  });

  it("使用服务端身份并保留实时权限检查", async () => {
    const context = setup(true);
    await context.session.handle({
      type: "channel.wecom.apply_bot.request",
      requestId: "r1",
      name: "本地备注",
      provider: "codex",
    });
    expect(context.service.apply).toHaveBeenCalledWith(
      { name: "本地备注", provider: "codex" },
      "verified-principal",
      expect.any(Function),
    );
  });

  it("取消与重试使用同一申请，状态可供只读用户查看", async () => {
    const context = setup(true);
    await context.session.handle({
      type: "channel.wecom.cancel_bot_application.request",
      requestId: "r1",
      applicationId: "a1",
    });
    expect(context.service.cancelApplication).toHaveBeenCalledWith("a1", "verified-principal");
    const readOnly = setup(false);
    await readOnly.session.handle({ type: "channel.wecom.get_status.request", requestId: "r3" });
    expect(readOnly.service.getStatus).toHaveBeenCalledOnce();
  });

  it("异步操作返回前权限被撤销时不再回传配对快照", async () => {
    const context = setup(true);
    let management = true;
    let finish!: (value: unknown) => void;
    context.service.retryApplication.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const session = new WecomOnboardingSession({
      service: context.service,
      emit: context.emit,
      actor: "verified-principal",
      canManage: () => management,
    });
    const running = session.handle({
      type: "channel.wecom.retry_bot_application.request",
      requestId: "r-revoked",
      applicationId: "a1",
    });
    management = false;
    finish({ id: "a1", pairingCode: "private-challenge" });
    await running;
    expect(context.emit).toHaveBeenCalledWith({
      type: "channel.wecom.retry_bot_application.response",
      payload: { requestId: "r-revoked", application: null, error: "需要主机管理权限" },
    });
  });

  it("管理权限随 Session 关闭和当前操作 scope 收窄即时失效", async () => {
    const context = setup(true);
    let active = true;
    const authorization = new SessionAuthorization(
      ["daemon.manage"],
      ["channel.wecom.retry_bot_application.request"],
    );
    const canManage = wecomManagementAuthority(authorization, () => active);
    const session = new WecomOnboardingSession({
      service: context.service,
      emit: context.emit,
      actor: "verified-principal",
      canManage,
    });
    await session.handle({
      type: "channel.wecom.retry_bot_application.request",
      requestId: "retry",
      applicationId: "a1",
    });
    expect(context.service.retryApplication).toHaveBeenCalledOnce();
    const retained = context.service.retryApplication.mock.calls[0]![2] as () => boolean;
    expect(retained()).toBe(true);
    authorization.replaceScopes(["channel.wecom.get_status.request"]);
    expect(retained()).toBe(false);
    authorization.replaceScopes(["channel.wecom.*"]);
    expect(retained()).toBe(true);
    active = false;
    expect(retained()).toBe(false);
  });
});
