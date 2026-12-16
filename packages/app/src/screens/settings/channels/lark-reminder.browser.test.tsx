import React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { page } from "vitest/browser";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type {
  LarkChannelBotStatus,
  LarkDirectoryChat,
  LarkReminder,
} from "@getpaseo/protocol/messages";
import type {
  LarkUserIdentityAction,
  LarkUserIdentityResponse,
} from "@getpaseo/protocol/channel/lark/user-identity";
import { LarkReminderEditor, LarkReminderSection } from "./lark-reminder-section";

const state = vi.hoisted(() => ({
  supported: true,
  create: vi.fn(),
  update: vi.fn(),
  saved: vi.fn(),
  request: vi.fn(),
  resolveUsers: vi.fn(),
  resolveChats: vi.fn(),
  reminders: [] as LarkReminder[],
  accounts: [
    {
      id: "account",
      userId: "999",
      name: "个人账号",
      region: "feishu",
      version: 1,
      state: "connected",
      error: null,
      updatedAt: "",
    },
  ],
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_id: string, feature: string) =>
    feature !== "larkReminderIdentities" || state.supported,
  useHostFeatureMap: () => new Map(),
  useHostFeatureAvailability: () => true,
  hostSupportsFeature: () => true,
  selectHostFeature: () => true,
}));
vi.mock("./use-lark-reminders", () => ({
  useLarkReminders: () => ({
    create: state.create,
    update: state.update,
    reminders: state.reminders,
    isMutating: false,
    error: null,
  }),
}));
vi.mock("./use-lark-user-identity", () => ({
  useLarkUserIdentity: () => ({
    accounts: state.accounts,
    connected: true,
    request: state.request,
    error: null,
  }),
}));
vi.mock("@/plugins/text-assist", () => ({ HostTextAssistControl: () => null }));
vi.mock("./lark-user-oauth-error-action", () => ({ LarkUserOAuthErrorAction: () => null }));

const bot = {
  id: "bot",
  name: "提醒机器人",
  bot: { name: "提醒机器人" },
  enabled: true,
  appId: "cli_reminder",
} as LarkChannelBotStatus;
const directory = {
  chats: [
    {
      appId: "cli_reminder",
      chatId: "oc_group",
      groupId: "oc_group",
      name: "机器人群",
      updatedAt: "",
    },
  ],
  users: [
    {
      appId: "cli_reminder",
      openId: "ou_user",
      displayName: "机器人联系人",
      email: null,
      updatedAt: "",
    },
  ],
};
let root: Root | null = null;
let container: HTMLDivElement | null = null;
beforeEach(async () => {
  await i18n.changeLanguage("zh-CN");
  vi.clearAllMocks();
  state.supported = true;
  state.reminders = [];
  state.create.mockResolvedValue({});
  state.update.mockResolvedValue({});
  state.resolveChats.mockResolvedValue(directory.chats);
  state.request.mockImplementation(
    async (action: LarkUserIdentityAction): Promise<LarkUserIdentityResponse> => ({
      requestId: "request",
      accounts: [],
      modes: [],
      error: null,
      ...(action.op === "chats"
        ? {
            chats: [{ id: "100", name: "个人账号群", type: "group", memberCount: 3 }],
            chatQuery: { complete: true, missingTimeCount: 0 },
          }
        : { users: [{ id: "200", name: "用户甲" }] }),
    }),
  );
});
afterEach(() => {
  flushSync(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
});
function mount(bots: LarkChannelBotStatus[] = [], reminder?: LarkReminder) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() =>
    root?.render(
      <I18nextProvider i18n={i18n}>
        <LarkReminderEditor
          serverId="host"
          bots={bots}
          reminder={reminder}
          directory={directory}
          directorySupported
          resolveDirectoryUsers={state.resolveUsers}
          resolveDirectoryChats={state.resolveChats}
          onSaved={state.saved}
        />
      </I18nextProvider>,
    ),
  );
}
async function selectIdentity(name: string) {
  await page.getByRole("button", { name: /^发送身份 / }).click();
  await page.getByRole("button", { name, exact: true }).click();
}

