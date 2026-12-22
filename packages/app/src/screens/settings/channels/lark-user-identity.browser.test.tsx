import { flushSync } from "react-dom";
import { useCallback, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { LarkUserIdentityPanel } from "./lark-user-identity-panel";
import { LarkSubstituteModeSection } from "./lark-substitute-mode-section";
import { LarkUserAccountAddPage, LarkUserTasksPage } from "./lark-user-identity-pages";
import { LarkUserChatDirectory } from "./lark-user-chat-directory";
import { LarkUserTaskList } from "./lark-user-task-list";
import { LarkTaskReplyControls } from "./lark-task-reply-controls";
import {
  LarkUnifiedSubstituteEditor,
  type LarkSubstituteSelection,
} from "./lark-unified-substitute-editor";
import type { LarkSubstituteMode } from "@getpaseo/protocol/messages";
import {
  LarkUserModeInputSchema,
  type LarkUserMode,
  type LarkUserTask,
} from "@getpaseo/protocol/channel/lark/user-identity";
import { I18nextProvider } from "react-i18next";
import { i18n } from "@/i18n/i18next";

const state = vi.hoisted(() => ({
  capable: true,
  botModes: [] as LarkSubstituteMode[],
  copy: vi.fn(async () => true),
  client: { manageLarkUserIdentity: vi.fn() },
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: state.copy }));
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
  useHostFeature: (_serverId: string, feature: string) =>
    feature !== "larkTaskIdentities" && state.capable,
  useHostFeatureMap: () => ({}),
  useHostFeatureAvailability: () => state.capable,
  hostSupportsFeature: () => state.capable,
  selectHostFeature: () => state.capable,
}));
vi.mock("@/hooks/use-projects", () => ({
  useProjects: () => ({
    projects: [
      {
        projectName: "隔离项目",
        hosts: [{ serverId: "host", projectId: "project", repoRoot: "/tmp/personal-project" }],
      },
    ],
  }),
}));
vi.mock("./use-lark-substitute-modes", () => ({
  useLarkSubstituteModes: () => ({ modes: state.botModes, isLoading: false, isMutating: false }),
}));
vi.mock("@/projects/lark/lark-user-oauth-card", () => ({ LarkUserOAuthCard: () => null }));
vi.mock("@/projects/config/use-project-auto-archive", () => ({
  useProjectAutoArchive: () => ({
    value: { enabled: false, days: "1" },
    onChange: vi.fn(),
    supported: false,
    fieldsSupported: false,
    deleteSupported: false,
    dirty: false,
    blocked: false,
    invalidate: vi.fn(),
  }),
}));
vi.mock("@/hooks/open-project", () => ({ registerProjectDescriptor: vi.fn() }));
vi.mock("@/hooks/use-assistants", () => ({ useAssistants: () => ({ assistants: [] }) }));
vi.mock("@/hooks/use-teams", () => ({ useTeams: () => ({ teams: [] }) }));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: [] }),
}));
let root: Root | null = null,
  container: HTMLDivElement | null = null;
