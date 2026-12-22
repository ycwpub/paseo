import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import {
  LarkSubstituteModeSchema,
  LarkGroupMessageProcessorSchema,
} from "@getpaseo/protocol/messages";
import { LarkChannelService } from "./lark-channel-service.js";
import { LarkSubstituteTaskStore } from "./lark-substitute-task-store.js";
import { LarkGroupMessageProcessorTaskStore } from "./lark-group-message-processor-task-store.js";
import { personalTaskEvent } from "./lark-task-identity-adapter.js";

it("arbitrates legacy bot substitute execution and send against a group processor on the same normalized source", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "workbench-bot-arbitration-"));
  try {
    const now = new Date().toISOString();
    const substitutes = await LarkSubstituteTaskStore.open(home);
    const groups = await LarkGroupMessageProcessorTaskStore.open(home);
    const base = {
      botId: "bot",
      chatId: "chat",
      chatName: "chat",
      messageId: "message",
      senderOpenId: "sender",
      senderName: "sender",
      content: "question",
      rawMessage: { root_id: "root" },
      scheduledAt: null,
    };
    const sub = await substitutes.enqueue(
      { ...base, modeId: "mode", modeName: "mode", source: "group_listener" },
      now,
    );
    const group = await groups.enqueue(
      {
        ...base,
        processorId: "processor",
        processorName: "processor",
        source: "listener",
        senderKind: "human",
        senderAppId: null,
        senderUnionId: null,
      },
      now,
    );
    const service = Object.assign(Object.create(LarkChannelService.prototype), {
      paseoHome: home,
      substituteTaskStore: substitutes,
      substituteModeStore: { get: () => undefined },
      groupMessageProcessorTaskStore: groups,
      store: { getBot: () => ({ config: { appId: "app" } }) },
    });
    expect(await service.claimSubstituteTaskForExecution(sub.id)).toBe(true);
    expect(await service.claimPersonalTaskTopic("group", group)).toBe(false);
    expect(groups.get(group.id)?.error).toContain(sub.id);
    expect(await service.beginBotTaskDelivery("group", group.id, "answer", "chat")).toBeNull();
    expect(service.personalTaskTopicOwner("substitute", sub)).toMatchObject({
      accountId: "bot:app",
      rootId: "root",
    });
    expect(
      service.personalTaskTopicOwner("group", {
        ...group,
        botId: "alias",
        rawMessage: { thread_id: "root" },
      }),
    ).toMatchObject({ accountId: "bot:app", rootId: "root" });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it.each(["review", "unknown"] as const)(
  "restores existing %s task occupancy from real task stores before new admission",
  async (status) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "workbench-store-upgrade-"));
    try {
      const now = new Date().toISOString();
      const substitutes = await LarkSubstituteTaskStore.open(home);
      const groups = await LarkGroupMessageProcessorTaskStore.open(home);
      const base = {
        botId: "bot",
        chatId: "chat",
        chatName: "chat",
        senderOpenId: "sender",
        senderName: "sender",
        content: "question",
        rawMessage: { root_id: "root" },
        scheduledAt: null,
      };
      const bot = { type: "bot" as const, botId: "bot" };
      const old = await substitutes.enqueue(
        {
          ...base,
          messageId: "old",
          modeId: "mode",
          modeName: "mode",
          source: "group_listener",
          identity: { read: bot, reply: bot, configUpdatedAt: now },
        },
        now,
      );
      await substitutes.beginIdentityDelivery(
        old.id,
        { requestId: "receipt", chatId: "chat", body: "draft", status },
        old,
      );
      const service = Object.assign(Object.create(LarkChannelService.prototype), {
        paseoHome: home,
        substituteTaskStore: substitutes,
        substituteModeStore: { get: () => undefined },
        groupMessageProcessorTaskStore: groups,
        store: { getBot: () => ({ config: { appId: "app" } }) },
      });
      await service.initializeTaskTopicClaims();
      const next = await groups.enqueue(
        {
          ...base,
          messageId: "new",
          processorId: "processor",
          processorName: "processor",
          source: "listener",
          senderKind: "human",
          senderAppId: null,
          senderUnionId: null,
        },
        now,
      );
      expect(await service.claimPersonalTaskTopic("group", next)).toBe(false);
      expect(groups.get(next.id)?.error).toContain(old.id);
      expect(substitutes.get(old.id)?.identityDelivery?.status).toBe(status);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);

