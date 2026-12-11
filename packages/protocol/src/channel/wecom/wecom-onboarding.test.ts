import { expect, test } from "vitest";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "../../messages.js";
import {
  WecomChannelConfigSchema,
  WecomChannelSetConfigRequestSchema,
} from "./wecom-rpc-schemas.js";

const application = {
  id: "application-1",
  status: "waiting_scan",
  qrUrl: "https://work.weixin.qq.com/qr",
  expiresAt: 1000,
  pairingCode: null,
  botId: null,
  ownerUserId: null,
  saved: false,
  retryable: true,
  message: "等待扫码",
  error: null,
};

test.each(["apply_bot", "get_bot_application", "cancel_bot_application", "retry_bot_application"])(
  "registers %s requests and secret-free application responses",
  (action) => {
    const request =
      action === "apply_bot"
        ? {
            name: "local",
            projectId: "project",
            provider: "codex",
            model: "model",
            cwd: "/tmp/project",
            existing: true,
          }
        : { applicationId: "application-1" };
    expect(
      SessionInboundMessageSchema.safeParse({
        type: `channel.wecom.${action}.request`,
        requestId: "request",
        ...request,
      }).success,
    ).toBe(true);
    const parsed = SessionOutboundMessageSchema.safeParse({
      type: `channel.wecom.${action}.response`,
      payload: {
        requestId: "request",
        application: { ...application, secret: "never-public" },
        error: null,
      },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(JSON.stringify(parsed.data)).not.toContain("never-public");
    expect(
      SessionOutboundMessageSchema.safeParse({
        type: `channel.wecom.${action}.response`,
        payload: { requestId: "request", application: null, error: "failed" },
      }).success,
    ).toBe(true);
  },
);

test("registers channel status independently of saved configuration", () => {
  expect(
    SessionInboundMessageSchema.safeParse({
      type: "channel.wecom.get_status.request",
      requestId: "status",
    }).success,
  ).toBe(true);
  expect(
    SessionOutboundMessageSchema.safeParse({
      type: "channel.wecom.get_status.response",
      payload: {
        requestId: "status",
        status: { state: "reconnecting", botId: "bot", message: "重连中", error: null },
        error: null,
      },
    }).success,
  ).toBe(true);
});

test("keeps old snapshots and updates compatible while exposing optional verified metadata", () => {
  const old = { botId: "bot", enabled: false, hasSecret: true };
  expect(WecomChannelConfigSchema.parse(old)).toEqual(old);
  expect(
    WecomChannelSetConfigRequestSchema.parse({
      type: "channel.wecom.set_config.request",
      requestId: "old",
      enabled: true,
    }),
  ).toEqual({ type: "channel.wecom.set_config.request", requestId: "old", enabled: true });
  expect(
    WecomChannelConfigSchema.parse({
      ...old,
      name: "local",
      projectId: "project",
      provider: "codex",
      model: "model",
      cwd: "/tmp",
      ownerUserId: "verified",
      allowedUsers: ["verified"],
      verifiedAt: 42,
      secret: "private",
    }),
  ).toEqual({
    ...old,
    name: "local",
    projectId: "project",
    provider: "codex",
    model: "model",
    cwd: "/tmp",
    ownerUserId: "verified",
    allowedUsers: ["verified"],
    verifiedAt: 42,
  });
  expect(
    WecomChannelSetConfigRequestSchema.parse({
      type: "channel.wecom.set_config.request",
      requestId: "edit",
      allowedUsers: ["person"],
      ownerUserId: "forged",
      verifiedAt: 123,
    }),
  ).toEqual({
    type: "channel.wecom.set_config.request",
    requestId: "edit",
    allowedUsers: ["person"],
  });
});

test("new capability remains optional and survives parsing when advertised", () => {
  const payload = { status: "server_info", serverId: "host", hostname: null, version: null };
  expect(SessionOutboundMessageSchema.safeParse({ type: "status", payload }).success).toBe(true);
  const parsed = SessionOutboundMessageSchema.parse({
    type: "status",
    payload: { ...payload, features: { wecomBotApplication: true } },
  });
  expect(JSON.stringify(parsed)).toContain('"wecomBotApplication":true');
});