beforeEach(async () => {
  await i18n.changeLanguage("zh-CN");
  state.capable = true;
  state.botModes = [];
  state.client.manageLarkUserIdentity.mockReset();
  state.client.manageLarkUserIdentity.mockResolvedValue({ accounts: [], modes: [], error: null });
});
afterEach(() => {
  flushSync(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
});
function mount(children = <IdentityFlow />) {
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
const noop = () => undefined;
const noBots: [] = [];
const resolveUsers = async () => [];
const resolveChats = async () => [];
function IdentityFlow() {
  const [current, setCurrent] = useState<"list" | "account" | "editor" | "tasks">("list");
  const [selection, setSelection] = useState<LarkSubstituteSelection | null>(null);
  const [taskMode, setTaskMode] = useState<LarkUserMode | null>(null);
  const back = useCallback(() => setCurrent("list"), []);
  const addAccount = useCallback(() => setCurrent("account"), []);
  const create = useCallback(() => {
    setSelection(null);
    setCurrent("editor");
  }, []);
  const editBot = useCallback((mode: LarkSubstituteMode) => {
    setSelection({ identity: "bot", mode });
    setCurrent("editor");
  }, []);
  const editUser = useCallback((mode: LarkUserMode) => {
    setSelection({ identity: "user", mode });
    setCurrent("editor");
  }, []);
  const userTasks = useCallback((mode: LarkUserMode) => {
    setTaskMode(mode);
    setCurrent("tasks");
  }, []);
  if (current === "account")
    return (
      <>
        <button type="button" onClick={back}>
          返回列表
        </button>
        <LarkUserAccountAddPage serverId="host" onDone={back} />
      </>
    );
  if (current === "editor")
    return (
      <LarkUnifiedSubstituteEditor
        serverId="host"
        bots={noBots}
        directory={null}
        resolveDirectoryUsers={resolveUsers}
        resolveDirectoryChats={resolveChats}
        selection={selection}
        onSaved={back}
        onCancel={back}
      />
    );
  if (current === "tasks")
    return <LarkUserTasksPage serverId="host" mode={taskMode} onBack={back} />;
  return (
    <>
      <LarkUserIdentityPanel serverId="host" onAdd={addAccount} />
      <LarkSubstituteModeSection
        serverId="host"
        bots={noBots}
        directory={null}
        onCreate={create}
        onEdit={editBot}
        onOpenTasks={noop}
        onEditUser={editUser}
        onOpenUserTasks={userTasks}
      />
    </>
  );
}
async function createUserMode() {
  await page.getByRole("button", { name: "创建替身模式", exact: true }).click();
  await page.getByRole("button", { name: "回答身份 (机器人身份)", exact: true }).click();
  await page.getByRole("button", { name: "用户身份", exact: true }).click();
}
test("gates older daemons without making personal identity requests", async () => {
  state.capable = false;
  mount();
  await expect
    .element(page.getByText("更新 Paseo daemon 后可使用用户身份替身。", { exact: true }))
    .toBeVisible();
  expect(state.client.manageLarkUserIdentity).not.toHaveBeenCalled();
});
test("personal accounts are a list with an add entry instead of inline login", async () => {
  mount();
  await expect
    .element(page.getByRole("button", { name: "添加个人账号", exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "扫码登录", exact: true }))
    .not.toBeInTheDocument();
});
test("starts and cancels QR login and offers a paused review configuration", async () => {
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => ({
    accounts: [],
    modes: [],
    error: null,
    ...(action.op === "login_start"
      ? {
          login: {
            id: "attempt",
            region: "feishu",
            state: "waiting",
            expiresAt: Date.now() + 120000,
            qrContent: "https://example.test/qr",
            message: "请用飞书 App 扫码",
          },
        }
      : {}),
    ...(action.op === "login_cancel"
      ? {
          login: {
            id: "attempt",
            region: "feishu",
            state: "cancelled",
            expiresAt: 0,
            message: "登录已取消",
          },
        }
      : {}),
  }));
  mount();
  await page.getByRole("button", { name: "添加个人账号", exact: true }).click();
  await page.screenshot({
    path: "/Users/bytedance/paseo/lark-unified-identity-account-add-20261211.png",
    fullPage: false,
  });
  await page.getByRole("button", { name: "扫码登录" }).click();
  await expect.element(page.getByText("请用飞书 App 扫码", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "取消登录" }).click();
  expect(state.client.manageLarkUserIdentity).toHaveBeenCalledWith({
    op: "login_cancel",
    loginId: "attempt",
  });
  await page.getByRole("button", { name: "返回列表", exact: true }).click();
  await createUserMode();
  await expect
    .element(page.getByRole("button", { name: "发送方式 (先审核后发送)", exact: true }))
    .toBeVisible();
  await expect.element(page.getByText("默认停用；保存后手动启用。", { exact: true })).toBeVisible();
});

const account = {
  id: "personal",
  userId: "1",
  name: "本人",
  region: "feishu" as const,
  version: 1,
  state: "connected" as const,
  error: null,
  updatedAt: "2026-12-12T10:00:00.000Z",
};
const mode: LarkUserMode = {
  ...LarkUserModeInputSchema.parse({
    identityType: "user",
    accountId: "personal",
    name: "测试替身",
    target: { kind: "workspace", provider: "claude", cwd: "/tmp/project", workspaceId: null },
  }),
  id: "mode",
  revision: 1,
  createdAt: "2026-12-12T10:00:00.000Z",
  updatedAt: "2026-12-12T10:00:00.000Z",
};
test("saves a Project-bound paused mode with an editable rule tree", async () => {
  state.client.manageLarkUserIdentity.mockResolvedValue({
    accounts: [account],
    modes: [],
    error: null,
  });
  mount();
  await createUserMode();
  await page.getByRole("textbox", { name: "名称", exact: true }).fill("项目替身");
  await page.getByRole("button", { name: /^Project \(/ }).click();
  await page.getByRole("button", { name: "隔离项目", exact: true }).click();
  await page.getByRole("button", { name: "添加条件", exact: true }).nth(0).click();
  await page.getByRole("button", { name: "折叠条件", exact: true }).click();
  await page.getByRole("button", { name: "展开条件", exact: true }).click();
  await page.getByRole("button", { name: "会话范围类型 (群)", exact: true }).click();
  await page.getByRole("button", { name: "Python 脚本", exact: true }).click();
  // Populate the real leaf expression through its visible text field.
  await page.getByPlaceholder("例如：result = value.startswith('oc_')").fill("result = True");
  await page.getByRole("button", { name: "保存用户身份替身", exact: true }).click();
  await expect
    .poll(() => state.client.manageLarkUserIdentity.mock.calls.find(([a]) => a.op === "save")?.[0])
    .toMatchObject({
      op: "save",
      mode: {
        name: "项目替身",
        enabled: false,
        sendMode: "review",
        target: { projectId: "project", cwd: "/tmp/personal-project" },
        audienceAllowTree: { type: "leaf", rule: { type: "python", script: "result = True" } },
      },
    });
});

test("edits and approves a draft, refreshes the sent state and prevents another send", async () => {
  let task: LarkUserTask = {
    id: "task",
    identityType: "user",
    accountId: "personal",
    userId: "1",
    accountVersion: 1,
    modeId: "mode",
    modeRevision: 1,
    source: "realtime",
    message: {
      messageId: "11",
      chatId: "10",
      senderId: "2",
      chatType: "private",
      content: "/ai 问题",
      chatName: "隔离会话",
      senderName: "同事",
      createTime: 1,
      position: 11,
      rootId: "",
      threadId: "",
      raw: { fixture: true },
    },
    status: "review",
    draft: "原草稿",
    agentId: "agent",
    error: null,
    delivery: null,
    createdAt: "2026-12-12T10:00:00.000Z",
    updatedAt: "2026-12-12T10:00:00.000Z",
  };
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => {
    if (action.op === "save_draft") task = { ...task, draft: action.body };
    if (action.op === "review")
      task = {
        ...task,
        status: "sent",
        draft: action.body,
        delivery: { requestId: "123", body: action.body, messageId: "999" },
      };
    return { accounts: [account], modes: [mode], tasks: [task], error: null };
  });
  mount();
  await page.getByRole("button", { name: "任务列表", exact: true }).click();
  await page.getByRole("textbox", { name: "回答草稿", exact: true }).fill("人工确认的回答");
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  expect(state.client.manageLarkUserIdentity).toHaveBeenCalledWith({
    op: "save_draft",
    taskId: "task",
    body: "人工确认的回答",
  });
  await page.getByRole("button", { name: "审核并发送", exact: true }).click();
  await expect
    .element(page.getByText("发送请求：123 · 消息 ID：999", { exact: true }))
    .toBeVisible();
  expect(state.client.manageLarkUserIdentity).toHaveBeenCalledWith({
    op: "review",
    taskId: "task",
    decision: "send",
    body: "人工确认的回答",
  });
  await expect
    .element(page.getByRole("button", { name: "审核并发送", exact: true }))
    .not.toBeInTheDocument();
});

const enabledMode = { ...mode, enabled: true };
const botReviewDraft = { status: "review", draft: "机器人草稿" };
const botUnknownReply = {
  status: "unknown",
  draft: "机器人草稿",
  delivery: { requestId: "request", messageId: null },
};
test("unified personal task bulk actions and manual scan work at narrow width", async () => {
  await page.viewport(320, 900);
  const task: LarkUserTask = {
    id: "paused-task",
    identityType: "user",
    accountId: "personal",
    userId: "1",
    accountVersion: 1,
    modeId: mode.id,
    modeRevision: mode.revision,
    source: "backfill",
    status: "paused",
    draft: "",
    agentId: null,
    error: null,
    delivery: null,
    createdAt: "2026-12-12T10:00:00.000Z",
    updatedAt: "2026-12-12T10:00:00.000Z",
    message: {
      messageId: "11",
      chatId: "10",
      senderId: "2",
      chatType: "private",
      content: "补偿问题",
      chatName: "同事会话",
      senderName: "同事",
      createTime: 1,
      position: 11,
      rootId: "",
      threadId: "",
      raw: { fixture: true },
    },
  };
  const request = vi.fn(async () => ({
    requestId: "test",
    accounts: [account],
    modes: [mode],
    tasks: [task],
    error: null,
  }));
  const act = vi.fn(async () => ({
    requestId: "test",
    accounts: [account],
    modes: [mode],
    tasks: [task],
    error: null,
  }));
  mount(<LarkUserTaskList mode={enabledMode} request={request} act={act} onClose={noop} />);
  await page.getByRole("button", { name: "全选 / 取消全选", exact: true }).click();
  await page.getByRole("button", { name: "恢复所选", exact: true }).click();
  expect(act).toHaveBeenCalledWith({
    op: "task_batch",
    modeId: mode.id,
    taskIds: [task.id],
    operation: "resume",
  });
  await page.getByRole("textbox", { name: "回看分钟", exact: true }).fill("120");
  await page.getByRole("textbox", { name: "忽略最近分钟", exact: true }).fill("15");
  await page.getByRole("button", { name: "立即扫描", exact: true }).click();
  expect(act).toHaveBeenCalledWith({
    op: "scan",
    modeId: mode.id,
    lookbackMinutes: 120,
    excludeRecentMinutes: 15,
  });
  await page.getByRole("button", { name: "查看原始消息", exact: true }).click();
  await expect.element(page.getByText(/"fixture": true/)).toBeVisible();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(322);
  await page.screenshot({
    path: "/Users/bytedance/paseo/lark-unified-personal-tasks-20261212.png",
    fullPage: true,
  });
});
test("shared bot draft controls save and discard without exposing unknown-send actions", async () => {
  const act = vi.fn(async () => undefined);
  mount(<LarkTaskReplyControls task={botReviewDraft} disabled={false} act={act} />);
  await page.getByRole("textbox", { name: "回答草稿", exact: true }).fill("已修改机器人草稿");
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  expect(act).toHaveBeenCalledWith("save", "已修改机器人草稿");
  await page.getByRole("button", { name: "丢弃草稿", exact: true }).click();
  expect(act).toHaveBeenCalledWith("discard", "已修改机器人草稿");
  flushSync(() =>
    root?.render(<LarkTaskReplyControls task={botUnknownReply} disabled={false} act={act} />),
  );
  await expect
    .element(page.getByText("请先在飞书核对发送结果；该任务不会自动重发。", { exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "审核并发送", exact: true }))
    .not.toBeInTheDocument();
});
test("opens the unified editor and switches identity at narrow width without losing draft", async () => {
  await page.viewport(390, 844);
  mount();
  await createUserMode();
  await expect.element(page.getByRole("button", { name: /^个人账号 \(/ })).toBeVisible();
  await page.getByRole("textbox", { name: "名称", exact: true }).fill("保留用户草稿");
  await page.getByRole("button", { name: "回答身份 (用户身份)", exact: true }).click();
  await page.getByRole("button", { name: "机器人身份", exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: "飞书机器人 (选择飞书机器人)", exact: true }))
    .toBeVisible();
  await page.getByRole("button", { name: "回答身份 (机器人身份)", exact: true }).click();
  await page.getByRole("button", { name: "用户身份", exact: true }).click();
  await expect
    .element(page.getByRole("textbox", { name: "名称", exact: true }))
    .toHaveValue("保留用户草稿");
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  await page.screenshot({
    path: "/Users/bytedance/paseo/lark-unified-identity-editor-narrow-20261211.png",
    fullPage: false,
  });
});

test("shows bot and user modes together and edits the existing user identity", async () => {
  state.botModes = [
    {
      id: "bot-mode",
      name: "机器人替身",
      enabled: false,
      botId: "bot",
      delaySeconds: 0,
      privateScan: { enabled: false },
      autoArchiveAgent: false,
    } as LarkSubstituteMode,
  ];
  state.client.manageLarkUserIdentity.mockResolvedValue({
    accounts: [account],
    modes: [mode],
    error: null,
  });
  mount();
  await expect.element(page.getByText("机器人替身", { exact: true })).toBeVisible();
  await expect.element(page.getByText("测试替身", { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "扫码登录", exact: true }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "编辑", exact: true }).nth(1).click();
  await expect
    .element(page.getByRole("button", { name: "回答身份 (用户身份)", exact: true }))
    .toBeDisabled();
  await expect
    .element(page.getByRole("textbox", { name: "名称", exact: true }))
    .toHaveValue("测试替身");
});

test("imports an account on the add page and returns to the refreshed list", async () => {
  let imported = false;
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => {
    if (action.op === "import") imported = true;
    return { accounts: imported ? [account] : [], modes: [], error: null };
  });
  mount();
  await page.getByRole("button", { name: "添加个人账号", exact: true }).click();
  await page.getByLabelText("个人账号 Cookie", { exact: true }).fill("fixture-cookie");
  await page.getByRole("button", { name: "导入并连接", exact: true }).click();
  await expect.element(page.getByText("本人", { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "扫码登录", exact: true }))
    .not.toBeInTheDocument();
  expect(state.client.manageLarkUserIdentity).toHaveBeenCalledWith({
    op: "import",
    region: "feishu",
    cookie: "fixture-cookie",
  });
});