it.each(
  (["substitute", "group"] as const).flatMap((kind) =>
    (["pending", "running"] as const).flatMap((status) =>
      ["bot", "user"].map((read) => ({ kind, status, read })),
    ),
  ),
)(
  "preserves interrupted $kind $status $read message winners across actual store reopen, without holding later messages",
  async ({ kind, status, read }) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "workbench-reopen-winner-"));
    try {
      const now = new Date().toISOString();
      const substitutes = await LarkSubstituteTaskStore.open(home);
      const groups = await LarkGroupMessageProcessorTaskStore.open(home);
      const identity =
        read === "bot"
          ? { type: "bot" as const, botId: "bot" }
          : { type: "user" as const, accountId: "account" };
      const base = {
        botId: "bot",
        chatId: "chat",
        chatName: "chat",
        messageId: "old-message",
        senderOpenId: "sender",
        senderName: "sender",
        content: "question",
        rawMessage: { root_id: "root" },
        scheduledAt: null,
        identity: { read: identity, reply: identity, configUpdatedAt: now },
      };
      const old =
        kind === "substitute"
          ? await substitutes.enqueue(
              { ...base, modeId: "old-mode", modeName: "old", source: "group_listener" },
              now,
            )
          : await groups.enqueue(
              {
                ...base,
                processorId: "old-processor",
                processorName: "old",
                source: "scan",
                senderKind: "human",
                senderAppId: null,
                senderUnionId: null,
              },
              now,
            );
      if (status === "running")
        await (kind === "substitute" ? substitutes : groups).markRunning(old.id, now);
      const reopenedSubstitutes = await LarkSubstituteTaskStore.open(home);
      const reopenedGroups = await LarkGroupMessageProcessorTaskStore.open(home);
      expect(
        (kind === "substitute" ? reopenedSubstitutes : reopenedGroups).get(old.id),
      ).toMatchObject({ status: "failed", error: "Paseo daemon 重启前任务未完成" });
      const service = Object.assign(Object.create(LarkChannelService.prototype), {
        paseoHome: home,
        substituteTaskStore: reopenedSubstitutes,
        substituteModeStore: { get: () => undefined },
        groupMessageProcessorTaskStore: reopenedGroups,
        store: { getBot: () => ({ config: { appId: "app" } }) },
      });
      await service.initializeTaskTopicClaims();
      const next = await reopenedGroups.enqueue(
        {
          ...base,
          processorId: "new-processor",
          processorName: "new",
          source: "scan",
          senderKind: "human",
          senderAppId: null,
          senderUnionId: null,
        },
        now,
      );
      expect(await service.claimPersonalTaskTopic("group", next)).toBe(false);
      expect(reopenedGroups.get(next.id)?.error).toContain(old.id);
      const fresh = await reopenedGroups.enqueue(
        {
          ...base,
          messageId: "new-message",
          processorId: "new-processor",
          processorName: "new",
          source: "scan",
          senderKind: "human",
          senderAppId: null,
          senderUnionId: null,
        },
        now,
      );
      expect(await service.claimPersonalTaskTopic("group", fresh)).toBe(true);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);

