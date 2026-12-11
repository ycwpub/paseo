import { useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type {
  WecomManagedBot,
  WecomAutomationTask,
  WecomManagementOperation,
  WecomAutomationLog,
  WecomBotApplication,
} from "@getpaseo/protocol/messages";
import { WecomChannelSection } from "./wecom-channel-section";
import { ChannelTabs } from "./channel-tabs";
import type { LarkChannelDetailNavigation } from "./lark-channel-section";

const state = vi.hoisted(() => ({
  connected: true,
  generation: 1,
  bots: [] as WecomManagedBot[],
  tasks: [] as WecomAutomationTask[],
  logs: [] as WecomAutomationLog[],
  application: null as WecomBotApplication | null,
  client: { manageWecomChannel: vi.fn() },
  fail: false,
}));
vi.mock("@/runtime/host-features", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/runtime/host-features")>()),
  useHostFeature: () => true,
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ subscribeAll: () => () => {}, getSnapshot: () => null }),
  useHosts: () => [],
  isHostRuntimeDirectoryLoading: () => false,
  useHostRuntimeConnectionStatus: () => "online",
  useHostRuntimeLastError: () => null,
  useHostRuntimeClient: () => state.client,
  useHostRuntimeIsConnected: () => state.connected,
  useHostRuntimeSnapshot: () => ({ clientGeneration: state.generation, client: state.client }),
}));
vi.mock("@/hooks/use-projects", () => ({
  useProjects: () => ({
    projects: [
      {
        viewKey: "p",
        projectName: "隔离项目",
        projectCustomName: null,
        hosts: [
          { serverId: "host", projectId: "p", repoRoot: "/tmp/wecom-project", isOnline: true },
        ],
      },
    ],
    isLoading: false,
    hostErrors: [],
  }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({
    entries: [
      {
        provider: "codex",
        label: "Codex",
        enabled: true,
        models: [{ id: "m", label: "测试模型", thinkingOptions: [{ id: "high", label: "高" }] }],
        modes: [{ id: "safe", label: "需审批", description: "测试权限" }],
      },
    ],
    isLoading: false,
    error: null,
    supportsSnapshot: true,
  }),
}));
vi.mock("./lark-task-workspace-action", () => ({
  LarkTaskWorkspaceAction: ({ agentId }: { agentId: string }) => <span>关联会话：{agentId}</span>,
}));

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let queryClient: QueryClient;
let navigation: LarkChannelDetailNavigation | null = null;
const onNavigation = (next: LarkChannelDetailNavigation | null) => {
  navigation = next;
};
function mount(
  children: ReactNode = (
    <WecomChannelSection serverId="host" onDetailNavigationChange={onNavigation} />
  ),
) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() =>
    root?.render(<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>),
  );
}
function bot(key: string, name: string): WecomManagedBot {
  return {
    botKey: key,
    config: {
      botId: `${key}-id`,
      name,
      enabled: true,
      hasSecret: true,
      ownerUserId: "owner",
      allowedUsers: ["owner"],
      provider: "codex",
      model: "m",
      projectId: "p",
      cwd: "/tmp/wecom-project",
    },
    status: { state: "connected", message: "已连接", error: null, botId: `${key}-id` },
  };
}
function snapshot() {
  return {
    requestId: "test",
    error: null,
    bots: [...state.bots],
    tasks: [...state.tasks],
    logs: [...state.logs],
    application: state.application,
  };
}
function lastOperation(action: string) {
  return state.client.manageWecomChannel.mock.calls
    .map(([operation]) => operation)
    .toReversed()
    .find((operation) => operation.action === action);
}
beforeEach(() => {
  state.connected = true;
  state.fail = false;
  state.generation = 1;
  state.bots = [bot("a", "机器人甲"), bot("b", "机器人乙")];
  state.tasks = [];
  state.logs = [];
  state.application = null;
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  state.client.manageWecomChannel
    .mockReset()
    .mockImplementation(async (operation: WecomManagementOperation) => {
      if (state.fail && operation.action !== "list") return { ...snapshot(), error: "保存失败" };
      if (operation.action === "saveBot") {
        const index = state.bots.findIndex((entry) => entry.botKey === operation.botKey);
        if (index >= 0)
          state.bots[index] = {
            ...state.bots[index]!,
            config: { ...state.bots[index]!.config, ...operation.config },
          };
      }
      if (operation.action === "deleteBot")
        state.bots = state.bots.filter((entry) => entry.botKey !== operation.botKey);
      if (operation.action === "saveTask")
        state.tasks = [
          ...state.tasks.filter((entry) => entry.id !== operation.task.id),
          operation.task,
        ];
      if (operation.action === "deleteTask")
        state.tasks = state.tasks.filter((entry) => entry.id !== operation.taskId);
      if (operation.action === "apply")
        state.application = {
          id: `application-${operation.botKey ?? "new"}`,
          status: "waiting_scan",
          qrUrl: "https://work.weixin.qq.com/qr/test",
          expiresAt: Date.now() + 60000,
          pairingCode: null,
          botId: null,
          ownerUserId: null,
          saved: false,
          retryable: true,
          message: "等待扫码",
          error: null,
        };
      if (operation.action === "application" && operation.command === "cancel" && state.application)
        state.application = { ...state.application, status: "cancelled" };
      return snapshot();
    });
});
afterEach(() => {
  flushSync(() => root?.unmount());
  queryClient.clear();
  container?.remove();
  root = null;
  container = null;
  navigation = null;
});

