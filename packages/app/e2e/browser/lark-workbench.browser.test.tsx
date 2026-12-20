/* oxlint-disable react-perf/jsx-no-new-array-as-prop, react-perf/jsx-no-new-object-as-prop -- Fixture values intentionally change on remount. */
import React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { page } from "vitest/browser";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type {
  LarkWorkbenchAction,
  LarkWorkbenchAssistantDigest,
  LarkWorkbenchAssistantStatus,
  LarkWorkbenchConfig,
  LarkWorkbenchContact,
  LarkWorkbenchConversation,
  LarkWorkbenchCounts,
  LarkWorkbenchMatter,
  LarkWorkbenchMessage,
  LarkWorkbenchProfile,
  LarkWorkbenchResponse,
} from "@getpaseo/protocol/channel/lark/workbench-types";
import { WorkbenchInbox } from "@/lark-workbench/inbox";
import { useWorkbenchLocalState } from "@/lark-workbench/local-state";

const opened = vi.hoisted(() => ({ urls: [] as string[] }));
vi.mock("@/utils/open-external-url", () => ({
  openExternalUrl: async (url: string) => {
    opened.urls.push(url);
  },
}));
const clipboard = vi.hoisted(() => ({ copied: [] as string[] }));
vi.mock("expo-clipboard", () => ({
  setStringAsync: async (value: string) => {
    clipboard.copied.push(value);
    return true;
  },
}));

const message: LarkWorkbenchMessage = {
  id: "one",
  accountId: "account",
  accountVersion: 1,
  messageId: "source-one",
  chatId: "chat",
  chatType: "group",
  chatName: "项目群",
  senderId: "person",
  senderName: "小王",
  senderType: "human",
  content: "请确认会议时间",
  createTime: 1,
  outbound: false,
  source: "realtime",
  categories: ["meeting", "watched_group"],
  completed: false,
};
let root: Root | null = null;
let container: HTMLDivElement | null = null;
const request = vi.fn<(action: LarkWorkbenchAction) => Promise<LarkWorkbenchResponse>>(
  async () => ({ requestId: "test", error: null, agentId: "agent" }),
);
function mount(accountId = "account", defaultProjectId?: string) {
  if (!container) {
    container = document.createElement("div");
    container.style.height = "100vh";
    container.style.display = "flex";
    container.style.flexDirection = "column";
    document.body.style.margin = "0";
    document.body.appendChild(container);
    root = createRoot(container);
  }
  flushSync(() =>
    root?.render(
      <WorkbenchInbox
        serverId="host"
        accountId={accountId}
        config={{
          accountId,
          enabled: true,
          defaultProjectId,
          watchedUserIds: ["person"],
          watchedChatIds: ["chat"],
        }}
        messages={[{ ...message, accountId }]}
        conversations={[{ accountId, chatId: "chat", chatType: "group", name: "项目群" }]}
        request={request}
        onRefresh={vi.fn()}
        onOpenAgent={vi.fn()}
      />,
    ),
  );
}
const avatar = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#88aadd"/></svg>')}`;
function mountPeople(accountId = "account", senderId = "person") {
  mount(accountId);
  flushSync(() =>
    root?.render(
      <WorkbenchInbox
        serverId="host"
        accountId={accountId}
        config={{ accountId, enabled: true, watchedUserIds: [senderId], watchedChatIds: ["chat"] }}
        messages={[{ ...message, accountId, senderId, senderAvatarUrl: avatar }]}
        conversations={[
          { accountId, chatId: "chat", chatType: "group", name: "项目群", avatarUrl: avatar },
        ]}
        profiles={[{ accountId, userId: senderId, name: "小王", avatarUrl: avatar }]}
        request={request}
        onRefresh={vi.fn()}
        onOpenAgent={vi.fn()}
      />,
    ),
  );
}
const linkedTarget: LarkWorkbenchMessage = {
  ...message,
  id: "source-one-id",
  messageId: "source-one",
  content: "请确认会议时间",
  createTime: 1_760_000_000_000,
};
const linkedReply: LarkWorkbenchMessage = {
  ...message,
  id: "source-two-id",
  messageId: "source-two",
  content: "周五前确认",
  createTime: 1_760_000_100_000,
};
function matterFixture(overrides: Partial<LarkWorkbenchMatter> = {}): LarkWorkbenchMatter {
  return {
    id: "matter-one",
    accountId: "account",
    accountVersion: 1,
    chatId: "chat",
    chatType: "group",
    chatName: "项目群",
    categories: ["meeting", "watched_group"],
    messageIds: ["source-one", "source-two"],
    messageCount: 2,
    senderIds: ["person"],
    preview: "周五前确认",
    previewSenderId: "person",
    previewSenderName: "小王",
    firstMessageAt: linkedTarget.createTime,
    lastMessageAt: linkedReply.createTime,
    completed: false,
    completedAt: null,
    summary: "确认会议时间并周五前回复",
    summaryStatus: "ready",
    summaryUpdatedAt: "2026-12-19T02:00:00.000Z",
    summarySourceMessageIds: ["source-one", "source-two"],
    summaryRevision: 1,
    subMatters: [
      {
        id: "sub-one",
        title: "确认会议时间",
        summary: "周五前回复",
        status: "open",
        messageIds: ["source-one"],
        updatedAt: "2026-12-19T02:00:00.000Z",
      },
    ],
    ...overrides,
  };
}
function mountWorkbench(
  options: {
    accountId?: string;
    config?: Partial<LarkWorkbenchConfig>;
    matters?: LarkWorkbenchMatter[];
    messages?: LarkWorkbenchMessage[];
    conversations?: LarkWorkbenchConversation[];
    profiles?: LarkWorkbenchProfile[];
    counts?: LarkWorkbenchCounts;
    modes?: readonly { id: string; name: string }[];
    assistantStatus?: LarkWorkbenchAssistantStatus;
    assistantDigest?: LarkWorkbenchAssistantDigest;
    onQueryChange?: (query: unknown) => void;
    onRefresh?: () => void;
    onOpenAgent?: (agentId: string) => void;
    renderAgentOutput?: (agentId: string) => React.ReactNode;
  } = {},
) {
  const accountId = options.accountId ?? "account";
  if (!container) {
    container = document.createElement("div");
    container.style.height = "100vh";
    container.style.display = "flex";
    container.style.flexDirection = "column";
    document.body.style.margin = "0";
    document.body.appendChild(container);
    root = createRoot(container);
  }
  flushSync(() =>
    root?.render(
      <WorkbenchInbox
        serverId="host"
        accountId={accountId}
        config={{ accountId, enabled: true, ...options.config }}
        modes={options.modes}
        messages={options.messages ?? [message]}
        matters={options.matters}
        conversations={
          options.conversations ?? [
            { accountId, chatId: "chat", chatType: "group", name: "项目群" },
          ]
        }
        profiles={options.profiles ?? [{ accountId, userId: "person", name: "小王" }]}
        counts={options.counts}
        assistantStatus={options.assistantStatus}
        assistantDigest={options.assistantDigest}
        request={request}
        onRefresh={options.onRefresh ?? vi.fn()}
        onOpenAgent={options.onOpenAgent ?? vi.fn()}
        renderAgentOutput={options.renderAgentOutput}
        onQueryChange={options.onQueryChange}
      />,
    ),
  );
}
beforeEach(() => {
  useWorkbenchLocalState.setState({
    drafts: {},
    requests: {},
    accounts: {},
    ai: {},
    aiPending: {},
    handoffs: {},
  });
  request.mockImplementation(async () => ({ requestId: "test", error: null, agentId: "agent" }));
});
afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  request.mockClear();
});

test("列表、关注名单和原始消息展示头像名称，点击用户查看真实资料", async () => {
  await page.viewport(1500, 950);
  mountPeople();
  request.mockImplementation(async (action) => ({
    requestId: "test",
    error: null,
    ...(action.op === "profile"
      ? {
          profile: {
            accountId: action.accountId,
            userId: action.userId,
            name: "小王",
            email: "wang@example.com",
            departmentNames: ["研发部", "应用团队"],
            avatarUrl: avatar,
          },
        }
      : {}),
  }));
  await expect.element(page.getByRole("img", { name: "项目群的头像" }).first()).toBeVisible();
  await expect.element(page.getByRole("img", { name: "小王的头像" }).first()).toBeVisible();
  expect(
    [...document.querySelectorAll("img")].filter((image) => image.getAttribute("src") === avatar)
      .length,
  ).toBeGreaterThanOrEqual(2);
  await page.getByRole("button", { name: "查看小王的资料", exact: true }).first().click();
  await expect
    .element(page.getByTestId("workbench-user-profile"))
    .toHaveTextContent("wang@example.com");
  await expect
    .element(page.getByTestId("workbench-user-profile"))
    .toHaveTextContent("研发部 / 应用团队");
  await expect.element(page.getByTestId("workbench-profile-user-id")).toHaveTextContent("person");
  expect(request).toHaveBeenCalledWith({ op: "profile", accountId: "account", userId: "person" });
  expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ op: "complete" }));
  expect(document.querySelector('[data-testid="workbench-source-one"]')).toBeNull();
  await expect
    .poll(
      () =>
        document.getAnimations().filter((animation) => animation.playState === "running").length,
    )
    .toBe(0);
  await page.screenshot({ path: "/tmp/paseo-lark-workbench-profile-wide-20261217.png" });
  await page.getByRole("button", { name: "关闭用户资料", exact: true }).click();
  await page.getByTestId("workbench-message-one").click();
  await expect.element(page.getByTestId("workbench-source-one")).toHaveTextContent("小王");
  await expect
    .element(page.getByTestId("workbench-source-one").getByRole("img", { name: "小王的头像" }))
    .toBeVisible();
});

