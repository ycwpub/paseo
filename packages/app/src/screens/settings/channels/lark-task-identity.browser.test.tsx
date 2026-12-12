import { flushSync } from "react-dom";
import { useCallback, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { I18nextProvider } from "react-i18next";
import { i18n } from "@/i18n/i18next";
import { LarkTaskIdentityFields } from "./lark-task-identity-fields";
import { LarkTaskIdentityDetails } from "./lark-task-identity-details";
import { LarkTaskMessageContent } from "./lark-task-message-content";
import { LarkUnifiedSubstituteEditor } from "./lark-unified-substitute-editor";
import { LarkGroupMessageProcessorEditor } from "./lark-group-message-processor-editor";
import { useLarkTaskDirectory } from "./use-lark-task-directory";
import { taskFormIdentities } from "./lark-task-identity-form";
import { createSubstituteModeFormState } from "./lark-substitute-mode-form-model";
import type { LarkChannelBotStatus } from "@getpaseo/protocol/messages";
import { LarkUserAccountSchema } from "@getpaseo/protocol/channel/lark/user-identity";
import type {
  LarkTaskIdentityDelivery,
  LarkTaskIdentitySnapshot,
} from "@getpaseo/protocol/channel/lark/task-identity";

const state = vi.hoisted(() => ({
  client: { manageLarkUserIdentity: vi.fn() },
  resolveUsers: vi.fn(async () => []),
  resolveChats: vi.fn(async () => []),
}));
// Text-assist behavior is verified separately; this harness exercises task identities.
vi.mock("@/plugins/text-assist", () => ({
  HostTextAssistControl: () => null,
  HostTextAssistScope: ({ children }: { children: import("react").ReactNode }) => children,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => state.client,
  useHostRuntimeIsConnected: () => true,
  getHostRuntimeStore: () => null,
  useHostRuntimeConnectionStatus: () => "connected",
  useHostRuntimeConnectionStatuses: () => ({}),
  useHostRuntimeSnapshot: () => null,
  useHostRuntimeLastError: () => null,
  useHostRuntimeHelloRejection: () => null,
  useHostRuntimeIsDirectoryLoading: () => false,
  useHosts: () => [],
  useHostRegistryStatus: () => "ready",
  useHostRegistryLoaded: () => true,
  useHostConfirmation: () => null,
  useHostMutations: () => ({}),
  useHostRuntimeAgentDirectoryStatus: () => "ready",
  getHostRuntimeConnectionStatusSince: () => null,
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: () => true,
  useHostFeatureMap: () => ({}),
  useHostFeatureAvailability: () => true,
  hostSupportsFeature: () => true,
  selectHostFeature: () => true,
}));
vi.mock("@/hooks/use-projects", () => ({ useProjects: () => ({ projects: [] }) }));
vi.mock("@/hooks/use-assistants", () => ({ useAssistants: () => ({ assistants: [] }) }));
vi.mock("@/hooks/use-teams", () => ({ useTeams: () => ({ teams: [] }) }));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: [] }),
}));
vi.mock("@/hooks/open-project", () => ({ registerProjectDescriptor: vi.fn() }));
vi.mock("@/projects/lark/lark-user-oauth-card", () => ({
  LarkUserOAuthCard: ({ appId }: { appId: string }) => <div data-testid="bot-oauth">{appId}</div>,
}));
vi.mock("./lark-user-identity-pages", () => ({ LarkUserModeEditorPage: () => null }));
vi.mock("@/projects/config/use-project-auto-archive", () => ({
  useProjectAutoArchive: () => ({
    value: { enabled: false, deleteAgent: false, days: "1" },
    onChange: vi.fn(),
    supported: true,
    fieldsSupported: true,
    deleteSupported: true,
    dirty: false,
    blocked: false,
    invalidate: vi.fn(),
  }),
}));
vi.mock("./use-lark-substitute-modes", () => ({
  useLarkSubstituteModes: () => ({ modes: [], isLoading: false, isMutating: false }),
}));
vi.mock("./use-lark-group-message-processors", () => ({
  useLarkGroupMessageProcessors: () => ({ processors: [], isMutating: false }),
}));
const bots = [
  { id: "bot-a", appId: "app-a", name: "结算机器人" },
  { id: "unnamed-bot", appId: "app-b", name: null },
] as LarkChannelBotStatus[];
const account = LarkUserAccountSchema.parse({
  id: "account-a",
  region: "feishu",
  userId: "123",
  name: "张同学",
  version: 1,
  state: "connected",
  error: null,
  updatedAt: "2026-12-12T00:00:00Z",
});
const accounts = [account];
vi.mock("@/data/use-lark-channel-status", () => ({
  useLarkChannelStatus: () => ({ data: { bots }, isLoading: false }),
}));
const reviewIdentity: LarkTaskIdentitySnapshot = {
  read: { type: "user", accountId: "old-account" },
  reply: { type: "user", accountId: "old-account" },
  configUpdatedAt: "2026-12-12T00:00:00Z",
};
const reviewDelivery: LarkTaskIdentityDelivery = {
  requestId: "request",
  chatId: "456",
  body: "原草稿",
  status: "review",
};
const unknownIdentity: LarkTaskIdentitySnapshot = {
  read: { type: "bot", botId: "bot-a" },
  reply: { type: "user", accountId: "account-a" },
  configUpdatedAt: "2026-12-12T00:00:00Z",
};
const unknownDelivery: LarkTaskIdentityDelivery = {
  requestId: "request",
  chatId: "456",
  body: "已尝试发送",
  status: "unknown",
};
const twoUserIdentity: LarkTaskIdentitySnapshot = {
  ...unknownIdentity,
  read: { type: "user", accountId: "personal-second" },
};
const missingIdentity: LarkTaskIdentitySnapshot = {
  ...unknownIdentity,
  read: { type: "bot", botId: "removed-bot" },
  reply: { type: "user", accountId: "personal-removed" },
};
const unnamedBotIdentity: LarkTaskIdentitySnapshot = {
  ...unknownIdentity,
  read: { type: "bot", botId: "unnamed-bot" },
  reply: { type: "bot", botId: "bot-a" },
};
const personalRawMessage = {
  id: "message",
  type: 4,
  content: "Ch3kuK3mlofwn5iACuato+W4uOa2iOaBr+ato+aWhw==",
};
function noop() {}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
beforeEach(async () => {
  await i18n.changeLanguage("zh-CN");
  state.client.manageLarkUserIdentity.mockReset();
  state.resolveUsers.mockClear();
  state.resolveChats.mockClear();
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => ({
    accounts: [account],
    modes: [],
    error: null,
    ...(action.op === "chats"
      ? {
          chats: [{ id: "456", name: "个人测试群", type: "group", memberCount: 2 }],
          chatQuery: {
            complete: true,
            startTime: action.startTime,
            endTime: action.endTime,
            missingTimeCount: 0,
          },
        }
      : {}),
  }));
});
afterEach(() => {
  flushSync(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
});
function mount(children: React.ReactNode) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() =>
    root?.render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          {children}
        </QueryClientProvider>
      </I18nextProvider>,
    ),
  );
}
function IdentityHarness() {
  const [form, setForm] = useState(() => ({
    ...createSubstituteModeFormState(null, bots),
    name: "保留业务配置",
    listenChats: ["oc-group"],
  }));
  const identity = taskFormIdentities(form).read;
  const directory = useLarkTaskDirectory({
    serverId: "host",
    supported: true,
    identity,
    directory: null,
    resolveUsers: state.resolveUsers,
    resolveChats: state.resolveChats,
  });
  const { resolveChats } = directory;
  const resolvePersonalChats = useCallback(() => {
    void resolveChats("account-a", "测试");
  }, [resolveChats]);
  return (
    <>
      <LarkTaskIdentityFields form={form} bots={bots} accounts={accounts} onChange={setForm} />
      <div data-testid="business-name">{form.name}</div>
      <div data-testid="chat-names">
        {directory.directory?.chats.map((chat) => chat.name).join(",")}
      </div>
      <button type="button" onClick={resolvePersonalChats}>
        解析个人群
      </button>
    </>
  );
}
test("reader switch restores bot chat IDs and uses only personal chat directory", async () => {
  mount(<IdentityHarness />);
  await page.getByRole("button", { name: "读取身份" }).click();
  await page.getByText("用户 · 张同学", { exact: true }).click();
  await expect.element(page.getByTestId("chat-names")).toHaveTextContent("个人测试群");
  await expect.element(page.getByTestId("business-name")).toHaveTextContent("保留业务配置");
  await page.getByRole("button", { name: "解析个人群" }).click();
  expect(state.resolveChats).not.toHaveBeenCalled();
  expect(state.resolveUsers).not.toHaveBeenCalled();
  expect(state.client.manageLarkUserIdentity).toHaveBeenCalledWith({
    op: "chats",
    accountId: "account-a",
    background: true,
    startTime: undefined,
    endTime: undefined,
  });
  await page.getByRole("button", { name: "读取身份" }).click();
  await page.getByText("机器人 · 结算机器人", { exact: true }).click();
  await expect
    .element(page.getByRole("textbox", { name: "监听会话 ID（可选）" }))
    .toHaveValue("oc-group");
});
test("independent sender exposes explicit mapping and review controls", async () => {
  mount(<IdentityHarness />);
  await page.getByRole("button", { name: "回答身份" }).click();
  await page.getByText("用户 · 张同学", { exact: true }).click();
  await expect.element(page.getByText("回答会话映射", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "添加映射" }).click();
  await expect.element(page.getByRole("textbox", { name: "回答会话 ID 1" })).toBeVisible();
  await page.getByRole("textbox", { name: "原会话 ID 1" }).fill("oc-first");
  await page.getByRole("textbox", { name: "回答会话 ID 1" }).fill("111");
  await page.getByRole("button", { name: "添加映射" }).click();
  await page.getByRole("textbox", { name: "原会话 ID 2" }).fill("oc-second");
  await page.getByRole("textbox", { name: "回答会话 ID 2" }).fill("222");
  await page.getByRole("button", { name: "删除映射" }).first().click();
  await expect.element(page.getByRole("textbox", { name: "原会话 ID 1" })).toHaveValue("oc-second");
  await expect.element(page.getByRole("textbox", { name: "回答会话 ID 1" })).toHaveValue("222");
  await page.getByRole("button", { name: "发送方式" }).click();
  await page.getByText("先审核后发送", { exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: "发送方式" }))
    .toHaveTextContent("先审核后发送");
});
test("capable substitute editor keeps full business fields after choosing personal reader", async () => {
  mount(
    <LarkUnifiedSubstituteEditor
      serverId="host"
      bots={bots}
      directory={null}
      resolveDirectoryUsers={state.resolveUsers}
      resolveDirectoryChats={state.resolveChats}
      onSaved={noop}
      onCancel={noop}
    />,
  );
  await page.getByRole("button", { name: "读取身份" }).click();
  await page.getByText("用户 · 张同学", { exact: true }).click();
  await expect.element(page.getByText("定时扫描新增私聊消息", { exact: true })).toBeVisible();
  await expect.element(page.getByText("群聊获取后文消息数", { exact: true })).toBeVisible();
  await expect.element(page.getByText("用户/群白名单", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "模型提供方" })).toBeVisible();
  await expect.element(page.getByTestId("bot-oauth")).not.toBeInTheDocument();
});
test("personal group processor retains AI and Bash modes plus scan and retention fields", async () => {
  mount(
    <LarkGroupMessageProcessorEditor
      serverId="host"
      bots={bots}
      directory={null}
      resolveDirectoryUsers={state.resolveUsers}
      resolveDirectoryChats={state.resolveChats}
      onSaved={noop}
    />,
  );
  await page.getByRole("button", { name: "读取身份" }).click();
  await page.getByText("用户 · 张同学", { exact: true }).click();
  await expect.element(page.getByText("定时扫描", { exact: true })).toBeVisible();
  await expect.element(page.getByText("前文消息数量", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "处理类型" }).click();
  await page.getByText("Bash处理", { exact: true }).click();
  await expect.element(page.getByText("Bash 脚本", { exact: true })).toBeVisible();
});
test("review submits the pinned task with edited body", async () => {
  mount(
    <LarkTaskIdentityDetails
      serverId="host"
      kind="substitute"
      taskId="old-task"
      identity={reviewIdentity}
      delivery={reviewDelivery}
    />,
  );
  await expect
    .element(page.getByText("任务身份 · 读取：用户（姓名暂不可用） · 回答：用户（姓名暂不可用）"))
    .toBeVisible();
  await page.getByRole("textbox", { name: "回答草稿" }).fill("确认后的回答");
  await page.getByRole("button", { name: "审核并发送" }).click();
  await expect
    .poll(() => state.client.manageLarkUserIdentity.mock.calls)
    .toContainEqual([
      {
        op: "task_review",
        kind: "substitute",
        taskId: "old-task",
        decision: "send",
        body: "确认后的回答",
      },
    ]);
});
test("unknown delivery exposes no send or retry control", async () => {
  mount(
    <LarkTaskIdentityDetails
      serverId="host"
      kind="group"
      taskId="unknown-task"
      identity={unknownIdentity}
      delivery={unknownDelivery}
    />,
  );
  await expect
    .element(page.getByText("请先在飞书核对发送结果。此任务不提供重发操作，以免重复发送。"))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "审核并发送" })).not.toBeInTheDocument();
  expect(
    state.client.manageLarkUserIdentity.mock.calls.some(([action]) => action.op === "task_review"),
  ).toBe(false);
});

