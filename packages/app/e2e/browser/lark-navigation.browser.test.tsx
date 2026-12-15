import React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { page } from "vitest/browser";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type {
  LarkChannelBotStatus,
  LarkGroupMessageProcessor,
  LarkGroupMessageProcessorTask,
  LarkSubstituteMode,
  LarkSubstituteTask,
} from "@getpaseo/protocol/messages";
import { LarkBotConsoleAction } from "@/screens/settings/channels/lark-bot-console-action";
import { LarkBotListRow } from "@/screens/settings/channels/lark-bot-list-row";
import { View } from "react-native";
import { settingsStyles } from "@/styles/settings";
import { LarkGroupMessageProcessorTaskListPage } from "@/screens/settings/channels/lark-group-message-processor-task-list-page";
import { LarkSubstituteTaskListPage } from "@/screens/settings/channels/lark-substitute-task-list-page";

const state = vi.hoisted(() => ({
  openExternalUrl: vi.fn(async (_url: string) => {}),
  workspaceNavigation: vi.fn(() => "/workspace"),
  hostNavigation: vi.fn(),
  groupTasks: [] as LarkGroupMessageProcessorTask[],
  retryGroupTasks: vi.fn(async (_ids: string[]) => [] as LarkGroupMessageProcessorTask[]),
  substituteTasks: [] as LarkSubstituteTask[],
  agents: new Map<string, { workspaceId: string }>(),
  agentDetails: new Map<string, { workspaceId: string }>(),
  prepare: vi.fn(async (_serverId: string, _agentId: string) => {}),
  fetch: vi.fn(
    async (_input: { agentId: string }) => null as { agent: { workspaceId: string } } | null,
  ),
}));