test("资料读取失败可重试，缺失邮箱与部门明确显示不可用", async () => {
  await page.viewport(1500, 950);
  mountPeople();
  request.mockImplementationOnce(async () => ({ requestId: "test", error: "个人资料读取失败" }));
  await page.getByRole("button", { name: "查看小王的资料", exact: true }).first().click();
  await expect
    .element(page.getByTestId("workbench-user-profile"))
    .toHaveTextContent("个人资料读取失败");
  request.mockImplementation(async (action) => ({
    requestId: "test",
    error: null,
    profile: {
      accountId: action.accountId!,
      userId: "person",
      name: "小王",
      departmentError: "当前身份无法读取部门",
    },
  }));
  await page.getByRole("button", { name: "重新读取资料", exact: true }).click();
  await expect
    .element(page.getByTestId("workbench-user-profile"))
    .toHaveTextContent("未提供或不可见");
  await expect
    .element(page.getByTestId("workbench-user-profile"))
    .toHaveTextContent("当前身份无法读取部门");
  await expect.element(page.getByTestId("workbench-profile-user-id")).toHaveTextContent("person");
});

test("资料在途切换账号时关闭并忽略旧结果，窄屏资料卡不横向溢出", async () => {
  await page.viewport(390, 844);
  mountPeople();
  let finish: ((value: LarkWorkbenchResponse) => void) | undefined;
  request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await page.getByRole("button", { name: "查看小王的资料", exact: true }).first().click();
  await expect
    .element(page.getByTestId("workbench-user-profile"))
    .toHaveTextContent("正在读取资料");
  mountPeople("second", "another");
  finish?.({
    requestId: "old",
    error: null,
    profile: {
      accountId: "account",
      userId: "person",
      name: "旧账号用户",
      email: "old@example.com",
    },
  });
  await expect.element(page.getByTestId("workbench-user-profile")).not.toBeInTheDocument();
  request.mockImplementation(async () => ({
    requestId: "new",
    error: null,
    profile: {
      accountId: "second",
      userId: "another",
      name: "小王",
      email: "new@example.com",
      departmentNames: ["产品部"],
    },
  }));
  await page.getByRole("button", { name: "查看小王的资料", exact: true }).first().click();
  await expect
    .element(page.getByTestId("workbench-user-profile"))
    .toHaveTextContent("new@example.com");
  await expect
    .element(page.getByTestId("workbench-user-profile"))
    .not.toHaveTextContent("old@example.com");
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  await expect
    .poll(
      () =>
        document.getAnimations().filter((animation) => animation.playState === "running").length,
    )
    .toBe(0);
  await page.screenshot({ path: "/tmp/paseo-lark-workbench-profile-narrow-20261217.png" });
});

test("私聊事项在会话名是数字时展示对方头像和名称", async () => {
  await page.viewport(1500, 950);
  const chatId = "7408149966784348164";
  const counterpartId = "7405405100732956700";
  mountWorkbench({
    matters: [
      matterFixture({
        chatId,
        chatType: "private",
        chatName: chatId,
        categories: ["private"],
        previewSenderId: counterpartId,
        previewSenderName: "李志红",
        preview: "这周先不加了，等下周再加",
      }),
    ],
    conversations: [
      { accountId: "account", chatId, chatType: "private", name: chatId, counterpartId },
    ],
    profiles: [{ accountId: "account", userId: counterpartId, name: "李志红", avatarUrl: avatar }],
  });
  const matter = page.getByTestId("workbench-matter-matter-one");
  await expect.element(matter).toHaveTextContent("李志红");
  await expect.element(matter).not.toHaveTextContent(chatId);
  await expect.element(page.getByRole("img", { name: "李志红的头像" })).toBeVisible();
});

test("私聊本人发出的消息仍展示真实对方的头像名称，资料请求不指向本人", async () => {
  await page.viewport(1500, 950);
  mount();
  flushSync(() =>
    root?.render(
      <WorkbenchInbox
        serverId="host"
        accountId="account"
        config={{ accountId: "account", enabled: true }}
        messages={[
          {
            ...message,
            chatType: "private",
            senderId: "owner",
            senderName: "本人",
            outbound: true,
            categories: ["private"],
          },
        ]}
        conversations={[
          {
            accountId: "account",
            chatId: "chat",
            chatType: "private",
            name: "小陈",
            counterpartId: "counterpart",
            avatarUrl: avatar,
          },
        ]}
        profiles={[
          { accountId: "account", userId: "counterpart", name: "小陈", avatarUrl: avatar },
          {
            accountId: "other",
            userId: "counterpart",
            name: "其他账号姓名",
            email: "private@example.com",
          },
        ]}
        request={request}
        onRefresh={vi.fn()}
        onOpenAgent={vi.fn()}
      />,
    ),
  );
  request.mockImplementation(async () => ({
    requestId: "test",
    error: null,
    profile: {
      accountId: "account",
      userId: "counterpart",
      name: "小陈",
      email: "chen@example.com",
    },
  }));
  await expect.element(page.getByRole("img", { name: "小陈的头像" })).toBeVisible();
  await page.getByRole("button", { name: "查看小陈的资料", exact: true }).click();
  expect(request).toHaveBeenCalledWith({
    op: "profile",
    accountId: "account",
    userId: "counterpart",
  });
  await expect
    .element(page.getByTestId("workbench-user-profile"))
    .toHaveTextContent("chen@example.com");
  await expect
    .element(page.getByTestId("workbench-user-profile"))
    .not.toHaveTextContent("private@example.com");
});

test("资料响应目标不匹配时拒绝展示，关闭后打开另一用户不接收旧请求结果", async () => {
  await page.viewport(1500, 950);
  mountPeople();
  request.mockImplementationOnce(async () => ({
    requestId: "bad",
    error: null,
    profile: {
      accountId: "other",
      userId: "person",
      name: "别人的资料",
      email: "wrong@example.com",
    },
  }));
  await page.getByRole("button", { name: "查看小王的资料", exact: true }).first().click();
  await expect
    .element(page.getByTestId("workbench-user-profile"))
    .toHaveTextContent("未读取到当前用户的资料");
  await expect
    .element(page.getByTestId("workbench-user-profile"))
    .not.toHaveTextContent("wrong@example.com");
  let finish: ((value: LarkWorkbenchResponse) => void) | undefined;
  request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await page.getByRole("button", { name: "重新读取资料", exact: true }).click();
  await page.getByRole("button", { name: "关闭用户资料", exact: true }).click();
  mountPeople("account", "another");
  request.mockImplementation(async () => ({
    requestId: "another",
    error: null,
    profile: {
      accountId: "account",
      userId: "another",
      name: "小王",
      email: "another@example.com",
    },
  }));
  await page.getByRole("button", { name: "查看小王的资料", exact: true }).first().click();
  await expect
    .element(page.getByTestId("workbench-user-profile"))
    .toHaveTextContent("another@example.com");
  finish?.({
    requestId: "old",
    error: null,
    profile: { accountId: "account", userId: "person", name: "旧用户", email: "old@example.com" },
  });
  await expect
    .element(page.getByTestId("workbench-user-profile"))
    .not.toHaveTextContent("old@example.com");
});

test("八类导航和关注列表可见，阅读不会完成，只有人工点击完成", async () => {
  await page.viewport(1500, 950);
  mount();
  await expect.element(page.getByRole("button", { name: "会议事项", exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "机器人私聊消息", exact: true }))
    .toBeVisible();
  await expect.element(page.getByTestId("workbench-followed")).toHaveTextContent("项目群");
  await page.getByTestId("workbench-message-one").click();
  await page.screenshot({ path: "/tmp/paseo-lark-workbench-wide-20261217.png" });
  expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ op: "complete" }));
  await page.getByRole("button", { name: "标记已完成", exact: true }).click();
  expect(request).toHaveBeenCalledWith({
    op: "complete",
    accountId: "account",
    messageIds: ["source-one"],
    completed: true,
  });
});