test("completed QR login returns to the account list", async () => {
  let loggedIn = false;
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => {
    if (action.op === "login_poll") loggedIn = true;
    return {
      accounts: loggedIn ? [account] : [],
      modes: [],
      error: null,
      ...(["login_start", "login_poll"].includes(action.op)
        ? {
            login: {
              id: "qr",
              region: "feishu",
              state: loggedIn ? "success" : "waiting",
              expiresAt: Date.now() + 120000,
              qrContent: "https://example.test/qr",
              message: "扫码确认",
            },
          }
        : {}),
    };
  });
  mount();
  await page.getByRole("button", { name: "添加个人账号", exact: true }).click();
  await page.getByRole("button", { name: "扫码登录", exact: true }).click();
  await expect.element(page.getByText("本人", { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "添加个人账号", exact: true }))
    .toBeVisible();
});

test("leaving the add page cancels a pending QR login", async () => {
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => ({
    accounts: [],
    modes: [],
    error: null,
    ...(action.op === "login_start"
      ? {
          login: {
            id: "pending",
            region: "feishu",
            state: "waiting",
            expiresAt: Date.now() + 120000,
            message: "等待扫码",
          },
        }
      : {}),
  }));
  mount();
  await page.getByRole("button", { name: "添加个人账号", exact: true }).click();
  await page.getByRole("button", { name: "扫码登录", exact: true }).click();
  await expect.element(page.getByText("等待扫码", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "返回列表", exact: true }).click();
  await expect
    .poll(() =>
      state.client.manageLarkUserIdentity.mock.calls.some(
        ([action]) => action.op === "login_cancel" && action.loginId === "pending",
      ),
    )
    .toBe(true);
});