test("task details resolve the user and bot names independently", async () => {
  mount(
    <LarkTaskIdentityDetails
      serverId="host"
      kind="group"
      taskId="known-task"
      identity={unknownIdentity}
    />,
  );
  await expect
    .element(page.getByText("任务身份 · 读取：机器人 结算机器人 · 回答：用户 张同学"))
    .toBeVisible();
  expect(container?.textContent).not.toContain("account-a");
  expect(container?.textContent).not.toContain("bot-a");
});

test("task details resolve different reading and replying user accounts by ID", async () => {
  state.client.manageLarkUserIdentity.mockResolvedValue({
    accounts: [account, { ...account, id: "personal-second", name: "李同学" }],
    modes: [],
    error: null,
  });
  mount(
    <LarkTaskIdentityDetails
      serverId="host"
      kind="substitute"
      taskId="two-users"
      identity={twoUserIdentity}
    />,
  );
  await expect
    .element(page.getByText("任务身份 · 读取：用户 李同学 · 回答：用户 张同学"))
    .toBeVisible();
  expect(container?.textContent).not.toContain("personal-second");
});

test("task details do not use an unrelated user for a missing account or show an internal bot ID", async () => {
  mount(
    <LarkTaskIdentityDetails
      serverId="host"
      kind="group"
      taskId="missing-task"
      identity={missingIdentity}
    />,
  );
  await expect
    .element(page.getByText("任务身份 · 读取：机器人（名称暂不可用） · 回答：用户（姓名暂不可用）"))
    .toBeVisible();
  expect(container?.textContent).not.toContain("personal-removed");
  expect(container?.textContent).not.toContain("张同学");
});