test("账号切换保留各自草稿，窄屏切换原始消息与 AI", async () => {
  await page.viewport(390, 844);
  mount();
  await page.getByTestId("workbench-message-one").click();
  await page.getByRole("textbox", { name: "飞书消息" }).fill("账号一草稿");
  mount("second");
  await page.getByTestId("workbench-message-one").click();
  await expect.element(page.getByRole("textbox", { name: "飞书消息" })).toHaveValue("");
  mount();
  await page.getByTestId("workbench-message-one").click();
  await expect.element(page.getByRole("textbox", { name: "飞书消息" })).toHaveValue("账号一草稿");
  await page.getByRole("button", { name: "展开消息信息", exact: true }).click();
  await page.getByRole("button", { name: "AI 面板", exact: true }).click();
  await expect.element(page.getByRole("textbox", { name: "AI 指令" })).toBeVisible();
  await page.screenshot({ path: "/tmp/paseo-lark-workbench-narrow-20261217.png" });
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
});

test("按账号与原话题发送，失败保留草稿", async () => {
  await page.viewport(1500, 950);
  mount();
  request.mockImplementation(async (action) => ({
    requestId: "test",
    error: action.op === "send" ? "发送失败" : null,
  }));
  await page.getByTestId("workbench-message-one").click();
  await page.getByRole("textbox", { name: "飞书消息" }).fill("确认收到");
  await page.getByRole("button", { name: "发送飞书消息", exact: true }).click();
  expect(request).toHaveBeenCalledWith(
    expect.objectContaining({ op: "send", accountId: "account", chatId: "chat", text: "确认收到" }),
  );
  await expect.element(page.getByRole("textbox", { name: "飞书消息" })).toHaveValue("确认收到");
  await expect.element(page.getByText("发送失败", { exact: true })).toBeVisible();
});

test("明确选择当前消息后批量完成，关注规则严格小于真实人数阈值", async () => {
  await page.viewport(1500, 950);
  mount();
  await page.getByRole("button", { name: "展开搜索与排序", exact: true }).click();
  await page.getByRole("button", { name: "选择当前已加载消息", exact: true }).click();
  await page.getByRole("button", { name: "完成所选事项", exact: true }).click();
  expect(request).toHaveBeenCalledWith({
    op: "complete",
    accountId: "account",
    messageIds: ["source-one"],
    completed: true,
  });
  flushSync(() =>
    root?.render(
      <WorkbenchInbox
        serverId="host"
        accountId="rules"
        config={{
          accountId: "rules",
          enabled: true,
          watchedGroupRule: { userIds: ["123"], maxMemberCount: 10 },
        }}
        messages={[]}
        conversations={[
          {
            accountId: "rules",
            chatId: "small",
            chatType: "group",
            name: "小群",
            membersComplete: true,
            memberCount: 9,
            memberIds: ["123"],
          },
          {
            accountId: "rules",
            chatId: "equal",
            chatType: "group",
            name: "边界群",
            membersComplete: true,
            memberCount: 10,
            memberIds: ["123"],
          },
          {
            accountId: "rules",
            chatId: "unknown",
            chatType: "group",
            name: "未知群",
            membersComplete: false,
            memberIds: ["123"],
          },
        ]}
        request={request}
        onRefresh={vi.fn()}
        onOpenAgent={vi.fn()}
      />,
    ),
  );
  await expect
    .element(page.getByRole("button", { name: "关注群聊 小群", exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "关注群聊 边界群", exact: true }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "关注群聊 未知群", exact: true }))
    .not.toBeInTheDocument();
});

test("同会话切换消息保留草稿并刷新原始上下文", async () => {
  await page.viewport(1500, 950);
  mount();
  await page.getByTestId("workbench-message-one").click();
  await page.getByRole("textbox", { name: "飞书消息" }).fill("同会话草稿");
  flushSync(() =>
    root?.render(
      <WorkbenchInbox
        serverId="host"
        accountId="account"
        config={{ accountId: "account", enabled: true }}
        messages={[{ ...message, content: "更新后的会议安排", edited: true }]}
        conversations={[]}
        request={request}
        onRefresh={vi.fn()}
        onOpenAgent={vi.fn()}
      />,
    ),
  );
  await expect
    .element(page.getByTestId("workbench-source-one"))
    .toHaveTextContent("更新后的会议安排");
  await expect.element(page.getByRole("textbox", { name: "飞书消息" })).toHaveValue("同会话草稿");
});

test("发送结果未知后切换账号，返回仍使用相同发送事务核对", async () => {
  await page.viewport(1500, 950);
  mount("transaction");
  request.mockImplementation(async (action) => ({
    requestId: "test",
    error: null,
    ...(action.op === "send"
      ? {
          receipt: {
            accountId: action.accountId,
            chatId: action.chatId,
            clientRequestId: action.clientRequestId,
            state: "unknown" as const,
          },
        }
      : {}),
  }));
  await page.getByTestId("workbench-message-one").click();
  await page.getByRole("textbox", { name: "飞书消息" }).fill("待核对发送");
  await page.getByRole("button", { name: "发送飞书消息", exact: true }).click();
  const first = request.mock.calls.map(([action]) => action).find((action) => action.op === "send");
  mount("another");
  mount("transaction");
  await page.getByTestId("workbench-message-one").click();
  await page.getByRole("button", { name: "核对发送结果", exact: true }).click();
  const sends = request.mock.calls
    .map(([action]) => action)
    .filter((action) => action.op === "send");
  expect(sends).toEqual([first, first]);
});

test("窄屏切换保留 AI 输出关联，历史源引用可以定位原文", async () => {
  const old = {
    ...message,
    accountId: "ai-state",
    id: "old",
    messageId: "old-source",
    content: "历史来源原文",
  };
  request.mockImplementation(async (action) => ({
    requestId: "test",
    error: null,
    ...(action.op === "messages" ? { messages: [old] } : {}),
    ...(action.op === "ai"
      ? {
          agentId: "actual-agent",
          summary: "已生成总结",
          sourceScope: { accountId: "ai-state", chatId: "chat", messageIds: ["old-source"] },
        }
      : {}),
  }));
  await page.viewport(390, 844);
  mount("ai-state", "project");
  await page.getByTestId("workbench-message-one").click();
  await page.getByRole("button", { name: "展开消息信息", exact: true }).click();
  await page.getByRole("button", { name: "AI 面板", exact: true }).click();
  await page.getByRole("textbox", { name: "AI 指令" }).fill("总结");
  await page.getByRole("button", { name: "发送 AI 指令", exact: true }).click();
  await expect.element(page.getByText("已生成总结", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "原始消息", exact: true }).click();
  await page.getByRole("button", { name: "AI 面板", exact: true }).click();
  await expect.element(page.getByText("已生成总结", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "查看源消息 old-source", exact: true }).click();
  await expect.element(page.getByTestId("workbench-source-old")).toHaveTextContent("历史来源原文");
});

test("超过 500 条的明确选择按协议限制分批完成和恢复", async () => {
  await page.viewport(1500, 950);
  mount("batch");
  flushSync(() =>
    root?.render(
      <WorkbenchInbox
        serverId="host"
        accountId="batch"
        config={{ accountId: "batch", enabled: true }}
        messages={Array.from({ length: 501 }, (_, index) => ({
          ...message,
          accountId: "batch",
          id: `batch-${index}`,
          messageId: `source-${index}`,
        }))}
        conversations={[]}
        request={request}
        onRefresh={vi.fn()}
        onOpenAgent={vi.fn()}
      />,
    ),
  );
  await page.getByRole("button", { name: "展开搜索与排序", exact: true }).click();
  await page.getByRole("button", { name: "选择当前已加载消息", exact: true }).click();
  await page.getByRole("button", { name: "完成所选事项", exact: true }).click();
  await page.getByRole("button", { name: "恢复所选事项", exact: true }).click();
  const actions = request.mock.calls
    .map(([action]) => action)
    .filter((action) => action.op === "complete");
  expect(actions.map((action) => [action.messageIds.length, action.completed])).toEqual([
    [500, true],
    [1, true],
    [500, false],
    [1, false],
  ]);
});

