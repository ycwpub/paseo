import { expect, test, vi } from "vitest";
import type { LarkProtocolClientLike } from "./user-session/protocol/client.js";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";
import { commandQualityFixture } from "./lark-command-quality-fixture.js";
import { commandIdentityKey } from "./lark-command-config.js";

test("service returns a resumed native turn to the originating personal command once", async () => {
  const source: LarkIncomingMessage = {
    messageId: "100",
    chatId: "200",
    fromId: "1",
    type: 2,
    chatType: 1,
    content: "/ai 1+1等于几",
    rootId: "",
    parentId: "",
    threadId: "",
    position: 1,
    cid: "",
    atUserIds: [],
    atMe: false,
    createTime: Date.now(),
    raw: { fromType: 1 },
  };
  const sendText = vi.fn(async () => ({ messageId: "receipt" }));
  const client: LarkProtocolClientLike = {
    start: () => {},
    stop: () => {},
    reconnect: () => {},
    sendText,
    messagesByIds: async () => [source, { ...source, messageId: "receipt" }],
  };
  const modelTurns = vi.fn();
  const h = await commandQualityFixture({
    userClient: () => client,
    client: { onStartTurn: modelTurns },
  });
  try {
    const account = await h.service.userIdentity.store.connect({
      account: { userId: "1", name: "Self" },
      credentials: {
        userId: "1",
        region: "feishu",
        cookies: {},
        savedAt: 1,
        deviceId: "d",
        appKey: "key",
        csrfToken: "csrf",
        webAppId: "web",
      },
    });
    await h.service.userIdentity.runtime.refresh();
    const config = await h.service.commandTasks.create({
      identity: { type: "user", accountId: account.id },
      command: "ai",
      name: "AI",
      description: "",
      prompt: "",
      enabled: true,
      target: {
        kind: "workspace",
        projectId: "project",
        cwd: h.home,
        workspaceId: null,
        provider: "claude",
        model: "sonnet",
        modeId: "default",
        thinkingOptionId: "high",
      },
    });
    const execution = (await h.service.commandTasks.store.admitExecution(
      {
        configId: config.id,
        messageId: "100",
        request: "1+1等于几",
        attachments: [],
        chatId: "200",
        chatName: null,
        rootId: null,
        threadId: null,
        senderOpenId: "1",
        senderName: "Self",
        identity: {
          read: config.identity!,
          reply: config.identity!,
          configUpdatedAt: "frozen",
          readAccountVersion: account.version,
          replyAccountVersion: account.version,
          readUserId: "1",
          replyUserId: "1",
          readRegion: "feishu",
          replyRegion: "feishu",
        },
      },
      new Date().toISOString(),
      config,
    ))!;
    const agent = await h.manager.createAgent(
      { provider: "claude", cwd: h.home, model: "sonnet", modeId: "default" },
      undefined,
      {
        workspaceId: "workspace",
        labels: {
          channel: "lark",
          "lark.commandConfigId": config.id,
          "lark.commandIdentity": commandIdentityKey(config),
          "lark.chatId": "200",
          "lark.commandExecutionId": execution.id,
          "lark.commandRetention": JSON.stringify({ projectId: "project" }),
        },
      },
    );
    h.created.push(agent.id);
    await h.service.commandTasks.store.updateExecution(
      execution.id,
      { agentId: agent.id, status: "running" },
      new Date().toISOString(),
    );
    await h.manager.runAgent(agent.id, execution.request, {
      clientMessageId: `lark-command-${execution.id}`,
    });
    expect(sendText).not.toHaveBeenCalled();
    const original = (await h.manager.getTimelinePrompts(agent.id)).rows.find(
      (row) => row.item.type === "user_message",
    )!;
    await h.service.commandTasks.store.updateExecution(
      execution.id,
      { status: "cancelled", error: "服务重启，执行已取消" },
      new Date().toISOString(),
    );
    const prompt = `[恢复记录 record]\n[Paseo 系统断点续跑指令]\n任务 ${original.turnId} 于 2026-12-14T08:02:39.897Z 中断。本次恢复 1/1，触发方式：自动。\n[原始请求]\n${execution.request}`;
    const result = await h.manager.runAgent(agent.id, prompt, {
      clientMessageId: "recovery-record",
    });
    await vi.waitFor(() =>
      expect(h.service.commandTasks.store.getExecution(execution.id)?.status).toBe("completed"),
    );
    expect(sendText).toHaveBeenCalledOnce();
    expect(sendText).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: "200",
        text: `@Self 【机器人代答】\n\n${result.finalText}`,
        mentions: [{ userId: "1", content: "Self", offset: 0 }],
      }),
    );
    expect(h.service.commandTasks.store.getExecution(execution.id)).toMatchObject({
      result: result.finalText,
      replyMessageId: "receipt",
      identityDelivery: { status: "sent", messageId: "receipt" },
    });
    expect(modelTurns).toHaveBeenCalledTimes(2);
    expect(h.sends).toEqual([]);
  } finally {
    await h.close();
  }
});
