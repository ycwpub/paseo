import { describe, expect, test } from "vitest";
import {
  isSubstituteTaskRestoreExpired,
  SUBSTITUTE_TASK_RESTORE_MAX_AGE_MS,
  substituteTaskSourceTime,
  taskMessageEvent,
} from "./lark-substitute-task-event.js";
import { isLarkSubstituteMessageTriggered } from "./lark-substitute-rule-matcher.js";

const substituteOpenId = "6709267287976706308";

/** 真实的个人协议消息形状：数字 chatId，@ 列表在 atUserIds，正文在富文本里。 */
function personalRaw(overrides: Record<string, unknown> = {}) {
  return {
    id: "7719452030653173520",
    type: 4,
    status: 1,
    content: JSON.stringify({
      text: "@袁昌旺 这个跟进下看下吧，时效挺长了",
      richText: {
        elementIds: ["3", "4"],
        elements: {
          dictionary: {
            3: { tag: 5, property: { userId: substituteOpenId, content: "@袁昌旺" } },
            4: { tag: 1, property: { content: " 这个跟进下看下吧，时效挺长了" } },
          },
        },
      },
    }),
    fromId: "7533417322784604164",
    fromType: 1,
    chatId: "7718045254686887686",
    chatType: 2,
    rootId: null,
    parentId: null,
    threadId: "7719452030653173520",
    position: 56,
    createTime: 1797324985000,
    atUserIds: [substituteOpenId],
    atMe: true,
    ...overrides,
  };
}

function personalTask(rawMessage: Record<string, unknown>) {
  return {
    messageId: "7719452030653173520",
    chatId: "7718045254686887686",
    senderOpenId: "7533417322784604164",
    senderName: "李欣达",
    content: "@袁昌旺 这个跟进下看下吧，时效挺长了",
    rawMessage,
    createdAt: "2026-12-15T08:55:06.063Z",
  };
}

describe("taskMessageEvent", () => {
  test("keeps the mention of a restored personal group message so the substitute still triggers", () => {
    const event = taskMessageEvent(personalTask(personalRaw()));
    expect(event.mentions).toEqual([
      {
        key: substituteOpenId,
        openId: substituteOpenId,
        userId: substituteOpenId,
        appId: null,
        idType: "user_id",
        name: substituteOpenId,
      },
    ]);
    expect(isLarkSubstituteMessageTriggered(substituteOpenId, event)).toBe(true);
  });

  test("orders nothing when the saved message never mentioned the substitute", () => {
    const event = taskMessageEvent(personalTask(personalRaw({ atUserIds: [], atMe: false })));
    expect(event.mentions).toEqual([]);
    expect(isLarkSubstituteMessageTriggered(substituteOpenId, event)).toBe(false);
  });

  test("ignores malformed mention values instead of inventing a trigger", () => {
    const event = taskMessageEvent(personalTask(personalRaw({ atUserIds: [42, "", null] })));
    expect(event.mentions).toEqual([]);
    expect(isLarkSubstituteMessageTriggered(substituteOpenId, event)).toBe(false);
  });

  test("a private message needs no mention to trigger", () => {
    const event = taskMessageEvent(personalTask(personalRaw({ chatType: 1, atUserIds: [] })));
    expect(event.chatType).toBe("p2p");
    expect(isLarkSubstituteMessageTriggered(substituteOpenId, event)).toBe(true);
  });

  test("restores the stored sender, text and thread of the original message", () => {
    const event = taskMessageEvent(personalTask(personalRaw()));
    expect(event).toMatchObject({
      messageId: "7719452030653173520",
      chatId: "7718045254686887686",
      openId: "7533417322784604164",
      displayName: "李欣达",
      text: "@袁昌旺 这个跟进下看下吧，时效挺长了",
      threadId: "7719452030653173520",
      createTime: 1797324985000,
    });
  });
});

describe("substitute task restore age", () => {
  const now = 1797324985000 + SUBSTITUTE_TASK_RESTORE_MAX_AGE_MS;

  test("restores a task whose message is still inside 24 hours", () => {
    const task = personalTask(personalRaw());
    expect(isSubstituteTaskRestoreExpired(task, now)).toBe(false);
  });

  test("expires a task whose message is older than 24 hours", () => {
    const task = personalTask(personalRaw());
    expect(isSubstituteTaskRestoreExpired(task, now + 1)).toBe(true);
  });

  test("reads legacy second-precision timestamps before comparing", () => {
    const task = personalTask(personalRaw({ createTime: 1797324985 }));
    expect(substituteTaskSourceTime(task)).toBe(1797324985000);
    expect(isSubstituteTaskRestoreExpired(task, now)).toBe(false);
  });

  test("falls back to the task creation time when the message carries none", () => {
    const task = personalTask(personalRaw({ createTime: undefined }));
    expect(substituteTaskSourceTime(task)).toBe(Date.parse("2026-12-15T08:55:06.063Z"));
    expect(isSubstituteTaskRestoreExpired(task, now)).toBe(true);
  });
});
