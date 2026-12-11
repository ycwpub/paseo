import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { LarkUserIdentityPanel } from "./lark-user-identity-panel";
import { LarkSubstituteModeSection } from "./lark-substitute-mode-section";
import {
  LarkUserModeInputSchema,
  type LarkUserMode,
  type LarkUserTask,
} from "@getpaseo/protocol/channel/lark/user-identity";
import { I18nextProvider } from "react-i18next";
import { i18n } from "@/i18n/i18next";

const state = vi.hoisted(() => ({ capable: true, client: { manageLarkUserIdentity: vi.fn() } }));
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
vi.mock("@/components/settings/headings/settings-section", () => ({
  SettingsSection: ({ children }: import("react").PropsWithChildren) => children,
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: () => state.capable,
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
  useLarkSubstituteModes: () => ({ modes: [], isLoading: false, isMutating: false }),
}));
vi.mock("./lark-substitute-mode-row", () => ({ LarkSubstituteModeRow: () => null }));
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
  state.client.manageLarkUserIdentity.mockReset();
  state.client.manageLarkUserIdentity.mockResolvedValue({ accounts: [], modes: [], error: null });
});
afterEach(() => {
  flushSync(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
});
function mount(children = <LarkUserIdentityPanel serverId="host" />) {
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
test("gates older daemons without making personal identity requests", async () => {
  state.capable = false;
  mount();
  await expect
    .element(page.getByText("更新 Paseo daemon 后可使用用户身份替身。", { exact: true }))
    .toBeVisible();
  expect(state.client.manageLarkUserIdentity).not.toHaveBeenCalled();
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
  await page.getByRole("button", { name: "扫码登录" }).click();
  await expect.element(page.getByText("请用飞书 App 扫码", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "取消登录" }).click();
  expect(state.client.manageLarkUserIdentity).toHaveBeenCalledWith({
    op: "login_cancel",
    loginId: "attempt",
  });
  await page.getByRole("button", { name: "创建用户身份替身" }).click();
  await expect.element(page.getByText("先审核后发送", { exact: true })).toBeVisible();
  await expect.element(page.getByText("默认停用；保存后手动启用。", { exact: true })).toBeVisible();
});

const account = {
  id: "personal",
  userId: "1",
  name: "本人",
  region: "feishu",
  version: 1,
  state: "connected",
  error: null,
  updatedAt: "now",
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
  createdAt: "now",
  updatedAt: "now",
};
const noop = () => undefined;
const noBots: [] = [];
test("saves a Project-bound paused mode with an editable rule tree", async () => {
  state.client.manageLarkUserIdentity.mockResolvedValue({
    accounts: [account],
    modes: [],
    error: null,
  });
  mount();
  await page.getByRole("button", { name: "创建用户身份替身", exact: true }).click();
  await page.getByRole("textbox", { name: "名称", exact: true }).fill("项目替身");
  await page.getByRole("button", { name: /^Project \(/ }).click();
  await page.getByRole("button", { name: "隔离项目", exact: true }).click();
  await page.getByRole("button", { name: "添加条件", exact: true }).nth(0).click();
  await page.getByRole("button", { name: "折叠条件", exact: true }).click();
  await page.getByRole("button", { name: "展开条件", exact: true }).click();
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
    createdAt: "now",
    updatedAt: "now",
  };
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => {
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
  await page.getByRole("button", { name: "任务 测试替身", exact: true }).click();
  await page.getByRole("button", { name: "待审核 · 同事 · /ai 问题", exact: true }).click();
  await page.getByRole("textbox", { name: "回答草稿", exact: true }).fill("人工确认的回答");
  await page.getByRole("button", { name: "审核并发送", exact: true }).click();
  await expect.element(page.getByText("发送消息 ID：999", { exact: true })).toBeVisible();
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

test("selects user identity from the existing substitute section at narrow width", async () => {
  await page.viewport(390, 844);
  mount(
    <LarkSubstituteModeSection
      serverId="host"
      bots={noBots}
      directory={null}
      onCreate={noop}
      onEdit={noop}
      onOpenTasks={noop}
    />,
  );
  await page.getByRole("button", { name: "替身身份 (机器人身份)", exact: true }).click();
  await page.getByRole("button", { name: "用户身份", exact: true }).click();
  await expect.element(page.getByRole("button", { name: "扫码登录", exact: true })).toBeVisible();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  await page.screenshot({ path: "/private/tmp/paseo-personal-identity-narrow-20261211.png" });
});