// Isolate external apps and host state; buttons, lists and navigateToAgent are real.
vi.mock("@/plugins/text-assist", () => ({ HostTextAssistControl: () => null }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: state.openExternalUrl }));
vi.mock("expo-router", () => ({
  router: { navigate: state.hostNavigation },
  useRouter: () => ({ push: state.hostNavigation }),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => null,
  useHostRuntimeIsConnected: () => false,
  getHostRuntimeStore: () => ({
    prepareAgentRoute: state.prepare,
    getClient: () => ({ fetchAgent: state.fetch }),
  }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: {
    getState: () => ({
      sessions: { "host-browser": { agents: state.agents, agentDetails: state.agentDetails } },
    }),
  },
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  navigateToWorkspace: state.workspaceNavigation,
}));
vi.mock("@/screens/settings/channels/use-lark-group-message-processor-tasks", () => ({
  useLarkGroupMessageProcessorTasks: () => ({
    tasks: state.groupTasks,
    isLoading: false,
    isMutating: false,
    isScanning: false,
    error: null,
    retryTasks: state.retryGroupTasks,
  }),
}));
vi.mock("@/screens/settings/channels/use-lark-substitute-tasks", () => ({
  useLarkSubstituteTasks: () => ({
    tasks: state.substituteTasks,
    isLoading: false,
    isMutating: false,
    isScanning: false,
    error: null,
    scanError: null,
  }),
}));
vi.mock("@/screens/settings/channels/lark-user-oauth-error-action", () => ({
  isLarkUserOAuthRequiredError: () => false,
  LarkUserOAuthErrorAction: () => null,
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: async () => false }));

const processor = {
  id: "processor-1",
  name: "群消息处理器",
  enabled: true,
  botId: "bot-1",
  realtime: { enabled: true, delaySeconds: 60 },
  scan: { enabled: true, intervalMinutes: 30, lookbackMinutes: 60, excludeRecentMinutes: 1 },
  context: { previousMessageCount: 0, followingMessageCount: 0 },
  replyPrompt: "处理消息",
  autoArchiveAgent: true,
  target: { kind: "workspace", cwd: null, workspaceId: "configured-workspace" },
  createdAt: "2026-12-06T00:00:00Z",
  updatedAt: "2026-12-06T00:00:00Z",
} satisfies LarkGroupMessageProcessor;
const mode = {
  id: "mode-1",
  name: "工作替身",
  enabled: true,
  botId: "bot-1",
  privateScan: processor.scan,
  disclosure: { enabled: true, prompt: "" },
  customPrompt: "",
  delaySeconds: 0,
  autoArchiveAgent: true,
  groupCategoryAutoArchiveAgent: false,
  activeTimeRanges: [],
  allowlist: [],
  denylist: [],
  target: processor.target,
  createdAt: processor.createdAt,
  updatedAt: processor.updatedAt,
} satisfies LarkSubstituteMode;
const groupTask = {
  id: "task-completed",
  processorId: processor.id,
  processorName: processor.name,
  botId: processor.botId,
  source: "listener",
  chatId: "oc_group",
  chatName: "研发群",
  messageId: "om_message",
  senderOpenId: "ou_sender",
  senderName: "张三",
  senderKind: "human",
  senderAppId: null,
  senderUnionId: null,
  content: "排查报警任务，打开对应 workspace 查看执行过程。",
  status: "completed",
  scheduledAt: null,
  startedAt: null,
  completedAt: null,
  agentId: "task-agent",
  error: null,
  failureStage: null,
  createdAt: processor.createdAt,
  updatedAt: processor.updatedAt,
} satisfies LarkGroupMessageProcessorTask;
const substituteTask = {
  ...groupTask,
  modeId: mode.id,
  modeName: mode.name,
  source: "group_listener",
} satisfies LarkSubstituteTask;
const feishuBot = { id: "bot-1", appId: "cli_test", domain: "feishu" } satisfies Pick<
  LarkChannelBotStatus,
  "id" | "appId" | "domain"
>;
const unconfiguredBot = { ...feishuBot, appId: "  " };
const internationalBot = { id: "bot-2", appId: "cli_lark", domain: "lark" } satisfies Pick<
  LarkChannelBotStatus,
  "id" | "appId" | "domain"
>;
beforeAll(async () => {
  await i18n.changeLanguage("zh-CN");
});

let root: Root | null = null;
let container: HTMLDivElement | null = null;
function mount(children: React.ReactNode, width = 350) {
  container = document.createElement("div");
  container.dataset.testid = "navigation-preview";
  container.style.cssText = `width:${width}px;padding:12px;box-sizing:border-box;background:#fafafa`;
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() => root?.render(children));
}
function assertButtonWithinContainer(button: Element) {
  const bounds = button.getBoundingClientRect();
  const parent = container!.getBoundingClientRect();
  expect(bounds.width).toBeGreaterThan(0);
  expect(bounds.left).toBeGreaterThanOrEqual(parent.left);
  expect(bounds.right).toBeLessThanOrEqual(parent.right);
}
afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.clearAllMocks();
  state.openExternalUrl.mockReset();
  state.openExternalUrl.mockResolvedValue();
  state.workspaceNavigation.mockReset();
  state.workspaceNavigation.mockReturnValue("/workspace");
  state.agents.clear();
  state.agentDetails.clear();
  state.prepare.mockReset();
  state.prepare.mockResolvedValue();
  state.fetch.mockReset();
  state.fetch.mockResolvedValue(null);
});

test("console shows pending, failure and retry with the real button on a narrow screen", async () => {
  await page.viewport(390, 900);
  let rejectOpening!: (reason: Error) => void;
  state.openExternalUrl.mockImplementationOnce(
    () =>
      new Promise<void>((_resolve, reject) => {
        rejectOpening = reject;
      }),
  );
  mount(<LarkBotConsoleAction bot={feishuBot} />);
  const button = page.getByRole("button", { name: "后台管理", exact: true });
  await button.click();
  await expect.element(button).toBeDisabled();
  await expect.element(page.getByRole("progressbar")).toBeVisible();
  expect(state.openExternalUrl).toHaveBeenCalledExactlyOnceWith(
    "https://open.feishu.cn/app/cli_test",
  );
  rejectOpening(new Error("无法打开浏览器"));
  await expect
    .element(page.getByText("打开后台失败：无法打开浏览器", { exact: true }))
    .toBeVisible();
  await expect.element(button).toBeEnabled();
  await button.click();
  await expect
    .element(page.getByText("打开后台失败：无法打开浏览器", { exact: true }))
    .not.toBeInTheDocument();
  expect(state.openExternalUrl).toHaveBeenCalledTimes(2);
  assertButtonWithinContainer(button.element());
  await page.getByTestId("navigation-preview").screenshot({
    path: "/Users/bytedance/paseo/artifacts/lark-navigation-20261206/bot-console.png",
  });
});