test("lists independent bots and saves project, provider, model and permissions for target only", async () => {
  mount();
  const row = page.getByTestId("wecom-bot-a");
  await expect.element(page.getByText("机器人乙", { exact: true })).toBeVisible();
  await row.getByRole("button", { name: "编辑", exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: "Project (隔离项目)", exact: true }))
    .toBeVisible();
  await page.getByRole("button", { name: "权限级别 (默认)", exact: true }).click();
  await page.getByRole("button", { name: "需审批", exact: true }).click();
  await page.getByRole("textbox", { name: "本地备注", exact: true }).fill("机器人甲修改");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect.element(page.getByText("机器人甲修改", { exact: true })).toBeVisible();
  expect(lastOperation("saveBot")).toMatchObject({
    botKey: "a",
    config: {
      projectId: "p",
      provider: "codex",
      model: "m",
      modeId: "safe",
      name: "机器人甲修改",
      allowedUsers: ["owner"],
    },
  });
  expect(state.bots[1]?.config.name).toBe("机器人乙");
});

test("confirms local deletion and leaves the other bot", async () => {
  mount();
  const row = page.getByTestId("wecom-bot-a");
  await row.getByRole("button", { name: "删除", exact: true }).click();
  expect(lastOperation("deleteBot")).toBeUndefined();
  await expect
    .element(
      row.getByText("删除本地配置将断开此机器人并停止关联任务。企业微信平台机器人仍保留。", {
        exact: true,
      }),
    )
    .toBeVisible();
  await row.getByRole("button", { name: "确认删除", exact: true }).click();
  await expect.element(page.getByTestId("wecom-bot-a")).not.toBeInTheDocument();
  await expect.element(page.getByText("机器人乙", { exact: true })).toBeVisible();
});