test("failed account import keeps the add page and its error", async () => {
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => ({
    accounts: [],
    modes: [],
    error: action.op === "import" ? "凭证已失效" : null,
  }));
  mount();
  await page.getByRole("button", { name: "添加个人账号", exact: true }).click();
  await page.getByLabelText("个人账号 Cookie", { exact: true }).fill("fixture-cookie");
  await page.getByRole("button", { name: "导入并连接", exact: true }).click();
  await expect.element(page.getByText("凭证已失效", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "扫码登录", exact: true })).toBeVisible();
});

test("user mode enable and delete actions use the user identity endpoint", async () => {
  state.client.manageLarkUserIdentity.mockResolvedValue({
    accounts: [account],
    modes: [mode],
    error: null,
  });
  mount();
  await page.getByRole("switch", { name: "测试替身是否启用", exact: true }).click();
  await expect
    .poll(
      () =>
        state.client.manageLarkUserIdentity.mock.calls.find(
          ([action]) => action.op === "set_enabled",
        )?.[0],
    )
    .toEqual({ op: "set_enabled", modeId: mode.id, enabled: true });
  await page.getByRole("button", { name: "删除", exact: true }).click();
  await expect
    .poll(() =>
      state.client.manageLarkUserIdentity.mock.calls.some(
        ([action]) => action.op === "delete" && action.modeId === mode.id,
      ),
    )
    .toBe(true);
});

