import { afterEach, describe, expect, it } from "vitest";
import { buildAgentAttentionNotificationPayload } from "@getpaseo/protocol/agent-attention-notification";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "@getpaseo/protocol/notification-preferences";
import { i18n } from "@/i18n/i18next";
import {
  deliverAgentAttentionOsNotification,
  resolveAgentAttentionNotification,
} from "@/contexts/session-notifications";

afterEach(async () => {
  await i18n.changeLanguage("en");
});

const input = {
  serverId: "host",
  workspaceId: "workspace",
  agentId: "agent",
  assistantMessage: null,
  permissionRequest: null,
};

describe("智能体通知本地文案", () => {
  it("将真实完成摘要的固定标题翻译为中文，正文和点击数据不变", async () => {
    await i18n.changeLanguage("zh-CN");
    const notification = buildAgentAttentionNotificationPayload({
      ...input,
      reason: "finished",
      assistantMessage: "悬停修复真实验收完成",
    });
    const result = resolveAgentAttentionNotification({
      ...input,
      reason: "finished",
      notification,
    });
    expect(result).toEqual({
      title: "智能体已完成",
      body: "悬停修复真实验收完成",
      data: notification.data,
    });
    expect(result?.data).toBe(notification.data);
    expect(notification.title).toBe("Agent finished");
  });

  it("自定义标题及正文即使与对象原型键重名也保持原样", async () => {
    await i18n.changeLanguage("zh-CN");
    const notification = {
      ...buildAgentAttentionNotificationPayload({ ...input, reason: "finished" }),
      title: "constructor",
      body: "toString",
    };
    expect(
      resolveAgentAttentionNotification({
        ...input,
        reason: "finished",
        notification,
      }),
    ).toEqual(notification);
  });

  it.each([
    ["finished", "智能体已完成", "任务已完成。"],
    ["error", "智能体需要关注", "发生错误。"],
    ["permission", "智能体需要权限", "已请求权限。"],
  ] as const)("%s 的默认标题和正文按当前语言解析", async (reason, title, body) => {
    const notification = buildAgentAttentionNotificationPayload({ ...input, reason });
    await i18n.changeLanguage("zh-CN");
    expect(resolveAgentAttentionNotification({ ...input, reason, notification })).toEqual({
      title,
      body,
      data: notification.data,
    });
    expect(resolveAgentAttentionNotification({ ...input, reason })).toEqual({
      title,
      body,
      data: notification.data,
    });
    await i18n.changeLanguage("en");
    expect(resolveAgentAttentionNotification({ ...input, reason, notification })).toEqual(
      notification,
    );
  });

  it("保留英文任务预览和自定义通知文案，不翻译任务内容", async () => {
    await i18n.changeLanguage("zh-CN");
    const notification = buildAgentAttentionNotificationPayload({
      ...input,
      reason: "finished",
      assistantMessage: "Agent finished · Keep Muse Code and /repo unchanged",
    });
    expect(
      resolveAgentAttentionNotification({ ...input, reason: "finished", notification }),
    ).toEqual({ ...notification, title: "智能体已完成" });
    const custom = { ...notification, title: "Muse Code Reviewer" };
    expect(
      resolveAgentAttentionNotification({ ...input, reason: "finished", notification: custom }),
    ).toEqual(custom);
  });

  it("缺工作区的通知仍被拒绝，不因本地化放宽路由", async () => {
    await i18n.changeLanguage("zh-CN");
    expect(
      resolveAgentAttentionNotification({
        ...input,
        workspaceId: undefined,
        reason: "finished",
      }),
    ).toBeNull();
    const notification = buildAgentAttentionNotificationPayload({ ...input, reason: "finished" });
    expect(
      resolveAgentAttentionNotification({
        ...input,
        reason: "finished",
        notification: { ...notification, data: { ...notification.data, workspaceId: undefined } },
      }),
    ).toBeNull();
  });

  it("系统通知与灵动岛上游解析使用相同中文摘要和点击数据", async () => {
    await i18n.changeLanguage("zh-CN");
    const notification = buildAgentAttentionNotificationPayload({
      ...input,
      reason: "finished",
      assistantMessage: "悬停修复真实验收完成",
    });
    const sent: unknown[] = [];
    expect(
      deliverAgentAttentionOsNotification({
        serverId: input.serverId,
        params: {
          agentId: input.agentId,
          reason: "finished",
          timestamp: "2026-12-06T10:00:00.000Z",
          notification,
        },
        isActivelyVisible: false,
        session: undefined,
        attentionNotified: new Map(),
        preferences: {
          ...DEFAULT_NOTIFICATION_PREFERENCES,
          events: { ...DEFAULT_NOTIFICATION_PREFERENCES.events, agentFinished: true },
        },
        sendNotification: async (payload) => {
          sent.push(payload);
          return true;
        },
      }),
    ).toBe(true);
    expect(sent).toEqual([
      resolveAgentAttentionNotification({ ...input, reason: "finished", notification }),
    ]);
  });
});
