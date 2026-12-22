import { expect, it } from "vitest";
import { openScheduleForm } from "./schedule-form-model";
import {
  buildScheduleNotification,
  createScheduleNotificationTarget,
  resetScheduleNotificationIdentity,
  scheduleNotificationDraft,
  scheduleNotificationError,
} from "./schedule-notification-model";
it("old tasks default to no notification", () => {
  expect(buildScheduleNotification(scheduleNotificationDraft())).toBeNull();
});
it.each([
  { channel: "wecom" as const, botId: "b", chatId: "c", chatType: "private" as const },
  {
    channel: "lark" as const,
    identity: { type: "user" as const, accountId: "a" },
    chatId: "123",
    chatType: "private" as const,
  },
  {
    channel: "lark" as const,
    identity: { type: "bot" as const, botId: "b" },
    chatId: "oc_c",
    chatType: "group" as const,
  },
])("round-trips notifications for %j", (destination) => {
  const config = {
    destination: { ...destination, label: "群聊" },
    condition: "matches" as const,
    pattern: "error",
    flags: "i",
    content: "template" as const,
    template: "${result}",
  };
  expect(buildScheduleNotification(scheduleNotificationDraft(config))).toEqual(config);
});
it("round-trips multiple targets with group mentions", () => {
  const config = {
    destination: {
      channel: "lark" as const,
      identity: { type: "user" as const, accountId: "a" },
      chatId: "123",
      label: "测试群",
      chatType: "group" as const,
      mentions: [
        { id: "42", name: "张三" },
        { id: "43", name: "李四" },
      ],
    },
    targets: [
      {
        channel: "lark" as const,
        identity: { type: "user" as const, accountId: "a" },
        chatId: "123",
        label: "测试群",
        chatType: "group" as const,
        mentions: [
          { id: "42", name: "张三" },
          { id: "43", name: "李四" },
        ],
      },
      {
        channel: "lark" as const,
        identity: { type: "user" as const, accountId: "a" },
        chatId: "456",
        label: "个人账号",
        chatType: "private" as const,
      },
    ],
    condition: "always" as const,
    pattern: "",
    flags: "",
    content: "result" as const,
    template: "",
  };
  expect(buildScheduleNotification(scheduleNotificationDraft(config))).toEqual(config);
});
it("supports editing targets through the draft model", () => {
  const draft = {
    ...scheduleNotificationDraft(),
    channel: "lark-user" as const,
    identityId: "a",
    targets: [
      createScheduleNotificationTarget({
        chatType: "group",
        chatId: "123",
        label: "测试群",
        mentions: [{ id: "42", name: "张三" }],
      }),
      createScheduleNotificationTarget({ chatType: "private", chatId: "456", label: "个人账号" }),
    ],
  };
  expect(buildScheduleNotification(draft)).toMatchObject({
    destination: { chatId: "123", chatType: "group", mentions: [{ id: "42", name: "张三" }] },
    targets: [
      { chatId: "123", chatType: "group", mentions: [{ id: "42", name: "张三" }] },
      { chatId: "456", chatType: "private" },
    ],
  });
  expect(buildScheduleNotification({ ...draft, targets: [draft.targets[1]!] })).not.toHaveProperty(
    "targets",
  );
});
it("private targets never carry mentions", () => {
  const draft = {
    ...scheduleNotificationDraft(),
    channel: "lark-user" as const,
    identityId: "a",
    targets: [
      createScheduleNotificationTarget({
        chatType: "private",
        chatId: "123",
        mentions: [{ id: "42", name: "张三" }],
      }),
    ],
  };
  expect(buildScheduleNotification(draft)?.destination).not.toHaveProperty("mentions");
});
it("host changes clear identity but preserve rule draft", () => {
  const draft = {
    ...scheduleNotificationDraft(),
    channel: "wecom" as const,
    identityId: "b",
    targets: [createScheduleNotificationTarget({ chatId: "c" })],
    pattern: "error",
    template: "${result}",
  };
  expect(resetScheduleNotificationIdentity(draft)).toEqual({
    ...draft,
    identityId: "",
    targets: [],
  });
});
it("invalid rules prevent saving and can be disabled without losing draft", () => {
  const draft = {
    ...scheduleNotificationDraft(),
    channel: "wecom" as const,
    identityId: "b",
    targets: [createScheduleNotificationTarget({ chatId: "c" })],
    condition: "matches" as const,
    pattern: "(",
  };
  expect(scheduleNotificationError(draft)).toBeTruthy();
  expect(buildScheduleNotification({ ...draft, channel: "none" })).toBeNull();
});
it("schedule form invalidates notification identity on host change and clears validation when disabled", () => {
  const form = openScheduleForm({
    mode: "create",
    hosts: [
      { serverId: "a", label: "A" },
      { serverId: "b", label: "B" },
    ],
    defaults: { serverId: "a", projectTargets: [], preferences: {} },
  });
  const draft = {
    ...scheduleNotificationDraft(),
    channel: "wecom" as const,
    identityId: "bot",
    targets: [createScheduleNotificationTarget({ chatId: "chat" })],
    condition: "matches" as const,
    pattern: "error",
  };
  form.setNotification(draft);
  expect(form.getState().notificationError).toBeNull();
  form.setHost("b");
  expect(form.getState().notificationDraft).toEqual({
    ...draft,
    identityId: "",
    targets: [],
  });
  expect(form.getState().notificationError).toBeTruthy();
  form.setNotification({ ...form.getState().notificationDraft, channel: "none" });
  expect(form.getState().notificationError).toBeNull();
  form.close();
});

it("round-trips bot card policy and omits it for other identities while keeping draft fields", () => {
  const actions = [
    { id: "ok", type: "rating" as const, rating: "positive" as const, label: "满意" },
    { id: "docs", type: "link" as const, label: "文档", url: "https://example.com" },
  ];
  const draft = {
    ...scheduleNotificationDraft(),
    channel: "lark-bot" as const,
    identityId: "bot",
    targets: [createScheduleNotificationTarget({ chatType: "group" as const, chatId: "oc_chat" })],
    answerEvaluationEnabled: true,
    answerCardActions: actions,
  };
  expect(buildScheduleNotification(draft)).toMatchObject({
    answerEvaluationEnabled: true,
    answerCardActions: actions,
  });
  expect(buildScheduleNotification({ ...draft, answerCardActions: [] })).toMatchObject({
    answerCardActions: [],
  });
  expect(scheduleNotificationDraft(buildScheduleNotification(draft))).toMatchObject({
    answerEvaluationEnabled: true,
    answerCardActions: actions,
  });
  const userDraft = {
    ...draft,
    channel: "lark-user" as const,
    identityId: "user",
    targets: [createScheduleNotificationTarget({ chatId: "123" })],
  };
  const userConfig = buildScheduleNotification(userDraft);
  expect(userConfig).not.toHaveProperty("answerEvaluationEnabled");
  expect(userConfig).not.toHaveProperty("answerCardActions");
  expect(userDraft.answerEvaluationEnabled).toBe(true);
  expect(userDraft.answerCardActions).toEqual(actions);
});