test.each([320, 1280])("personal account and unified mode lists fit at %s px", async (width) => {
  await page.viewport(width, 1000);
  state.client.manageLarkUserIdentity.mockResolvedValue({
    accounts: [account],
    modes: [mode],
    error: null,
  });
  mount();
  await expect.element(page.getByText("测试替身", { exact: true })).toBeVisible();
  expect(
    page.getByText("测试替身", { exact: true }).element().getBoundingClientRect().height,
  ).toBeLessThan(40);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
  await page.screenshot({
    path: `/Users/bytedance/paseo/lark-unified-identity-list-${width}-20261211.png`,
  });
});

test("opens a separate searchable personal chat page, copies IDs and preserves the editor draft", async () => {
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => ({
    accounts: [account],
    modes: [],
    error: null,
    ...(action.op === "chats"
      ? {
          chats: [
            {
              id: "10",
              name: "张弛",
              type: "private",
              memberCount: 2,
              updatedAt: "2026-12-11T08:00:00.000Z",
            },
            { id: "20", name: "结算讨论群", type: "group", memberCount: 10 },
          ],
          chatQuery: {
            complete: true,
            missingTimeCount: 0,
            startTime: action.startTime,
            endTime: action.endTime,
          },
        }
      : {}),
  }));
  mount();
  await createUserMode();
  await page.getByRole("textbox", { name: "名称", exact: true }).fill("保留我的配置");
  await page.getByRole("button", { name: "读取个人会话列表", exact: true }).click();
  await expect.element(page.getByText("个人会话列表", { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("textbox", { name: "名称", exact: true }))
    .not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: /^回答身份 \(/ })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "读取会话", exact: true }).click();
  await expect.element(page.getByText("张弛", { exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: "按名称搜索", exact: true }).fill("张");
  await expect.element(page.getByText("结算讨论群", { exact: true })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "复制张弛的会话 ID", exact: true }).click();
  expect(state.copy).toHaveBeenCalledWith("10");
  await page.screenshot({
    path: "/Users/bytedance/paseo/lark-personal-chat-directory-20261211.png",
    fullPage: false,
  });
  await page.getByRole("button", { name: "返回替身配置", exact: true }).click();
  await expect
    .element(page.getByRole("textbox", { name: "名称", exact: true }))
    .toHaveValue("保留我的配置");
});