test.each([390, 1280])("paused group tasks can be retried at %s px", async (width) => {
  await page.viewport(width, 900);
  state.groupTasks = [
    { ...groupTask, id: "paused-task", status: "paused", agentId: null },
    { ...groupTask, id: "failed-task", status: "failed", agentId: null },
    { ...groupTask, id: "completed-task" },
  ];
  mount(<LarkGroupMessageProcessorTaskListPage serverId="host-browser" processor={processor} />);
  const retry = page.getByRole("button", { name: "重试任务", exact: true });
  await expect.element(retry).toBeDisabled();
  await page.getByRole("checkbox", { name: "选择群消息任务 paused-task", exact: true }).click();
  await expect.element(retry).toBeEnabled();
  await page.getByRole("checkbox", { name: "选择全部群消息任务", exact: true }).click();
  await page.getByTestId("navigation-preview").screenshot({
    path: `/Users/bytedance/paseo/artifacts/lark-paused-task-fix-20261209/paused-retry-${width}.png`,
  });
  await retry.click();
  expect(state.retryGroupTasks).toHaveBeenCalledExactlyOnceWith(["paused-task", "failed-task"]);
  await expect.element(page.getByText("共 3 项", { exact: true })).toBeVisible();
  await expect.element(retry).toBeDisabled();
});

test("console identifies whitespace-only App IDs and uses the international Lark domain", async () => {
  mount(<LarkBotConsoleAction bot={unconfiguredBot} />);
  const button = page.getByRole("button", { name: "后台管理", exact: true });
  await expect.element(button).toBeDisabled();
  await expect.element(page.getByText("未配置 App ID", { exact: true })).toBeVisible();
  flushSync(() => root?.render(<LarkBotConsoleAction bot={internationalBot} />));
  await button.click();
  expect(state.openExternalUrl).toHaveBeenCalledExactlyOnceWith(
    "https://open.larksuite.com/app/cli_lark",
  );
});

test("complete bot row keeps both buttons and long failure text visible on a narrow screen", async () => {
  await page.viewport(320, 1100);
  const edit = vi.fn();
  const failure = "无法启动浏览器，请检查桌面环境并重试。".repeat(5);
  state.openExternalUrl.mockRejectedValueOnce(new Error(failure));
  const row = (
    <View style={settingsStyles.card}>
      <LarkBotListRow
        serverId="host"
        bot={feishuBot}
        title="业务报警与结算排查专用飞书机器人"
        description="本地备注：业务报警与结算排查专用机器人 · cli_test"
        isFirst
        onEdit={edit}
      />
    </View>
  );
  mount(row, 300);
  const consoleButton = page.getByRole("button", { name: "后台管理", exact: true });
  const editButton = page.getByRole("button", { name: "编辑", exact: true });
  await consoleButton.click();
  const error = page.getByText(`打开后台失败：${failure}`, { exact: true });
  await expect.element(error).toBeVisible();
  await expect.element(consoleButton).toBeEnabled();
  await expect.element(editButton).toBeVisible();
  assertButtonWithinContainer(consoleButton.element());
  assertButtonWithinContainer(editButton.element());
  expect(error.element().scrollWidth).toBeLessThanOrEqual(error.element().clientWidth);
  expect(container!.scrollWidth).toBeLessThanOrEqual(container!.clientWidth);
  await page.getByTestId("navigation-preview").screenshot({
    path: "/Users/bytedance/paseo/artifacts/lark-navigation-20261206/bot-row-failure.png",
  });
  await consoleButton.click();
  await expect.element(error).not.toBeInTheDocument();
  await editButton.click();
  expect(edit).toHaveBeenCalledExactlyOnceWith(feishuBot.id);
  await page.getByTestId("navigation-preview").screenshot({
    path: "/Users/bytedance/paseo/artifacts/lark-navigation-20261206/bot-row.png",
  });
});

test("group task locates the actual workspace instead of the processor configuration", async () => {
  await page.viewport(390, 1200);
  state.groupTasks = [
    groupTask,
    { ...groupTask, id: "unassigned", status: "pending", agentId: null },
  ];
  state.agents.set("task-agent", { workspaceId: "actual-workspace" });
  mount(<LarkGroupMessageProcessorTaskListPage serverId="host-browser" processor={processor} />);
  const buttons = page.getByRole("button", { name: "打开 workspace", exact: true });
  await buttons.nth(0).click();
  expect(state.workspaceNavigation).toHaveBeenCalledExactlyOnceWith({
    serverId: "host-browser",
    workspaceId: "actual-workspace",
    target: { kind: "agent", agentId: "task-agent" },
    pin: true,
    asTab: true,
  });
  await expect.element(buttons.nth(1)).toBeDisabled();
  await expect.element(page.getByText("任务尚未关联 Agent", { exact: true })).toBeVisible();
  assertButtonWithinContainer(buttons.nth(0).element());
  await page.getByTestId("navigation-preview").screenshot({
    path: "/Users/bytedance/paseo/artifacts/lark-navigation-20261206/group-tasks.png",
  });
});