test("事项视图展示关联消息并按事项完成", async () => {
  await page.viewport(1500, 950);
  mount();
  const first = {
    ...message,
    id: "source-one-id",
    messageId: "source-one",
    content: "第一条消息",
    createTime: 1_760_000_000_000,
  };
  const second = {
    ...message,
    id: "source-two-id",
    messageId: "source-two",
    content: "第二条消息",
    createTime: 1_760_000_100_000,
  };
  const onRefresh = vi.fn();
  request.mockImplementation(async (action) => {
    if (action.op === "messages" && action.messageIds)
      return { requestId: "test", error: null, messages: [first, second] };
    return { requestId: "test", error: null, agentId: "agent" };
  });
  flushSync(() =>
    root?.render(
      <WorkbenchInbox
        serverId="host"
        accountId="account"
        config={{ accountId: "account", enabled: true }}
        messages={[]}
        matters={[
          {
            id: "matter-one",
            accountId: "account",
            accountVersion: 1,
            chatId: "chat",
            chatType: "group",
            chatName: "项目群",
            categories: ["meeting", "watched_group"],
            messageIds: ["source-one", "source-two"],
            messageCount: 2,
            senderIds: ["person"],
            preview: "第二条消息",
            previewSenderId: "person",
            previewSenderName: "小王",
            firstMessageAt: first.createTime,
            lastMessageAt: second.createTime,
            completed: false,
            completedAt: null,
            summary: "确认报销资料",
            summaryStatus: "ready",
            summaryUpdatedAt: "2026-12-19T02:00:00.000Z",
            summarySourceMessageIds: ["source-one", "source-two"],
            summaryRevision: 1,
            subMatters: [
              {
                id: "sub-one",
                title: "跟进报销",
                summary: "周五前提交发票",
                status: "open",
                messageIds: ["source-one"],
                updatedAt: "2026-12-19T02:00:00.000Z",
              },
            ],
          },
        ]}
        conversations={[
          { accountId: "account", chatId: "chat", chatType: "group", name: "项目群" },
        ]}
        profiles={[{ accountId: "account", userId: "person", name: "小王" }]}
        request={request}
        onRefresh={onRefresh}
        onOpenAgent={vi.fn()}
      />,
    ),
  );
  await expect
    .element(page.getByTestId("workbench-matter-matter-one"))
    .toHaveTextContent("第二条消息");
  await page.getByTestId("workbench-matter-matter-one").click();
  expect(request).toHaveBeenCalledWith({
    op: "messages",
    accountId: "account",
    filter: "messages",
    messageIds: ["source-one", "source-two"],
    limit: 500,
  });
  await expect.element(page.getByText("事项总结", { exact: true })).toBeVisible();
  await expect.element(page.getByText("确认报销资料", { exact: true })).toBeVisible();
  await expect.element(page.getByText("跟进报销 · 未完成", { exact: true })).toBeVisible();
  await expect
    .element(page.getByTestId("workbench-submatter-sub-one"))
    .toHaveTextContent("周五前提交发票");
  await page.getByRole("button", { name: "更新总结", exact: true }).click();
  expect(request).toHaveBeenCalledWith({
    op: "refresh_matter",
    accountId: "account",
    matterId: "matter-one",
  });
  await expect.poll(() => onRefresh.mock.calls.length).toBe(1);
  await expect.element(page.getByText("原始飞书消息", { exact: true })).toBeVisible();
  await expect
    .element(page.getByText("本事项由 2 条消息组成，已与事项一同保存在本机。", { exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByTestId("workbench-source-source-one-id"))
    .toHaveTextContent("第一条消息");
  await expect
    .element(page.getByTestId("workbench-source-source-two-id"))
    .toHaveTextContent("第二条消息");
  await page.getByRole("button", { name: "标记事项已完成", exact: true }).click();
  expect(request).toHaveBeenCalledWith({
    op: "complete_matter",
    accountId: "account",
    matterIds: ["matter-one"],
    completed: true,
  });
});

test("事项原始消息按位置向上和向下读取会话上下文", async () => {
  await page.viewport(1500, 950);
  const older = {
    ...message,
    id: "context-older",
    messageId: "context-older-source",
    content: "更早上下文",
    createTime: linkedTarget.createTime - 1000,
    position: 1,
    categories: [],
  };
  const newer = {
    ...message,
    id: "context-newer",
    messageId: "context-newer-source",
    content: "更新上下文",
    createTime: linkedReply.createTime + 1000,
    position: 3,
    categories: [],
  };
  request.mockImplementation(async (action) => {
    if (action.op === "context") {
      return action.direction === "older"
        ? { requestId: "test", error: null, messages: [older], hasMore: false }
        : { requestId: "test", error: null, messages: [newer], hasMore: false };
    }
    return { requestId: "test", error: null, agentId: "agent" };
  });
  mountWorkbench({
    messages: [linkedTarget, linkedReply],
    matters: [matterFixture()],
  });
  await page.getByTestId("workbench-matter-matter-one").click();
  await expect
    .element(page.getByText("本事项由 2 条消息组成，已与事项一同保存在本机。", { exact: true }))
    .toBeVisible();
  await page.getByRole("button", { name: "加载更早消息", exact: true }).click();
  expect(request).toHaveBeenCalledWith({
    op: "context",
    accountId: "account",
    chatId: "chat",
    messageId: "source-one",
    direction: "older",
    limit: 50,
  });
  await expect
    .element(page.getByTestId("workbench-source-context-older"))
    .toHaveTextContent("更早上下文");
  await expect
    .element(page.getByRole("button", { name: "加载更早消息", exact: true }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "加载更新消息", exact: true }).click();
  expect(request).toHaveBeenCalledWith({
    op: "context",
    accountId: "account",
    chatId: "chat",
    messageId: "source-two",
    direction: "newer",
    limit: 50,
  });
  await expect
    .element(page.getByTestId("workbench-source-context-newer"))
    .toHaveTextContent("更新上下文");
  await expect
    .element(page.getByRole("button", { name: "加载更新消息", exact: true }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByText("本事项由 2 条消息组成，已与事项一同保存在本机。", { exact: true }))
    .toBeVisible();
});

test("历史事项导航仅列出已完成人工事项并可恢复", async () => {
  await page.viewport(1500, 950);
  mount();
  const onQueryChange = vi.fn();
  flushSync(() =>
    root?.render(
      <WorkbenchInbox
        serverId="host"
        accountId="account"
        config={{ accountId: "account", enabled: true }}
        messages={[
          message,
          {
            ...message,
            id: "done",
            messageId: "done-source",
            content: "已经处理的事项",
            completed: true,
          },
          { ...message, id: "plain", completed: true, categories: [] },
        ]}
        conversations={[]}
        request={request}
        onRefresh={vi.fn()}
        onOpenAgent={vi.fn()}
        onQueryChange={onQueryChange}
      />,
    ),
  );
  await page.getByRole("button", { name: "历史事项", exact: true }).click();
  await expect.element(page.getByTestId("workbench-message-done")).toBeVisible();
  expect(document.querySelector('[data-testid="workbench-message-one"]')).toBeNull();
  expect(document.querySelector('[data-testid="workbench-message-plain"]')).toBeNull();
  expect(onQueryChange).toHaveBeenLastCalledWith({
    filter: "all",
    completed: true,
    search: undefined,
  });
  await page.getByTestId("workbench-message-done").click();
  await page.screenshot({ path: "/tmp/paseo-lark-workbench-history-wide-20261217.png" });
  await page.getByRole("button", { name: "恢复为未完成", exact: true }).click();
  expect(request).toHaveBeenCalledWith({
    op: "complete",
    accountId: "account",
    messageIds: ["done-source"],
    completed: false,
  });
});

test("搜索事项和消息支持清除及当前分类查询", async () => {
  await page.viewport(1500, 950);
  mount();
  const onQueryChange = vi.fn();
  flushSync(() =>
    root?.render(
      <WorkbenchInbox
        serverId="host"
        accountId="account"
        config={{ accountId: "account", enabled: true }}
        messages={[
          message,
          { ...message, id: "plain", content: "普通消息关键词", categories: [] },
          { ...message, id: "other", accountId: "other" },
        ]}
        conversations={[]}
        request={request}
        onRefresh={vi.fn()}
        onOpenAgent={vi.fn()}
        onQueryChange={onQueryChange}
      />,
    ),
  );
  await page.getByRole("button", { name: "全部消息", exact: true }).click();
  await page.getByRole("button", { name: "展开搜索与排序", exact: true }).click();
  await page.getByRole("textbox", { name: "搜索事项和消息", exact: true }).fill("  关键词  ");
  await expect.element(page.getByTestId("workbench-message-plain")).toBeVisible();
  expect(document.querySelector('[data-testid="workbench-message-one"]')).toBeNull();
  expect(document.querySelector('[data-testid="workbench-message-other"]')).toBeNull();
  expect(onQueryChange).toHaveBeenLastCalledWith({
    filter: "messages",
    completed: undefined,
    search: "关键词",
  });
  await page.screenshot({ path: "/tmp/paseo-lark-workbench-search-wide-20261217.png" });
  await page.getByRole("button", { name: "清除搜索", exact: true }).click();
  await expect.element(page.getByTestId("workbench-message-one")).toBeVisible();
  expect(onQueryChange).toHaveBeenLastCalledWith({
    filter: "messages",
    completed: undefined,
    search: undefined,
  });
});

test("窄屏可以进入历史事项并搜索会议标题", async () => {
  await page.viewport(390, 844);
  mount();
  flushSync(() =>
    root?.render(
      <WorkbenchInbox
        serverId="host"
        accountId="account"
        config={{ accountId: "account", enabled: true }}
        messages={[
          {
            ...message,
            id: "done",
            completed: true,
            meeting: { kind: "invite", title: "年度复盘" },
          },
        ]}
        conversations={[]}
        request={request}
        onRefresh={vi.fn()}
        onOpenAgent={vi.fn()}
      />,
    ),
  );
  await page.getByRole("button", { name: "历史事项", exact: true }).click();
  await page.getByRole("button", { name: "展开搜索与排序", exact: true }).click();
  await page.getByRole("textbox", { name: "搜索事项和消息", exact: true }).fill("年度复盘");
  await expect.element(page.getByTestId("workbench-message-done")).toBeVisible();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(391);
  await page.screenshot({ path: "/tmp/paseo-lark-workbench-history-narrow-20261217.png" });
});

test("点击事项展示整个会话消息并支持加载更早记录", async () => {
  await page.viewport(1500, 950);
  const target = {
    ...message,
    id: "target",
    messageId: "source-target",
    content: "当前事项内容",
    createTime: 3,
    threadId: "topic",
  };
  const sibling = {
    ...message,
    id: "sibling",
    messageId: "source-sibling",
    content: "同会话其他话题消息",
    createTime: 2,
    threadId: "other",
  };
  const older = {
    ...message,
    id: "older",
    messageId: "source-older",
    content: "更早的会话消息",
    createTime: 1,
  };
  request.mockImplementation(async (action) => {
    if (action.op === "messages") {
      if (action.cursor)
        return {
          requestId: "test",
          error: null,
          messages: [older],
          hasMore: false,
          cursor: null,
        };
      return {
        requestId: "test",
        error: null,
        messages: [sibling, target],
        hasMore: true,
        cursor: "target",
      };
    }
    return { requestId: "test", error: null, agentId: "agent" };
  });
  mount();
  flushSync(() =>
    root?.render(
      <WorkbenchInbox
        serverId="host"
        accountId="account"
        config={{ accountId: "account", enabled: true }}
        messages={[target]}
        conversations={[
          { accountId: "account", chatId: "chat", chatType: "group", name: "项目群" },
        ]}
        request={request}
        onRefresh={vi.fn()}
        onOpenAgent={vi.fn()}
      />,
    ),
  );
  await page.getByTestId("workbench-message-target").click();
  await expect
    .element(page.getByTestId("workbench-source-sibling"))
    .toHaveTextContent("同会话其他话题消息");
  await expect
    .element(page.getByTestId("workbench-source-target"))
    .toHaveTextContent("当前事项内容");
  expect(request).toHaveBeenCalledWith(
    expect.objectContaining({ op: "messages", filter: "messages", chatId: "chat" }),
  );
  expect(request).not.toHaveBeenCalledWith(
    expect.objectContaining({ op: "messages", threadId: "topic" }),
  );
  await page.getByRole("button", { name: "加载更早消息", exact: true }).click();
  await expect
    .element(page.getByTestId("workbench-source-older"))
    .toHaveTextContent("更早的会话消息");
});

test("点击旧事项时自动分页并滚动定位到该事项位置", async () => {
  await page.viewport(1500, 950);
  const history = Array.from({ length: 40 }, (_, index) => ({
    ...message,
    id: `m${index}`,
    messageId: `src-${index}`,
    content: `历史消息 ${index}`,
    createTime: (index + 1) * 1000,
  }));
  const target = history[10];
  request.mockImplementation(async (action) => {
    if (action.op === "messages") {
      if (!action.cursor)
        return {
          requestId: "test",
          error: null,
          messages: history.slice(20).toReversed(),
          hasMore: true,
          cursor: history[20].id,
        };
      return {
        requestId: "test",
        error: null,
        messages: history.slice(0, 20).toReversed(),
        hasMore: false,
        cursor: null,
      };
    }
    return { requestId: "test", error: null, agentId: "agent" };
  });
  mount();
  flushSync(() =>
    root?.render(
      <WorkbenchInbox
        serverId="host"
        accountId="account"
        config={{ accountId: "account", enabled: true }}
        messages={[target]}
        conversations={[
          { accountId: "account", chatId: "chat", chatType: "group", name: "项目群" },
        ]}
        request={request}
        onRefresh={vi.fn()}
        onOpenAgent={vi.fn()}
      />,
    ),
  );
  await page.getByTestId("workbench-message-m10").click();
  await expect.element(page.getByTestId("workbench-source-m39")).toBeVisible();
  await expect.element(page.getByTestId("workbench-source-m0")).toBeVisible();
  await expect
    .poll(
      () =>
        (document.querySelector('[data-testid="workbench-source-scroll"]') as HTMLElement | null)
          ?.scrollTop ?? 0,
    )
    .toBeGreaterThan(0);
  await expect
    .poll(() => {
      const scroll = document.querySelector('[data-testid="workbench-source-scroll"]');
      const targetElement = document.querySelector('[data-testid="workbench-source-m10"]');
      if (!scroll || !targetElement) return false;
      const viewport = scroll.getBoundingClientRect();
      const rect = targetElement.getBoundingClientRect();
      return rect.top >= viewport.top - 1 && rect.bottom <= viewport.bottom + 1;
    })
    .toBe(true);
});

test("联系人导航按关注、仅联系人和拉黑分组，可关注、拉黑和查看事项", async () => {
  await page.viewport(1500, 950);
  mount();
  const contacts: LarkWorkbenchContact[] = [
    {
      accountId: "account",
      kind: "person",
      id: "p1",
      name: "张三",
      followed: true,
      blocked: false,
    },
    {
      accountId: "account",
      kind: "person",
      id: "p2",
      name: "李四",
      followed: false,
      blocked: false,
    },
    {
      accountId: "account",
      kind: "group",
      id: "g1",
      name: "项目群",
      chatId: "g1",
      followed: true,
      blocked: false,
    },
    {
      accountId: "account",
      kind: "group",
      id: "g2",
      name: "通知群",
      chatId: "g2",
      followed: false,
      blocked: false,
    },
    {
      accountId: "account",
      kind: "bot",
      id: "b1",
      name: "机器人甲",
      chatId: "dm-b1",
      followed: false,
      blocked: false,
    },
    {
      accountId: "account",
      kind: "group",
      id: "g3",
      name: "已拉黑群",
      chatId: "g3",
      followed: false,
      blocked: true,
    },
  ];
  flushSync(() =>
    root?.render(
      <WorkbenchInbox
        serverId="host"
        accountId="account"
        config={{
          accountId: "account",
          enabled: true,
          watchedUserIds: ["p1"],
          watchedChatIds: ["g1"],
        }}
        messages={[
          message,
          {
            ...message,
            id: "person-message",
            messageId: "person-message",
            chatId: "dm-p2",
            chatType: "private",
            senderId: "p2",
            senderName: "李四",
            content: "李四的消息",
          },
        ]}
        conversations={[
          { accountId: "account", chatId: "chat", chatType: "group", name: "项目群" },
          {
            accountId: "account",
            chatId: "dm-p2",
            chatType: "private",
            name: "李四",
            counterpartId: "p2",
          },
        ]}
        contacts={contacts}
        request={request}
        onRefresh={vi.fn()}
        onOpenAgent={vi.fn()}
      />,
    ),
  );
  await page.getByTestId("workbench-nav-contacts").click();
  await expect.element(page.getByTestId("workbench-contacts")).toBeVisible();
  await expect.element(page.getByTestId("workbench-contacts-followed")).toHaveTextContent("张三");
  await expect.element(page.getByTestId("workbench-contacts-contact")).toHaveTextContent("李四");
  await expect
    .element(page.getByTestId("workbench-contacts-blocked"))
    .toHaveTextContent("已拉黑群");
  await page.getByRole("button", { name: "关注 李四", exact: true }).click();
  expect(request).toHaveBeenCalledWith({
    op: "configure",
    accountId: "account",
    config: expect.objectContaining({ watchedUserIds: ["p1", "p2"] }),
  });
  await page.getByRole("button", { name: "拉黑 机器人甲", exact: true }).click();
  expect(request).toHaveBeenCalledWith({
    op: "configure",
    accountId: "account",
    config: expect.objectContaining({ blockedBotIds: ["b1"] }),
  });
  await page.getByRole("button", { name: "取消拉黑 已拉黑群", exact: true }).click();
  expect(request).toHaveBeenCalledWith({
    op: "configure",
    accountId: "account",
    config: expect.objectContaining({ blockedChatIds: [] }),
  });
  await page.getByRole("button", { name: "查看 李四 的事项", exact: true }).click();
  await expect.element(page.getByTestId("workbench-contacts")).not.toBeInTheDocument();
  await expect.element(page.getByTestId("workbench-message-person-message")).toBeVisible();
  await expect.element(page.getByTestId("workbench-message-one")).not.toBeInTheDocument();
  await expect.element(page.getByTestId("workbench-contact-filter")).toBeVisible();
  await page.getByRole("button", { name: "查看全部", exact: true }).click();
  await expect.element(page.getByTestId("workbench-message-one")).toBeVisible();
  await expect.element(page.getByTestId("workbench-contact-filter")).not.toBeInTheDocument();
  await page.getByTestId("workbench-nav-contacts").click();
  await page.getByRole("button", { name: "添加联系人", exact: true }).click();
  await expect.element(page.getByTestId("workbench-contacts-add")).toBeVisible();
  await page.getByRole("button", { name: "添加 项目群", exact: true }).click();
  expect(request).toHaveBeenCalledWith({
    op: "configure",
    accountId: "account",
    config: expect.objectContaining({ contactChatIds: ["chat"] }),
  });
  await page.getByRole("button", { name: "移除联系人 李四", exact: true }).click();
  expect(request).toHaveBeenCalledWith({
    op: "configure",
    accountId: "account",
    config: expect.objectContaining({ contactUserIds: [], watchedUserIds: ["p1"] }),
  });
});
test("AI 助理默认自动整理且不提供手动开关或整理按钮", async () => {
  await page.viewport(1500, 950);
  mountWorkbench({
    assistantStatus: {
      enabled: true,
      organizing: true,
    },
  });
  await page.getByTestId("workbench-nav-assistant").click();
  await expect.element(page.getByTestId("workbench-assistant")).toBeVisible();
  await expect.element(page.getByTestId("workbench-assistant")).toHaveTextContent("整理中…");
  expect(page.getByRole("button", { name: "整理消息为事项", exact: true }).elements()).toEqual([]);
  expect(page.getByText("尚未开启 AI 助理", { exact: false }).elements()).toEqual([]);
});
test("事项看板支持用统一 AI 指令批量委派所选事项并按输入发送", async () => {
  await page.viewport(1500, 950);
  mountWorkbench({
    config: { defaultProjectId: "project-a" },
    matters: [matterFixture()],
    messages: [],
    conversations: [],
  });
  request.mockImplementation(async (action) => {
    if (action.op === "handle_matter")
      return {
        requestId: "test",
        error: null,
        agentId: "agent-batch",
        handoff: {
          matterId: action.matterId,
          chatId: "chat",
          agentId: "agent-batch",
          text: "批量结果",
          sendMode: "review",
          clientRequestId: "handoff-batch",
          status: "ready" as const,
        },
      };
    return { requestId: "test", error: null, agentId: "agent" };
  });
  await page.getByRole("button", { name: "事项看板", exact: true }).click();
  await expect.element(page.getByTestId("workbench-board-toolbar")).toBeVisible();
  await page.getByRole("checkbox", { name: "选择事项 matter-one", exact: true }).click();
  await page.getByRole("textbox", { name: "看板 AI 指令" }).fill("先确认时间再回复");
  await page.getByRole("button", { name: "委派所选事项给 AI", exact: true }).click();
  expect(request).toHaveBeenCalledWith({
    op: "handle_matter",
    accountId: "account",
    matterId: "matter-one",
    prompt: "先确认时间再回复",
    sendMode: "review",
    detach: true,
  });
  await expect.element(page.getByText("批量结果", { exact: true })).toBeVisible();
});

test("关注联系人的事项和消息固定在列表上方且不重复展示", async () => {
  await page.viewport(1500, 950);
  mount();
  const followed: LarkWorkbenchMatter = {
    id: "followed-matter",
    accountId: "account",
    accountVersion: 1,
    chatId: "chat",
    chatType: "group",
    chatName: "项目群",
    categories: ["watched_group"],
    messageIds: ["one"],
    messageCount: 1,
    senderIds: ["person"],
    preview: "关注事项内容",
    firstMessageAt: 1,
    lastMessageAt: 2,
    completed: false,
    summary: "",
    summaryStatus: "pending",
    summarySourceMessageIds: [],
    summaryRevision: 0,
    subMatters: [],
  };
  const other: LarkWorkbenchMatter = {
    ...followed,
    id: "other-matter",
    chatId: "other",
    chatName: "其他群",
    categories: ["mention"],
    preview: "其他事项内容",
  };
  flushSync(() =>
    root?.render(
      <WorkbenchInbox
        serverId="host"
        accountId="account"
        config={{ accountId: "account", enabled: true }}
        messages={[]}
        matters={[followed, other]}
        followedMatters={[followed]}
        conversations={[
          { accountId: "account", chatId: "chat", chatType: "group", name: "项目群" },
          { accountId: "account", chatId: "other", chatType: "group", name: "其他群" },
        ]}
        request={request}
        onRefresh={vi.fn()}
        onOpenAgent={vi.fn()}
      />,
    ),
  );
  await expect
    .element(page.getByTestId("workbench-followed-matters"))
    .toHaveTextContent("关注事项内容");
  await expect.element(page.getByTestId("workbench-followed-matter-followed-matter")).toBeVisible();
  await expect.element(page.getByTestId("workbench-matter-other-matter")).toBeVisible();
  await expect
    .element(page.getByTestId("workbench-matter-followed-matter"))
    .not.toBeInTheDocument();
});

test("关注联系人的消息固定在消息列表上方", async () => {
  await page.viewport(1500, 950);
  mount();
  const followedMessage = { ...message, id: "followed-message", content: "关注消息内容" };
  const otherMessage = {
    ...message,
    id: "other-message",
    messageId: "other-message",
    chatId: "other",
    chatName: "其他群",
    content: "其他消息内容",
  };
  flushSync(() =>
    root?.render(
      <WorkbenchInbox
        serverId="host"
        accountId="account"
        config={{ accountId: "account", enabled: true }}
        messages={[followedMessage, otherMessage]}
        followedMessages={[followedMessage]}
        conversations={[
          { accountId: "account", chatId: "chat", chatType: "group", name: "项目群" },
          { accountId: "account", chatId: "other", chatType: "group", name: "其他群" },
        ]}
        request={request}
        onRefresh={vi.fn()}
        onOpenAgent={vi.fn()}
      />,
    ),
  );
  await page.getByTestId("workbench-nav-messages").click();
  await expect
    .element(page.getByTestId("workbench-followed-messages"))
    .toHaveTextContent("关注消息内容");
  await expect
    .element(page.getByTestId("workbench-followed-message-followed-message"))
    .toBeVisible();
  await expect.element(page.getByTestId("workbench-message-other-message")).toBeVisible();
  await expect
    .element(page.getByTestId("workbench-message-followed-message"))
    .not.toBeInTheDocument();
});

test("关注项仅展示最多四个字，消息头部默认单行且搜索排序可折叠", async () => {
  await page.viewport(1500, 950);
  mount();
  flushSync(() =>
    root?.render(
      <WorkbenchInbox
        serverId="host"
        accountId="account"
        config={{ accountId: "account", enabled: true, watchedChatIds: ["chat"] }}
        messages={[message]}
        conversations={[
          { accountId: "account", chatId: "chat", chatType: "group", name: "很长很长的群聊名称" },
        ]}
        request={request}
        onRefresh={vi.fn()}
        onOpenAgent={vi.fn()}
      />,
    ),
  );
  await expect.element(page.getByText("很长很长", { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("textbox", { name: "搜索事项和消息" }))
    .not.toBeInTheDocument();
  await page.getByTestId("workbench-message-one").click();
  await expect
    .element(page.getByRole("button", { name: "展开消息信息", exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByText("阅读、回复与 AI 处理不会自动完成事项。", { exact: true }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "展开消息信息", exact: true }).click();
  await expect
    .element(page.getByText("阅读、回复与 AI 处理不会自动完成事项。", { exact: true }))
    .toBeVisible();
  await page.getByRole("button", { name: "展开搜索与排序", exact: true }).click();
  await expect.element(page.getByRole("textbox", { name: "搜索事项和消息" })).toBeVisible();
});

test("事项与子事项在右侧，头像行提供关注与替身快捷操作", async () => {
  await page.viewport(1500, 950);
  mountWorkbench({
    config: { watchedChatIds: ["chat"], watchedUserIds: [] },
    modes: [{ id: "mode-1", name: "客服替身" }],
    matters: [matterFixture()],
    messages: [linkedTarget, linkedReply],
  });
  await page.getByTestId("workbench-matter-matter-one").click();
  await expect.element(page.getByText("原始飞书消息", { exact: true })).toBeVisible();
  const sourcePanel = document.querySelector('[data-testid="workbench-source-panel"]')!;
  const aiPanel = document.querySelector('[data-testid="workbench-ai-panel"]')!;
  expect(sourcePanel.textContent).not.toContain("事项总结");
  expect(aiPanel.textContent).toContain("事项总结");
  expect(aiPanel.textContent).toContain("子事项 · 1");
  expect(aiPanel.textContent).toContain("确认会议时间并周五前回复");
  await page.getByRole("button", { name: "设置替身", exact: true }).click();
  expect(request).toHaveBeenCalledWith({
    op: "conversation",
    accountId: "account",
    chatId: "chat",
    settings: expect.objectContaining({
      substituteModeId: "mode-1",
      substitute: expect.objectContaining({ enabled: true }),
    }),
  });
  await page.getByRole("button", { name: "取消关注群聊", exact: true }).click();
  expect(request).toHaveBeenCalledWith(
    expect.objectContaining({
      op: "configure",
      config: expect.objectContaining({ excludedWatchedChatIds: expect.arrayContaining(["chat"]) }),
    }),
  );
  await page.getByRole("button", { name: "关注用户", exact: true }).click();
  expect(request).toHaveBeenCalledWith(
    expect.objectContaining({
      op: "configure",
      config: expect.objectContaining({ watchedUserIds: expect.arrayContaining(["person"]) }),
    }),
  );
});

test("AI 对话内可指派处理并审核或直接发送", async () => {
  await page.viewport(1500, 950);
  const onOpenAgent = vi.fn();
  mountWorkbench({
    config: { defaultProjectId: "project-a" },
    matters: [matterFixture()],
    messages: [linkedTarget, linkedReply],
    onOpenAgent,
    renderAgentOutput: (agentId) => (
      <div data-testid="workbench-handoff-output">会话输出：{agentId}</div>
    ),
  });
  request.mockImplementation(async (action) => {
    if (action.op === "handle_matter")
      return {
        requestId: "test",
        error: null,
        agentId: action.sendMode === "auto" ? "agent-auto" : "agent-review",
        handoff: {
          matterId: action.matterId,
          chatId: "chat",
          agentId: action.sendMode === "auto" ? "agent-auto" : "agent-review",
          text: action.sendMode === "auto" ? "直接处理结果" : "待审核处理结果",
          sendMode: action.sendMode,
          clientRequestId: action.sendMode === "auto" ? "handoff-auto" : "handoff-review",
        },
        ...(action.sendMode === "auto"
          ? {
              receipt: {
                accountId: "account",
                chatId: "chat",
                clientRequestId: "handoff-auto",
                state: "sent" as const,
                messageId: "sent-auto",
              },
            }
          : {}),
      };
    if (action.op === "send")
      return {
        requestId: "test",
        error: null,
        receipt: {
          accountId: action.accountId,
          chatId: action.chatId,
          threadId: action.threadId,
          clientRequestId: action.clientRequestId,
          state: "sent" as const,
          messageId: "sent-review",
        },
      };
    return { requestId: "test", error: null };
  });
  await page.getByTestId("workbench-matter-matter-one").click();
  await expect.element(page.getByTestId("workbench-handoff")).toHaveTextContent("指派 AI 处理");
  await page.getByRole("button", { name: "指派 AI 处理", exact: true }).click();
  expect(request).toHaveBeenCalledWith({
    op: "handle_matter",
    accountId: "account",
    matterId: "matter-one",
    sendMode: "review",
    detach: true,
  });
  await expect
    .element(page.getByRole("textbox", { name: "AI 处理结果" }))
    .toHaveValue("待审核处理结果");
  await expect
    .element(page.getByTestId("workbench-handoff-output"))
    .toHaveTextContent("会话输出：agent-review");
  await page.getByRole("button", { name: "打开 AI 会话", exact: true }).click();
  expect(onOpenAgent).toHaveBeenCalledWith("agent-review");
  await page.getByRole("textbox", { name: "AI 处理结果" }).fill("审核修改结果");
  await page.getByRole("button", { name: "审核并发送给用户", exact: true }).click();
  expect(request).toHaveBeenCalledWith({
    op: "send",
    accountId: "account",
    chatId: "chat",
    threadId: undefined,
    text: "审核修改结果",
    clientRequestId: "handoff-review",
  });
  await expect.element(page.getByText("已发送给用户", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "直接发送", exact: true }).click();
  await page.getByRole("button", { name: "指派 AI 处理", exact: true }).click();
  expect(request).toHaveBeenCalledWith({
    op: "handle_matter",
    accountId: "account",
    matterId: "matter-one",
    sendMode: "auto",
    detach: true,
  });
  await expect.element(page.getByText("直接处理结果", { exact: true })).toBeVisible();
  await expect.element(page.getByText("已发送给用户", { exact: true })).toBeVisible();
  await expect
    .element(page.getByTestId("workbench-handoff-output"))
    .toHaveTextContent("会话输出：agent-auto");
});

test("委派 AI 处理先展示会话入口并轮询展示处理结果", async () => {
  await page.viewport(1500, 950);
  const onOpenAgent = vi.fn();
  mountWorkbench({
    config: { defaultProjectId: "project-a" },
    matters: [matterFixture()],
    messages: [linkedTarget, linkedReply],
    onOpenAgent,
    renderAgentOutput: (agentId) => (
      <div data-testid="workbench-handoff-output">会话输出：{agentId}</div>
    ),
  });
  request.mockImplementation(async (action) => {
    if (action.op === "handle_matter")
      return {
        requestId: "test",
        error: null,
        agentId: "agent-running",
        handoff: {
          matterId: action.matterId,
          chatId: "chat",
          agentId: "agent-running",
          text: "",
          sendMode: "review",
          clientRequestId: "handoff-running",
          status: "running" as const,
        },
      };
    if (action.op === "handoff")
      return {
        requestId: "test",
        error: null,
        agentId: "agent-running",
        handoff: {
          matterId: action.matterId,
          chatId: "chat",
          agentId: "agent-running",
          text: "异步处理结果",
          sendMode: "review",
          clientRequestId: "handoff-running",
          status: "ready" as const,
        },
      };
    return { requestId: "test", error: null };
  });
  await page.getByTestId("workbench-matter-matter-one").click();
  await page.getByRole("button", { name: "指派 AI 处理", exact: true }).click();
  await expect
    .element(page.getByText("AI 正在处理，可打开 AI 会话查看实时进度。", { exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByTestId("workbench-handoff-output"))
    .toHaveTextContent("会话输出：agent-running");
  await page.getByRole("button", { name: "打开 AI 会话", exact: true }).click();
  expect(onOpenAgent).toHaveBeenCalledWith("agent-running");
  await expect
    .poll(() => {
      const field = document.querySelector('[aria-label="AI 处理结果"]');
      return field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
        ? field.value
        : null;
    })
    .toBe("异步处理结果");
  expect(request).toHaveBeenCalledWith({
    op: "handoff",
    accountId: "account",
    matterId: "matter-one",
  });
});

test("委派后发送 AI 指令继续同一处理会话", async () => {
  await page.viewport(1500, 950);
  const onOpenAgent = vi.fn();
  mountWorkbench({
    config: { defaultProjectId: "project-a" },
    matters: [matterFixture()],
    messages: [linkedTarget, linkedReply],
    onOpenAgent,
    renderAgentOutput: (agentId) => (
      <div data-testid="workbench-handoff-output">会话输出：{agentId}</div>
    ),
  });
  request.mockImplementation(async (action) => {
    if (action.op === "handle_matter")
      return {
        requestId: "test",
        error: null,
        agentId: "agent-review",
        handoff: {
          matterId: action.matterId,
          chatId: "chat",
          threadId: "thread-9",
          agentId: "agent-review",
          text: "需要确认会议时间",
          sendMode: "review",
          clientRequestId: "handoff-review",
          status: "ready" as const,
        },
      };
    if (action.op === "ai")
      return { requestId: "test", error: null, agentId: action.agentId ?? "agent-other" };
    return { requestId: "test", error: null };
  });
  await page.getByTestId("workbench-matter-matter-one").click();
  await page.getByRole("button", { name: "指派 AI 处理", exact: true }).click();
  await expect.element(page.getByTestId("workbench-handoff")).toHaveTextContent("需要确认会议时间");
  await page.getByRole("textbox", { name: "AI 指令" }).fill("确认周五可以");
  await page.getByRole("button", { name: "发送 AI 指令", exact: true }).click();
  expect(request).toHaveBeenCalledWith({
    op: "ai",
    accountId: "account",
    chatId: "chat",
    matterId: "matter-one",
    threadId: "thread-9",
    kind: "reply",
    prompt: "确认周五可以",
    agentId: "agent-review",
  });
  await expect
    .element(
      page.getByText("已继续在事项 AI 处理会话中运行，可在下方查看会话输出。", { exact: true }),
    )
    .toBeVisible();
  expect(document.querySelectorAll('[data-testid="workbench-handoff-output"]').length).toBe(1);
  await expect
    .element(page.getByTestId("workbench-handoff-output"))
    .toHaveTextContent("会话输出：agent-review");
});

test("AI 面板移除总结当前话题按钮，结果按事项持久保留且支持多子事项勾选委派", async () => {
  await page.viewport(1500, 950);
  clipboard.copied.length = 0;
  const multiSubMatters = matterFixture({
    subMatters: [
      {
        id: "sub-one",
        title: "确认会议时间",
        summary: "周五前回复",
        status: "open",
        messageIds: ["source-one"],
        updatedAt: "2026-12-19T02:00:00.000Z",
      },
      {
        id: "sub-two",
        title: "补充参会人",
        summary: "抄送负责人",
        status: "open",
        messageIds: ["source-two"],
        updatedAt: "2026-12-19T02:00:00.000Z",
      },
    ],
  });
  const otherMatter = matterFixture({
    id: "matter-two",
    chatId: "chat-two",
    chatName: "其他群",
    messageIds: ["source-three"],
    messageCount: 1,
    subMatters: [],
  });
  mountWorkbench({
    config: { defaultProjectId: "project-a" },
    matters: [multiSubMatters, otherMatter],
    messages: [
      linkedTarget,
      linkedReply,
      {
        ...linkedTarget,
        id: "source-three-id",
        messageId: "source-three",
        chatId: "chat-two",
        chatName: "其他群",
      },
    ],
  });
  request.mockImplementation(async (action) => {
    if (action.op === "ai")
      return {
        requestId: "test",
        error: null,
        agentId: "actual-agent",
        summary: "事项 AI 结果",
        sourceScope: { accountId: "account", chatId: "chat", messageIds: ["source-one"] },
      };
    if (action.op === "handle_matter")
      return {
        requestId: "test",
        error: null,
        handoff: {
          matterId: action.matterId,
          chatId: "chat",
          text: "子事项处理结果",
          sendMode: action.sendMode,
          clientRequestId: "handoff-sub",
        },
      };
    return { requestId: "test", error: null };
  });
  await page.getByTestId("workbench-matter-matter-one").click();
  await expect.element(page.getByText("AI 对话", { exact: true })).toBeVisible();
  expect(page.getByRole("button", { name: "总结当前话题", exact: true }).elements()).toHaveLength(
    0,
  );
  await page.getByRole("textbox", { name: "AI 指令" }).fill("分析会议安排");
  await page.getByRole("button", { name: "发送 AI 指令", exact: true }).click();
  await expect.element(page.getByText("事项 AI 结果", { exact: true })).toBeVisible();
  await page.getByTestId("workbench-matter-matter-two").click();
  await page.getByTestId("workbench-matter-matter-one").click();
  await expect.element(page.getByText("事项 AI 结果", { exact: true })).toBeVisible();
  await page.getByRole("checkbox", { name: "选择子事项 确认会议时间", exact: true }).click();
  await page.getByRole("checkbox", { name: "选择子事项 补充参会人", exact: true }).click();
  await expect
    .element(page.getByTestId("workbench-handoff"))
    .toHaveTextContent("将已选 2 个子事项交给 AI 处理");
  await page.getByRole("button", { name: "指派 AI 处理", exact: true }).click();
  expect(request).toHaveBeenCalledWith({
    op: "handle_matter",
    accountId: "account",
    matterId: "matter-one",
    subMatterIds: ["sub-one", "sub-two"],
    sendMode: "review",
    detach: true,
  });
  await expect.element(page.getByText("子事项处理结果", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "复制群名", exact: true }).click();
  expect(clipboard.copied).toEqual(["项目群"]);
  await expect.element(page.getByRole("button", { name: "已复制群名", exact: true })).toBeVisible();
  expect(page.getByRole("button", { name: "@小王", exact: true }).elements()).toHaveLength(0);
  await expect.element(page.getByRole("textbox", { name: "@用户 ID" })).toBeVisible();
});

test("事项看板仅展示 AI 已总结事项并支持完成与委派处理", async () => {
  await page.viewport(1500, 950);
  const onQueryChange = vi.fn();
  const onOpenAgent = vi.fn();
  const pending = matterFixture({
    id: "matter-pending",
    chatId: "chat-pending",
    chatName: "未总结群",
    summary: "",
    summaryStatus: "pending",
    subMatters: [],
  });
  mountWorkbench({
    config: { defaultProjectId: "project-a" },
    matters: [matterFixture(), pending],
    messages: [],
    conversations: [],
    counts: {
      all: 2,
      messages: 0,
      private: 0,
      bot_private: 0,
      mention: 1,
      meeting: 0,
      watched_group: 1,
      watched_user: 0,
      completed: 0,
      summarized: 1,
    },
    onQueryChange,
    onOpenAgent,
  });
  request.mockImplementation(async (action) => {
    if (action.op === "handle_matter")
      return {
        requestId: "test",
        error: null,
        agentId: "agent-board",
        handoff: {
          matterId: action.matterId,
          chatId: "chat",
          agentId: "agent-board",
          text: "看板处理结果",
          sendMode: "auto",
          clientRequestId: "handoff-board",
        },
        receipt: {
          accountId: "account",
          chatId: "chat",
          clientRequestId: "handoff-board",
          state: "sent" as const,
          messageId: "sent-board",
        },
      };
    return { requestId: "test", error: null };
  });
  await page.getByRole("button", { name: "事项看板", exact: true }).click();
  await expect
    .poll(() => onQueryChange.mock.calls.at(-1)?.[0])
    .toEqual({ filter: "all", completed: false, search: undefined, summarized: true });
  await expect.element(page.getByTestId("workbench-matter-matter-one")).toBeVisible();
  expect(document.querySelector('[data-testid="workbench-matter-matter-pending"]')).toBeNull();
  expect(page.getByTestId("workbench-nav-board").element().textContent).toContain("1");
  await page.getByRole("button", { name: "直接发送", exact: true }).click();
  await page.getByRole("button", { name: "委派 AI 处理", exact: true }).click();
  expect(request).toHaveBeenCalledWith({
    op: "handle_matter",
    accountId: "account",
    matterId: "matter-one",
    sendMode: "auto",
    detach: true,
  });
  await expect.element(page.getByText("AI 处理结果已发送给用户", { exact: true })).toBeVisible();
  await expect.element(page.getByText("看板处理结果", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "打开 AI 会话", exact: true }).click();
  expect(onOpenAgent).toHaveBeenCalledWith("agent-board");
  await page.getByRole("button", { name: "标记已完成", exact: true }).click();
  expect(request).toHaveBeenCalledWith({
    op: "complete_matter",
    accountId: "account",
    matterIds: ["matter-one"],
    completed: true,
  });
});

test("会议事项按即将开始与已完成分组展示准备信息、无事项和纪要入口", async () => {
  await page.viewport(1500, 950);
  const upcoming = {
    id: "meeting-upcoming",
    accountId: "account",
    accountVersion: 1,
    meetingId: "future-1",
    title: "需求评审",
    startTime: Date.now() + 3600_000,
    endTime: Date.now() + 7200_000,
    status: "upcoming" as const,
    hasMinutes: false,
    chatId: "chat",
    chatName: "项目群",
    matterId: "matter-one",
    messageIds: ["source-one"],
    lastMessageAt: Date.now(),
    summary: "需要提前准备评审材料",
    summaryStatus: "ready" as const,
    subMatters: [
      {
        id: "sub-prep",
        title: "准备需求文档",
        summary: "评审前发到群里",
        status: "open" as const,
        messageIds: ["source-one"],
        updatedAt: "2026-12-19T02:00:00.000Z",
      },
    ],
    noMatters: false,
    completed: false,
    completedAt: null,
    autoCompleted: false,
  };
  const completed = {
    ...upcoming,
    id: "meeting-completed",
    meetingId: "done-1",
    title: "周会",
    startTime: Date.now() - 7200_000,
    endTime: Date.now() - 3600_000,
    status: "completed" as const,
    hasMinutes: true,
    url: "https://foo.feishu.cn/minutes/abc",
    minutesUrl: "https://foo.feishu.cn/minutes/abc",
    matterId: "matter-two",
    summary: "暂无待办",
    subMatters: [],
    noMatters: true,
    completed: false,
  };
  mount();
  flushSync(() =>
    root?.render(
      <WorkbenchInbox
        serverId="host"
        accountId="account"
        config={{ accountId: "account", enabled: true }}
        messages={[]}
        meetings={[upcoming, completed]}
        conversations={[
          { accountId: "account", chatId: "chat", chatType: "group", name: "项目群" },
        ]}
        request={request}
        onRefresh={vi.fn()}
        onOpenAgent={vi.fn()}
      />,
    ),
  );
  await page.getByRole("button", { name: "会议事项", exact: true }).click();
  await expect.element(page.getByText("即将开始的会议 · 1", { exact: true })).toBeVisible();
  await expect.element(page.getByText("已完成的会议 · 1", { exact: true })).toBeVisible();
  await expect
    .element(page.getByTestId("workbench-meeting-meeting-upcoming"))
    .toHaveTextContent("需求评审");
  await expect
    .element(page.getByTestId("workbench-meeting-meeting-upcoming"))
    .toHaveTextContent("准备需求文档");
  await expect
    .element(page.getByTestId("workbench-meeting-no-matters-meeting-completed"))
    .toHaveTextContent("无事项");
  await expect
    .element(page.getByTestId("workbench-meeting-meeting-completed"))
    .toHaveTextContent("申请会议纪要权限");
  await page
    .getByTestId("workbench-meeting-meeting-completed")
    .getByRole("button", { name: "申请会议纪要权限", exact: true })
    .click();
  expect(opened.urls).toEqual(["https://foo.feishu.cn/minutes/abc"]);
  await page
    .getByTestId("workbench-meeting-meeting-completed")
    .getByRole("button", { name: "标记已完成", exact: true })
    .click();
  expect(request).toHaveBeenCalledWith({
    op: "complete_meeting",
    accountId: "account",
    meetingIds: ["meeting-completed"],
    completed: true,
  });
});
