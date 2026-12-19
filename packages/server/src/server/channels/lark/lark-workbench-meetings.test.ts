import { describe, expect, it } from "vitest";
import type {
  LarkWorkbenchMatter,
  LarkWorkbenchMessage,
} from "@getpaseo/protocol/channel/lark/workbench-types";
import {
  buildWorkbenchMeetings,
  meetingMatchesSearch,
  meetingStateKey,
} from "./lark-workbench-meetings.js";

const now = 1_800_000_000_000;
const message = (overrides: Partial<LarkWorkbenchMessage> = {}): LarkWorkbenchMessage => ({
  id: "i1",
  accountId: "account",
  accountVersion: 1,
  messageId: "m1",
  chatId: "chat",
  chatType: "group",
  chatName: "项目群",
  senderId: "person",
  content: "会议邀请",
  createTime: now - 60_000,
  outbound: false,
  source: "realtime",
  categories: ["meeting"],
  completed: false,
  meeting: { kind: "invite", meetingId: "meeting-1", title: "周会", startTime: now + 3600_000 },
  ...overrides,
});
const matter = (overrides: Partial<LarkWorkbenchMatter> = {}): LarkWorkbenchMatter => ({
  id: "matter-1",
  accountId: "account",
  accountVersion: 1,
  chatId: "chat",
  chatType: "group",
  chatName: "项目群",
  categories: ["meeting"],
  messageIds: ["m1"],
  messageCount: 1,
  senderIds: ["person"],
  preview: "会议邀请",
  firstMessageAt: now - 60_000,
  lastMessageAt: now - 60_000,
  completed: false,
  summary: "确认预算",
  summaryStatus: "ready",
  summaryUpdatedAt: "2026-12-19T01:00:00.000Z",
  summarySourceMessageIds: ["m1"],
  summaryRevision: 1,
  subMatters: [
    {
      id: "sub-1",
      title: "准备预算表",
      summary: "会前发给组织者",
      status: "open",
      messageIds: ["m1"],
      updatedAt: "2026-12-19T01:00:00.000Z",
    },
  ],
  ...overrides,
});

describe("飞书工作台会议事项", () => {
  it("按会议身份聚合邀请、更新与纪要消息并区分即将开始和已完成", () => {
    const meetings = buildWorkbenchMeetings({
      accountId: "account",
      now,
      messages: [
        message(),
        message({
          id: "i2",
          messageId: "m2",
          createTime: now - 30_000,
          meeting: {
            kind: "update",
            meetingId: "meeting-1",
            title: "周会（改期）",
            startTime: now - 7200_000,
            endTime: now - 3600_000,
          },
        }),
        message({
          id: "i3",
          messageId: "m3",
          createTime: now - 10_000,
          meeting: {
            kind: "minutes",
            title: "周会（改期）",
            url: "https://foo.feishu.cn/minutes/abc",
          },
        }),
      ],
      matters: [matter()],
    });
    expect(meetings).toHaveLength(1);
    expect(meetings[0]).toMatchObject({
      title: "周会（改期）",
      status: "completed",
      hasMinutes: true,
      minutesUrl: "https://foo.feishu.cn/minutes/abc",
      meetingId: "meeting-1",
      messageIds: ["m1", "m2", "m3"],
      matterId: "matter-1",
      subMatters: [expect.objectContaining({ id: "sub-1" })],
      noMatters: false,
      completed: false,
    });
  });
  it("有结束时间的未来会议归入即将开始，无纪要且已过默认时长归入已完成", () => {
    const meetings = buildWorkbenchMeetings({
      accountId: "account",
      now,
      messages: [
        message({
          id: "future",
          messageId: "future",
          meeting: {
            kind: "invite",
            meetingId: "future-id",
            title: "未来会议",
            startTime: now + 3600_000,
            endTime: now + 7200_000,
          },
        }),
        message({
          id: "ongoing",
          messageId: "ongoing",
          meeting: {
            kind: "invite",
            meetingId: "ongoing-id",
            title: "进行中会议",
            startTime: now - 600_000,
          },
        }),
        message({
          id: "past",
          messageId: "past",
          meeting: {
            kind: "invite",
            meetingId: "past-id",
            title: "已结束会议",
            startTime: now - 7200_000,
          },
        }),
      ],
      matters: [],
    });
    expect(meetings.map((meeting) => [meeting.title, meeting.status])).toEqual([
      ["进行中会议", "ongoing"],
      ["未来会议", "upcoming"],
      ["已结束会议", "completed"],
    ]);
  });
  it("只有总结成功且没有子事项时才标记无事项，自动完成设置只影响无事项会议", () => {
    const emptyMatter = matter({ subMatters: [], summaryStatus: "ready", summary: "没有待办" });
    const pendingMatter = matter({ subMatters: [], summaryStatus: "pending", summary: "" });
    const base = {
      accountId: "account",
      now,
      matters: [],
    };
    expect(
      buildWorkbenchMeetings({ ...base, messages: [message()], matters: [emptyMatter] })[0],
    ).toMatchObject({ noMatters: true, completed: false, completedAt: null, autoCompleted: false });
    expect(
      buildWorkbenchMeetings({
        ...base,
        messages: [message()],
        matters: [pendingMatter],
      })[0],
    ).toMatchObject({ noMatters: false, completed: false });
    expect(
      buildWorkbenchMeetings({
        ...base,
        messages: [message()],
        matters: [emptyMatter],
        autoCompleteEmptyMeetings: true,
      })[0],
    ).toMatchObject({
      noMatters: true,
      completed: true,
      completedAt: "2026-12-19T01:00:00.000Z",
      autoCompleted: true,
    });
    expect(
      buildWorkbenchMeetings({
        ...base,
        messages: [message()],
        matters: [matter()],
        autoCompleteEmptyMeetings: true,
      })[0],
    ).toMatchObject({ noMatters: false, completed: false });
  });
  it("手动完成状态优先于自动设置，取消的会议不展示", () => {
    const emptyMatter = matter({ subMatters: [] });
    const meetings = buildWorkbenchMeetings({
      accountId: "account",
      now,
      messages: [
        message(),
        message({
          id: "cancelled",
          messageId: "cancelled",
          meeting: {
            kind: "update",
            meetingId: "cancelled-id",
            title: "已取消会议",
            cancelled: true,
          },
        }),
      ],
      matters: [emptyMatter],
      autoCompleteEmptyMeetings: true,
    });
    expect(meetings).toHaveLength(1);
    const id = meetings[0]!.id;
    expect(
      buildWorkbenchMeetings({
        accountId: "account",
        now,
        messages: [message()],
        matters: [emptyMatter],
        autoCompleteEmptyMeetings: true,
        meetingStates: {
          [meetingStateKey("account", id)]: { completed: false, completedAt: null },
        },
      })[0],
    ).toMatchObject({ completed: false, autoCompleted: false });
  });
  it("搜索标题、来源、总结和子事项", () => {
    const meeting = buildWorkbenchMeetings({
      accountId: "account",
      now,
      messages: [message()],
      matters: [matter()],
    })[0]!;
    expect(meetingMatchesSearch(meeting, "预算表")).toBe(true);
    expect(meetingMatchesSearch(meeting, "周会")).toBe(true);
    expect(meetingMatchesSearch(meeting, "不存在")).toBe(false);
  });
});