test("substitute task resolves archived details and restores a cold Agent without losing tab intent", async () => {
  await page.viewport(390, 1200);
  state.substituteTasks = [substituteTask];
  state.agentDetails.set("task-agent", { workspaceId: "archived-workspace" });
  mount(<LarkSubstituteTaskListPage serverId="host-browser" mode={mode} />);
  const button = page.getByRole("button", { name: "打开 workspace", exact: true });
  await button.click();
  expect(state.workspaceNavigation).toHaveBeenCalledWith(
    expect.objectContaining({
      serverId: "host-browser",
      workspaceId: "archived-workspace",
      target: { kind: "agent", agentId: "task-agent" },
    }),
  );
  state.agentDetails.clear();
  state.prepare.mockImplementationOnce(async () => {
    state.agentDetails.set("task-agent", { workspaceId: "archived-workspace" });
  });
  await button.click();
  await expect.poll(() => state.workspaceNavigation.mock.calls.length).toBe(2);
  expect(state.workspaceNavigation).toHaveBeenLastCalledWith({
    serverId: "host-browser",
    workspaceId: "archived-workspace",
    target: { kind: "agent", agentId: "task-agent" },
    pin: true,
    asTab: true,
  });
  expect(state.prepare).toHaveBeenCalledExactlyOnceWith("host-browser", "task-agent");
  expect(state.fetch).not.toHaveBeenCalled();
  expect(state.hostNavigation).not.toHaveBeenCalled();
  assertButtonWithinContainer(button.element());
  await page.getByTestId("navigation-preview").screenshot({
    path: "/Users/bytedance/paseo/artifacts/lark-navigation-20261206/substitute-tasks.png",
  });
});

test("workspace navigation failure remains visible and retries from the same task row", async () => {
  state.groupTasks = [groupTask];
  state.agents.set("task-agent", { workspaceId: "actual-workspace" });
  state.workspaceNavigation.mockImplementationOnce(() => {
    throw new Error("导航失败");
  });
  mount(<LarkGroupMessageProcessorTaskListPage serverId="host-browser" processor={processor} />);
  const button = page.getByRole("button", { name: "打开 workspace", exact: true });
  await button.click();
  await expect
    .element(page.getByText("打开 workspace 失败：导航失败", { exact: true }))
    .toBeVisible();
  await button.click();
  await expect
    .element(page.getByText("打开 workspace 失败：导航失败", { exact: true }))
    .not.toBeInTheDocument();
  expect(state.workspaceNavigation).toHaveBeenCalledTimes(2);
});

test("cold task lookup shows progress and failure, then retries into its workspace", async () => {
  state.groupTasks = [groupTask];
  let rejectLookup!: (error: Error) => void;
  state.fetch.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        rejectLookup = reject;
      }),
  );
  mount(<LarkGroupMessageProcessorTaskListPage serverId="host-browser" processor={processor} />);
  const button = page.getByRole("button", { name: "打开 workspace", exact: true });
  await button.click();
  await expect.element(button).toBeDisabled();
  await expect.element(page.getByRole("progressbar")).toBeVisible();
  await expect.poll(() => state.fetch.mock.calls.length).toBe(1);
  rejectLookup(new Error("查询超时"));
  await expect
    .element(page.getByText("打开 workspace 失败：查询超时", { exact: true }))
    .toBeVisible();
  await expect.element(button).toBeEnabled();
  state.fetch.mockResolvedValueOnce({ agent: { workspaceId: "lookup-workspace" } });
  await button.click();
  await expect.poll(() => state.workspaceNavigation.mock.calls.length).toBe(1);
  expect(state.workspaceNavigation).toHaveBeenCalledExactlyOnceWith({
    serverId: "host-browser",
    workspaceId: "lookup-workspace",
    target: { kind: "agent", agentId: "task-agent" },
    pin: true,
    asTab: true,
  });
  await expect
    .element(page.getByText("打开 workspace 失败：查询超时", { exact: true }))
    .not.toBeInTheDocument();
  expect(state.hostNavigation).not.toHaveBeenCalled();
});