test("无需机器人，使用真实表单及个人目录创建用户提醒", async () => {
  await page.viewport(390, 844);
  mount();
  await expect
    .element(page.getByRole("button", { name: "发送身份 (用户 · 个人账号)", exact: true }))
    .toBeVisible();
  await page.getByPlaceholder("输入群名称或群聊 ID").fill("个人账号群");
  await page.getByRole("button", { name: "查询群聊", exact: true }).click();
  await expect.element(page.getByText("个人账号群（100）", { exact: false }).first()).toBeVisible();
  await page.getByPlaceholder("user1@example.com, user2@example.com").fill("200");
  await page.getByRole("button", { name: "通过邮箱查询", exact: true }).click();
  await expect.element(page.getByText("用户甲（200）", { exact: true })).toBeVisible();
  await page.getByPlaceholder("请确认并回复本消息").fill("请确认");
  await page.getByRole("button", { name: "创建并开启", exact: true }).click();
  await expect
    .poll(() => state.create.mock.calls[0]?.[0])
    .toMatchObject({
      sender: { type: "user", accountId: "account" },
      botId: "",
      chatId: "100",
      targetOpenIds: ["200"],
    });
  expect(state.request).toHaveBeenCalledWith(
    expect.objectContaining({ op: "chats", accountId: "account" }),
  );
  expect(state.request).toHaveBeenCalledWith(
    expect.objectContaining({ op: "users", accountId: "account", userIds: ["200"] }),
  );
  expect(state.saved).toHaveBeenCalledTimes(1);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
});

test("切换后清空旧目录，迟到查询不污染个人身份，切回恢复机器人选择", async () => {
  let resolve!: (chats: LarkDirectoryChat[]) => void;
  state.resolveChats.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  mount([bot]);
  await page.getByPlaceholder("输入群名称或群聊 ID").fill("机器人群");
  await page.getByRole("button", { name: "查询群聊", exact: true }).click();
  await expect.poll(() => state.resolveChats.mock.calls.length).toBe(1);
  await selectIdentity("用户 · 个人账号");
  resolve(directory.chats);
  await expect.element(page.getByPlaceholder("输入群名称或群聊 ID")).toHaveValue("");
  await selectIdentity("机器人 · 提醒机器人");
  await expect
    .element(page.getByRole("button", { name: "发送身份 (机器人 · 提醒机器人)", exact: true }))
    .toBeVisible();
});

test("旧主机明确提示升级并阻止用户身份保存", async () => {
  state.supported = false;
  mount([], {
    id: "reminder",
    name: "提醒",
    sender: { type: "user", accountId: "account" },
    botId: "",
    chatId: "100",
    targetOpenIds: ["200"],
    message: "请确认",
    frequencySeconds: 60,
  } as LarkReminder);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect
    .element(page.getByText("当前主机不支持用户身份定时提醒，请升级 Paseo daemon", { exact: true }))
    .toBeVisible();
  expect(state.update).not.toHaveBeenCalled();
});

test("列表按当前个人账号解析群聊和联系人名称", async () => {
  state.reminders = [
    {
      id: "reminder",
      name: "提醒",
      sender: { type: "user", accountId: "account" },
      botId: "",
      chatId: "100",
      targetOpenIds: ["200"],
      frequencySeconds: 60,
      sendCount: 0,
      status: "active",
      message: "请确认",
      nextRunAt: null,
      lastSentAt: null,
      reply: null,
      lastError: null,
    } as LarkReminder,
  ];
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() =>
    root?.render(
      <I18nextProvider i18n={i18n}>
        <LarkReminderSection
          serverId="host"
          bots={[]}
          directory={directory}
          directorySupported
          resolveDirectoryUsers={state.resolveUsers}
          resolveDirectoryChats={state.resolveChats}
          onCreate={state.saved}
          onEdit={state.saved}
        />
      </I18nextProvider>,
    ),
  );
  await expect
    .element(page.getByText(/群 个人账号群（100） · 被提醒人 用户甲（200）.*用户 个人账号/))
    .toBeVisible();
});