it("fences competing personal substitute and group executions across restart and topic release", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "workbench-arbitration-"));
  try {
    const now = new Date().toISOString();
    const user = { type: "user" as const, accountId: "account" };
    const target = { kind: "workspace", provider: "claude", cwd: home, workspaceId: "project" };
    const mode = LarkSubstituteModeSchema.parse({
      id: "mode",
      name: "mode",
      botId: "",
      readIdentity: user,
      replyIdentity: user,
      enabled: true,
      disclosure: {},
      target,
      createdAt: now,
      updatedAt: now,
    });
    const processor = LarkGroupMessageProcessorSchema.parse({
      id: "processor",
      name: "processor",
      botId: "",
      readIdentity: user,
      replyIdentity: user,
      enabled: true,
      target,
      createdAt: now,
      updatedAt: now,
    });
    const identity = {
      read: user,
      reply: user,
      readAccountVersion: 1,
      replyAccountVersion: 1,
      configUpdatedAt: now,
    };
    const event = personalTaskEvent({
      messageId: "11",
      chatId: "10",
      chatType: 2,
      fromId: "2",
      type: 4,
      content: "question",
      createTime: Date.now(),
      position: 11,
      cid: "",
      atUserIds: ["1"],
      atMe: true,
      rootId: "root",
      threadId: "root",
      parentId: "",
      raw: {},
    });
    const substitutes = await LarkSubstituteTaskStore.open(home);
    const groups = await LarkGroupMessageProcessorTaskStore.open(home);
    const base = {
      botId: "",
      source: "listener" as const,
      chatId: "10",
      chatName: "Group",
      messageId: "11",
      senderOpenId: "2",
      senderName: "Sender",
      content: "question",
      rawMessage: { rootId: "root", threadId: "root" },
      scheduledAt: null,
      identity,
    };
    const substitute = await substitutes.enqueue(
      {
        ...base,
        source: "group_listener",
        modeId: mode.id,
        modeName: mode.name,
        configurationSnapshot: mode,
      },
      now,
    );
    const group = await groups.enqueue(
      {
        ...base,
        processorId: processor.id,
        processorName: processor.name,
        senderKind: "human",
        senderAppId: null,
        senderUnionId: null,
        configurationSnapshot: processor,
      },
      now,
    );
    const dispatch = vi.fn(async () => {});
    const groupBody = vi.fn(async () => {});
    const harness = () =>
      Object.assign(Object.create(LarkChannelService.prototype), {
        paseoHome: home,
        substituteTaskStore: substitutes,
        groupMessageProcessorTaskStore: groups,
        substituteModeStore: { get: () => mode },
        groupMessageProcessorStore: { get: () => processor },
        requireTaskIdentity: () => {},
        identityReadBot: () => ({ id: "", config: {} }),
        dispatchNativeIdentitySubstitute: dispatch,
        executeGroupMessageProcessorTaskBody: groupBody,
      });
    const service = harness();
    await service.executeIdentitySubstitute(substitute, event, {
      mode,
      substituteUser: { openId: "1", name: "Owner" },
    });
    await service.executeGroupMessageProcessorTask(group, processor, event);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(groupBody).not.toHaveBeenCalled();
    expect(groups.get(group.id)).toMatchObject({
      status: "skipped",
      error: expect.stringContaining(substitute.id),
    });
    await substitutes.beginIdentityDelivery(
      substitute.id,
      { requestId: "receipt", chatId: "10", body: "answer", status: "sending" },
      substitute,
    );
    const recovered = harness();
    recovered.commandDeliveryBindings = { canDeliver: () => undefined };
    recovered.identityTransportTask = () => ({
      kind: "substitute",
      task: substitutes.get(substitute.id),
    });
    await expect(
      recovered.prepareIdentityTransportDelivery({ agentId: null }, "answer"),
    ).resolves.toBe(true);
    const competing = harness();
    await expect(
      competing.beginBotTaskDelivery("group", group.id, "answer", "10"),
    ).resolves.toBeNull();
    await recovered.finishBotTaskDelivery("substitute", substitute.id, "confirmed-send");
    await substitutes.markCompleted(substitute.id, "completed", now);
    await groups.markCompleted(group.id, "failed", now);
    await groups.resetFailedForRetry([group.id], now);
    await harness().executeGroupMessageProcessorTask(groups.get(group.id), processor, event);
    expect(groupBody).not.toHaveBeenCalled();
    const next = await groups.enqueue(
      {
        ...base,
        messageId: "12",
        processorId: processor.id,
        processorName: processor.name,
        senderKind: "human",
        senderAppId: null,
        senderUnionId: null,
        configurationSnapshot: processor,
      },
      now,
    );
    await harness().executeGroupMessageProcessorTask(next, processor, {
      ...event,
      messageId: "12",
    });
    expect(groupBody).toHaveBeenCalledTimes(1);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