test("keeps editor on failure and clears typed secret", async () => {
  mount();
  await page.getByTestId("wecom-bot-a").getByRole("button", { name: "编辑", exact: true }).click();
  await page.getByRole("textbox", { name: "本地备注", exact: true }).fill("失败仍保留");
  const secret = document.querySelector('input[aria-label="Secret"]') as HTMLInputElement;
  expect(secret).toBeTruthy();
  const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  inputSetter.call(secret, "private-test-secret");
  secret.dispatchEvent(new Event("input", { bubbles: true }));
  state.fail = true;
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect.element(page.getByText("保存失败", { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("textbox", { name: "本地备注", exact: true }))
    .toHaveValue("失败仍保留");
  expect((document.querySelector('input[aria-label="Secret"]') as HTMLInputElement).value).toBe("");
});

test.each(["proxy", "group"] as const)(
  "creates and edits %s task with rule tree and persists bot binding",
  async (kind) => {
    state.bots[0]!.config.modeId = "safe";
    mount();
    await page
      .getByRole("button", { name: kind === "proxy" ? "新增替身" : "新增群消息处理", exact: true })
      .click();
    await page.getByRole("textbox", { name: "任务名称", exact: true }).fill(`${kind}任务`);
    await page.getByRole("button", { name: "模型 (默认)", exact: true }).click();
    await page.getByRole("button", { name: "测试模型", exact: true }).click();
    await page.getByRole("button", { name: "权限级别 (默认)", exact: true }).click();
    await page.getByRole("button", { name: "需审批", exact: true }).click();
    const rules = page.getByText("白名单", { exact: true });
    await expect.element(rules).toBeVisible();
    await page.getByRole("button", { name: "添加条件", exact: true }).first().click();
    await expect.element(page.getByRole("button", { name: "折叠条件", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "折叠条件", exact: true }).click();
    await page.getByRole("button", { name: "展开条件", exact: true }).click();
    await page.getByRole("textbox", { name: "Python 脚本", exact: true }).fill("result = True");
    await page.getByRole("button", { name: "条件范围 (消息)", exact: true }).click();
    await page.getByRole("button", { name: "会话", exact: true }).click();
    await expect
      .element(page.getByRole("textbox", { name: "Python 脚本", exact: true }))
      .toHaveValue("result = False");
    await page.getByRole("button", { name: "条件类型 (Python 脚本)", exact: true }).click();
    await page.getByRole("button", { name: "群", exact: true }).click();
    await page.getByRole("textbox", { name: "群 ID", exact: true }).fill("wecom-group-id");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect.element(page.getByText(`${kind}任务`, { exact: true })).toBeVisible();
    expect(lastOperation("saveTask")).toMatchObject({
      task: {
        kind,
        botKey: "a",
        name: `${kind}任务`,
        model: "m",
        modeId: "safe",
        whitelist: {
          type: "leaf",
          scope: "conversation",
          rule: { type: "group", chatId: "wecom-group-id" },
        },
      },
    });
    const id = state.tasks[0]!.id;
    await page
      .getByTestId(`wecom-task-${id}`)
      .getByRole("button", { name: "编辑", exact: true })
      .click();
    await expect
      .element(page.getByRole("textbox", { name: "任务名称", exact: true }))
      .toHaveValue(`${kind}任务`);
    expect(navigation?.title).toBe(`编辑${kind === "proxy" ? "替身" : "群消息处理"}`);
  },
);

test("shows actual task logs and agent association", async () => {
  state.tasks = [
    { id: "task", botKey: "a", kind: "group", name: "群处理", enabled: true, prompt: "处理" },
  ];
  state.logs = [
    {
      id: "log",
      taskId: "task",
      botKey: "a",
      messageId: "msg",
      conversationId: "group",
      chatType: "group",
      userId: "owner",
      text: "真实回调消息",
      agentId: "agent",
      status: "completed",
      error: null,
      createdAt: 1,
      updatedAt: 2,
    },
  ];
  mount();
  await page.getByRole("button", { name: "任务记录", exact: true }).click();
  await expect.element(page.getByText("真实回调消息", { exact: true })).toBeVisible();
  await expect.element(page.getByText("关联会话：agent", { exact: true })).toBeVisible();
});

test("one-click application is independent from existing bots and offers continuation", async () => {
  state.bots[1]!.config.ownerUserId = undefined;
  mount();
  await page.getByRole("button", { name: "一键申请机器人", exact: true }).click();
  expect(lastOperation("apply")).toBeUndefined();
  await page.getByRole("button", { name: "Project (选择 Project)", exact: true }).click();
  await page.getByRole("button", { name: "隔离项目", exact: true }).click();
  await page.getByRole("button", { name: "Agent / Provider (选择 Agent)", exact: true }).click();
  await page.getByRole("button", { name: "Codex", exact: true }).click();
  await page.getByRole("button", { name: "权限级别 (默认)", exact: true }).click();
  await page.getByRole("button", { name: "需审批", exact: true }).click();
  await page.getByRole("button", { name: "获取授权二维码", exact: true }).click();
  await expect.element(page.getByText("等待扫码", { exact: true })).toBeVisible();
  expect(lastOperation("apply")).toMatchObject({
    action: "apply",
    options: { provider: "codex", projectId: "p", modeId: "safe" },
  });
  await page.getByRole("button", { name: "稍后续办", exact: true }).click();
  await expect.element(page.getByRole("button", { name: "续办申请", exact: true })).toBeVisible();
  expect(state.bots).toHaveLength(2);
  await page
    .getByTestId("wecom-bot-b")
    .getByRole("button", { name: "绑定本人身份", exact: true })
    .click();
  await page.getByRole("button", { name: "开始身份配对", exact: true }).click();
  await expect.element(page.getByText("等待扫码", { exact: true })).toBeVisible();
  expect(lastOperation("apply")).toMatchObject({ botKey: "b" });
  await page.getByRole("button", { name: "稍后续办", exact: true }).click();
  await page.getByRole("button", { name: "续办申请 · 机器人乙", exact: true }).click();
  await expect
    .element(page.getByRole("textbox", { name: "续办任务 ID", exact: true }))
    .toHaveValue("application-b");
});

test("returns immediately while an application status poll is pending", async () => {
  mount();
  await page.getByRole("button", { name: "一键申请机器人", exact: true }).click();
  const pending = new Promise<ReturnType<typeof snapshot>>(() => {});
  const original = state.client.manageWecomChannel.getMockImplementation()!;
  state.client.manageWecomChannel.mockImplementation((operation: WecomManagementOperation) =>
    operation.action === "application" && operation.command === "get"
      ? pending
      : original(operation),
  );
  await page.getByRole("textbox", { name: "续办任务 ID", exact: true }).fill("slow-poll");
  await page.getByRole("button", { name: "续办申请", exact: true }).click();
  await page.getByRole("button", { name: "取消并返回", exact: true }).click();
  await expect.element(page.getByText("机器人甲", { exact: true })).toBeVisible();
  await expect.element(page.getByTestId("wecom-onboarding")).not.toBeInTheDocument();
});

function TabsHarness() {
  const [tab, setTab] = useState<"lark" | "wecom">("lark");
  return (
    <>
      <ChannelTabs value={tab} onChange={setTab} />
      {tab === "lark" ? <div>飞书独立内容</div> : <WecomChannelSection serverId="host" />}
    </>
  );
}
test("switches tabs and renders WeChat list at narrow width without horizontal overflow", async () => {
  await page.viewport(390, 844);
  mount(<TabsHarness />);
  await expect.element(page.getByText("飞书独立内容", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "微信", exact: true }).click();
  await expect.element(page.getByText("机器人甲", { exact: true })).toBeVisible();
  await expect.element(page.getByText("飞书独立内容", { exact: true })).not.toBeInTheDocument();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  await page.screenshot({ path: "/private/tmp/wecom-management-narrow.png" });
  await page.getByRole("tab", { name: "飞书", exact: true }).click();
  await expect.element(page.getByText("飞书独立内容", { exact: true })).toBeVisible();
  await page.viewport(1280, 900);
});