function mountDirectory() {
  mount(
    <LarkUserChatDirectory
      accountId="personal"
      accountName="本人"
      connected
      request={state.client.manageLarkUserIdentity}
      onLoaded={noop}
      onBack={noop}
    />,
  );
}
test("sends explicit local time bounds and distinguishes an empty result from loading", async () => {
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => ({
    accounts: [],
    modes: [],
    error: null,
    chats: [],
    chatQuery: {
      complete: true,
      missingTimeCount: 1,
      startTime: action.startTime,
      endTime: action.endTime,
    },
  }));
  mountDirectory();
  await page.getByRole("textbox", { name: "开始时间", exact: true }).fill("2026-12-10 09:00");
  await page.getByRole("textbox", { name: "结束时间", exact: true }).fill("2026-12-11 18:00");
  await page.getByRole("button", { name: "读取会话", exact: true }).click();
  expect(state.client.manageLarkUserIdentity).toHaveBeenCalledWith({
    op: "chats",
    accountId: "personal",
    background: true,
    startTime: new Date("2026-12-10T09:00").toISOString(),
    endTime: new Date("2026-12-11T18:00").toISOString(),
  });
  await expect
    .element(page.getByText("指定范围内没有可读取的会话。", { exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByText("另有 1 个会话缺少活跃时间，未计入时间范围结果。", { exact: true }))
    .toBeVisible();
});
test("shows page progress and cancels the matching background query", async () => {
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => ({
    accounts: [],
    modes: [],
    error: null,
    chatQuery: {
      complete: false,
      missingTimeCount: 0,
      queryId: "query-1",
      progress: {
        stage: action.cancel ? "cancelled" : "feed",
        pages: 147,
        discovered: 13128,
        processed: 147,
        total: 0,
      },
    },
  }));
  mountDirectory();
  await page.getByRole("button", { name: "读取会话", exact: true }).click();
  await expect
    .element(page.getByText("正在读取目录：147 页，已发现 13128 个会话。", { exact: true }))
    .toBeVisible();
  await page.getByRole("button", { name: "取消读取", exact: true }).click();
  expect(state.client.manageLarkUserIdentity).toHaveBeenCalledWith(
    expect.objectContaining({
      op: "chats",
      accountId: "personal",
      queryId: "query-1",
      cancel: true,
    }),
  );
  await expect.element(page.getByRole("button", { name: "读取会话", exact: true })).toBeEnabled();
  await expect.element(page.getByText("已取消本次读取。", { exact: true })).toBeVisible();
  await page.screenshot({ path: "/Users/bytedance/paseo/lark-directory-cancelled-20261212.png" });
});
test("polls a background directory until the complete result arrives", async () => {
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => ({
    accounts: [],
    modes: [],
    error: null,
    chats: action.queryId
      ? [{ id: "10", name: "查询完成", type: "group", memberCount: 2 }]
      : undefined,
    chatQuery: {
      complete: !!action.queryId,
      missingTimeCount: 0,
      queryId: "query-1",
      progress: {
        stage: action.queryId ? "complete" : "details",
        pages: 147,
        discovered: 13128,
        processed: 100,
        total: 13128,
      },
    },
  }));
  mountDirectory();
  await page.getByRole("button", { name: "读取会话", exact: true }).click();
  await expect
    .element(page.getByText("正在读取会话详情：100 / 13128。", { exact: true }))
    .toBeVisible();
  await expect.element(page.getByText("查询完成", { exact: true })).toBeVisible();
  expect(state.client.manageLarkUserIdentity).toHaveBeenCalledTimes(2);
});
test("cancels a late-created query after the user stops waiting for its initial response", async () => {
  let finish!: (value: object) => void;
  state.client.manageLarkUserIdentity.mockImplementation((action) =>
    action.cancel
      ? Promise.resolve({ accounts: [], modes: [], error: null })
      : new Promise((resolve) => {
          finish = resolve;
        }),
  );
  mountDirectory();
  await page.getByRole("button", { name: "读取会话", exact: true }).click();
  await page.getByRole("button", { name: "取消读取", exact: true }).click();
  finish({
    accounts: [],
    modes: [],
    error: null,
    chatQuery: { complete: false, queryId: "late", missingTimeCount: 0 },
  });
  await expect.poll(() => state.client.manageLarkUserIdentity.mock.calls.length).toBe(2);
  expect(state.client.manageLarkUserIdentity).toHaveBeenLastCalledWith(
    expect.objectContaining({ queryId: "late", cancel: true }),
  );
  await expect.element(page.getByRole("button", { name: "读取会话", exact: true })).toBeEnabled();
});
test("stops loading with a visible error when the host disconnects", async () => {
  let finish!: (value: object) => void;
  state.client.manageLarkUserIdentity.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  function ConnectionFlow() {
    const [connected, setConnected] = useState(true);
    const disconnect = useCallback(() => setConnected(false), []);
    return (
      <>
        <button type="button" onClick={disconnect}>
          断开主机
        </button>
        <LarkUserChatDirectory
          accountId="personal"
          accountName="本人"
          connected={connected}
          request={state.client.manageLarkUserIdentity}
          onLoaded={noop}
          onBack={noop}
        />
      </>
    );
  }
  mount(<ConnectionFlow />);
  await page.getByRole("button", { name: "读取会话", exact: true }).click();
  await page.getByRole("button", { name: "断开主机", exact: true }).click();
  try {
    await expect
      .element(page.getByText("主机连接已变化，读取已停止，请重新连接后重试。", { exact: true }))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "取消读取", exact: true }))
      .not.toBeInTheDocument();
  } finally {
    finish({
      accounts: [],
      modes: [],
      error: null,
      chats: [],
      chatQuery: { complete: true, missingTimeCount: 0 },
    });
  }
});
test("renders at most one page for 13128 chats while searching all loaded names", async () => {
  state.client.manageLarkUserIdentity.mockResolvedValue({
    accounts: [],
    modes: [],
    error: null,
    chats: Array.from({ length: 13128 }, (_, index) => ({
      id: String(index + 10),
      name: `群${index}`,
      type: "group",
      memberCount: 2,
    })),
    chatQuery: { complete: true, missingTimeCount: 0 },
  });
  mountDirectory();
  await page.getByRole("button", { name: "读取会话", exact: true }).click();
  await expect
    .element(page.getByText("共 13128 个会话，显示 13128 个", { exact: true }))
    .toBeVisible();
  expect(document.querySelectorAll("[aria-label^='复制'][aria-label$='的会话 ID']")).toHaveLength(
    100,
  );
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await expect.element(page.getByText("群100", { exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: "按名称搜索", exact: true }).fill("群13127");
  await expect.element(page.getByText("群13127", { exact: true })).toBeVisible();
  expect(document.querySelectorAll("[aria-label^='复制'][aria-label$='的会话 ID']")).toHaveLength(
    1,
  );
  await page.screenshot({
    path: "/Users/bytedance/paseo/lark-directory-large-search-20261212.png",
  });
});
test.each(["2026-02-30 09:00", "wrong", "2026-12-12 09:00"])(
  "rejects invalid/reversed range %s without requesting chats",
  async (start) => {
    mountDirectory();
    await page.getByRole("textbox", { name: "开始时间", exact: true }).fill(start);
    await page.getByRole("textbox", { name: "结束时间", exact: true }).fill("2026-12-11 09:00");
    await page.getByRole("button", { name: "读取会话", exact: true }).click();
    expect(state.client.manageLarkUserIdentity).not.toHaveBeenCalled();
    await expect.element(page.getByText(/开始时间.*(无效|有效|早于)/)).toBeVisible();
  },
);
test("rejects a legacy daemon response that silently ignores time bounds", async () => {
  state.client.manageLarkUserIdentity.mockResolvedValue({
    accounts: [],
    modes: [],
    error: null,
    chats: [{ id: "10", name: "不应显示", type: "private", memberCount: 2 }],
  });
  mountDirectory();
  await page.getByRole("button", { name: "读取会话", exact: true }).click();
  await expect
    .element(
      page.getByText("当前 daemon 未确认完整的时间范围查询，请更新 daemon 后重试。", {
        exact: true,
      }),
    )
    .toBeVisible();
  await expect.element(page.getByText("不应显示", { exact: true })).not.toBeInTheDocument();
});
test("discards a pending request when the time range changes", async () => {
  let finish!: (value: object) => void;
  state.client.manageLarkUserIdentity.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  mountDirectory();
  await page.getByRole("button", { name: "读取会话", exact: true }).click();
  await page.getByRole("textbox", { name: "开始时间", exact: true }).fill("2026-12-10 09:00");
  finish({
    accounts: [],
    modes: [],
    error: null,
    chats: [{ id: "10", name: "旧结果", type: "private", memberCount: 2 }],
    chatQuery: { complete: true, missingTimeCount: 0 },
  });
  await expect.element(page.getByRole("button", { name: "读取会话", exact: true })).toBeEnabled();
  await expect.element(page.getByText("旧结果", { exact: true })).not.toBeInTheDocument();
});

test.each([320, 1280])(
  "personal chat directory fits at %s px and labels unresolved private names",
  async (width) => {
    await page.viewport(width, 1000);
    state.client.manageLarkUserIdentity.mockResolvedValue({
      accounts: [],
      modes: [],
      error: null,
      chats: [
        {
          id: "7707449809967303948",
          name: "未读取到对方姓名",
          nameResolved: false,
          type: "private",
          memberCount: 2,
        },
      ],
      chatQuery: { complete: true, missingTimeCount: 0 },
    });
    mountDirectory();
    await page.getByRole("button", { name: "读取会话", exact: true }).click();
    await expect.element(page.getByText("未读取到对方姓名", { exact: true })).toBeVisible();
    await expect.element(page.getByText("private", { exact: true })).not.toBeInTheDocument();
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
    await page.screenshot({
      path: `/Users/bytedance/paseo/lark-personal-chat-directory-${width}-20261211.png`,
    });
  },
);
test("reports chat read errors without displaying an empty success result", async () => {
  state.client.manageLarkUserIdentity.mockRejectedValue(new Error("个人账号连接已失效"));
  mountDirectory();
  await page.getByRole("button", { name: "读取会话", exact: true }).click();
  await expect.element(page.getByText("个人账号连接已失效", { exact: true })).toBeVisible();
  await expect
    .element(page.getByText("指定范围内没有可读取的会话。", { exact: true }))
    .not.toBeInTheDocument();
});
test("does not claim copying an ID succeeded when the clipboard rejects it", async () => {
  state.copy.mockResolvedValueOnce(false);
  state.client.manageLarkUserIdentity.mockResolvedValue({
    accounts: [],
    modes: [],
    error: null,
    chats: [{ id: "10", name: "同事", type: "private", memberCount: 2 }],
    chatQuery: { complete: true, missingTimeCount: 0 },
  });
  mountDirectory();
  await page.getByRole("button", { name: "读取会话", exact: true }).click();
  await page.getByRole("button", { name: "复制同事的会话 ID", exact: true }).click();
  await expect
    .element(page.getByText("复制失败，可长按会话 ID 手动复制。", { exact: true }))
    .toBeVisible();
});