test("personal task message displays readable content while retaining the original protocol data", async () => {
  mount(
    <div data-testid="personal-message-preview">
      <LarkTaskMessageContent content={"中文😀\n正常消息正文"} rawMessage={personalRawMessage} />
    </div>,
  );
  expect(page.getByTestId("lark-task-message-text").element().textContent).toBe(
    "中文😀\n正常消息正文",
  );
  await page.getByRole("button", { name: "展开消息内容", exact: true }).click();
  expect(page.getByTestId("lark-task-message-text").element().textContent).toBe(
    "中文😀\n正常消息正文",
  );
  await expect.element(page.getByText("消息内容", { exact: true })).toBeVisible();
  await page
    .getByTestId("personal-message-preview")
    .screenshot({ path: "/tmp/paseo-lark-personal-message-display-20261212.png" });
  await page.getByRole("button", { name: "查看原始消息", exact: true }).click();
  expect(JSON.parse(page.getByTestId("lark-task-message-json").element().textContent!)).toEqual(
    personalRawMessage,
  );
});

test("task details handle missing bot names without displaying internal IDs", async () => {
  mount(
    <LarkTaskIdentityDetails
      serverId="host"
      kind="group"
      taskId="unnamed"
      identity={unnamedBotIdentity}
    />,
  );
  await expect
    .element(page.getByText("任务身份 · 读取：机器人（名称暂不可用） · 回答：机器人 结算机器人"))
    .toBeVisible();
  expect(container?.textContent).not.toContain("unnamed-bot");
});
