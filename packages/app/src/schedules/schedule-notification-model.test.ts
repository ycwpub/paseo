import { expect, it } from "vitest";
import { openScheduleForm } from "./schedule-form-model";
import {
  buildScheduleNotification,
  scheduleNotificationDraft,
  scheduleNotificationError,
  resetScheduleNotificationIdentity,
} from "./schedule-notification-model";
it("old tasks default to no notification", () => {
  expect(buildScheduleNotification(scheduleNotificationDraft())).toBeNull();
});
it.each([
  { channel: "wecom" as const, botId: "b", chatId: "c" },
  { channel: "lark" as const, identity: { type: "user" as const, accountId: "a" }, chatId: "123" },
  { channel: "lark" as const, identity: { type: "bot" as const, botId: "b" }, chatId: "oc_c" },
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
it("host changes clear identity but preserve rule draft", () => {
  const draft = {
    ...scheduleNotificationDraft(),
    channel: "wecom" as const,
    identityId: "b",
    chatId: "c",
    pattern: "error",
    template: "${result}",
  };
  expect(resetScheduleNotificationIdentity(draft)).toEqual({
    ...draft,
    identityId: "",
    chatId: "",
    label: "",
  });
});
it("invalid rules prevent saving and can be disabled without losing draft", () => {
  const draft = {
    ...scheduleNotificationDraft(),
    channel: "wecom" as const,
    identityId: "b",
    chatId: "c",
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
    chatId: "chat",
    condition: "matches" as const,
    pattern: "error",
  };
  form.setNotification(draft);
  expect(form.getState().notificationError).toBeNull();
  form.setHost("b");
  expect(form.getState().notificationDraft).toEqual({
    ...draft,
    identityId: "",
    chatId: "",
    label: "",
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
    chatId: "oc_chat",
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
    chatId: "123",
  };
  const userConfig = buildScheduleNotification(userDraft);
  expect(userConfig).not.toHaveProperty("answerEvaluationEnabled");
  expect(userConfig).not.toHaveProperty("answerCardActions");
  expect(userDraft.answerEvaluationEnabled).toBe(true);
  expect(userDraft.answerCardActions).toEqual(actions);
});
