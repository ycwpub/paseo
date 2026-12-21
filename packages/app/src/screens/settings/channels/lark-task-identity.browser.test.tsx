import { flushSync } from "react-dom";
import { useCallback, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { I18nextProvider } from "react-i18next";
import { i18n } from "@/i18n/i18next";
import { LarkTaskIdentityFields } from "./lark-task-identity-fields";
import { LarkSubstituteReplyChatFields } from "./lark-substitute-reply-chat-fields";
import { LarkChatDirectoryField } from "./lark-directory-fields";
import { UserRuleRow } from "./lark-substitute-rule-list-editor";
import type { LarkSubstituteAudienceUserRule } from "@getpaseo/protocol/messages";
import { LarkTaskIdentityDetails } from "./lark-task-identity-details";
import { LarkTaskMessageContent } from "./lark-task-message-content";
import { LarkUnifiedSubstituteEditor } from "./lark-unified-substitute-editor";
import { LarkGroupMessageProcessorEditor } from "./lark-group-message-processor-editor";
import { useLarkTaskDirectory } from "./use-lark-task-directory";
import { taskFormIdentities } from "./lark-task-identity-form";
import {
  buildSubstituteModeInput,
  createSubstituteModeFormState,
} from "./lark-substitute-mode-form-model";
import { LarkRuleTreeEditor } from "./lark-rule-tree-editor";
import { migrateLarkTriggerRules } from "@getpaseo/protocol/channel/lark/trigger-rules";
import type {
  LarkChannelBotStatus,
  LarkRuleTree,
  LarkDirectoryChat,
} from "@getpaseo/protocol/messages";
import { LarkUserAccountSchema } from "@getpaseo/protocol/channel/lark/user-identity";
import type {
  LarkTaskIdentityDelivery,
  LarkTaskIdentitySnapshot,
} from "@getpaseo/protocol/channel/lark/task-identity";

const state = vi.hoisted(() => ({
  groupDirectorySupported: false,
  groupSearchSupported: false,
  contactSearchSupported: false,
  client: { manageLarkUserIdentity: vi.fn() },
  resolveUsers: vi.fn(async () => []),
  resolveChats: vi.fn(async (): Promise<LarkDirectoryChat[]> => []),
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
  useHostFeature: (_serverId: string, feature: string) => {
    if (feature === "larkPersonalGroupSearch") return state.groupSearchSupported;
    if (feature === "larkPersonalContactSearch") return state.contactSearchSupported;
    return feature !== "larkPersonalGroupDirectory" || state.groupDirectorySupported;
  },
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
  await page.viewport(1280, 1000);
  await i18n.changeLanguage("zh-CN");
  state.groupDirectorySupported = false;
  state.groupSearchSupported = false;
  state.contactSearchSupported = false;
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

function MessageRuleDefaultHarness({ label, groupOnly }: { label: string; groupOnly: boolean }) {
  const [tree, setTree] = useState<LarkRuleTree | null>({
    id: "message-root",
    type: "and",
    children: [
      {
        id: "existing-ai",
        type: "leaf",
        scope: "message",
        rule: { id: "existing-ai-rule", type: "ai", description: "回答结算问题" },
      },
      {
        id: "existing-python",
        type: "leaf",
        scope: "message",
        rule: { id: "existing-python-rule", type: "python", script: "result = False" },
      },
    ],
  });
  return (
    <>
      <LarkRuleTreeEditor
        label={label}
        hint="消息条件"
        stage="message"
        groupOnly={groupOnly}
        tree={tree}
        onChange={setTree}
      />
      <output data-testid="message-default-tree">{JSON.stringify(tree)}</output>
    </>
  );
}

test.each([
  { label: "消息白名单", groupOnly: false },
  { label: "消息黑名单", groupOnly: false },
  { label: "消息白名单", groupOnly: true },
  { label: "消息黑名单", groupOnly: true },
])("adds a regex child to $label with groupOnly=$groupOnly", async ({ label, groupOnly }) => {
  mount(<MessageRuleDefaultHarness label={label} groupOnly={groupOnly} />);
  await page.getByRole("button", { name: "添加子条件", exact: true }).click();
  const trigger = page.getByRole("button", { name: "匹配方式 (正则表达式)", exact: true });
  await expect.element(trigger).toBeVisible();
  const pattern = page.getByRole("textbox", { name: "例如：^研发.*问题$", exact: true });
  await expect.element(pattern).toHaveValue("");
  await trigger.click();
  const regexOption = page
    .getByRole("dialog")
    .getByRole("button", { name: "正则表达式", exact: true });
  await expect.element(regexOption).toBeVisible();
  const firstOption = document.querySelector('[data-combobox-option-index="0"]');
  expect(firstOption?.textContent).toContain("正则表达式");
  await regexOption.click();
  await pattern.fill("^结算.*问题$");
  await page.getByTestId("lark-rule-toggle-message-root").click();
  await page.getByTestId("lark-rule-toggle-message-root").click();
  await expect.element(pattern).toHaveValue("^结算.*问题$");
  const saved = JSON.parse(page.getByTestId("message-default-tree").element().textContent!);
  expect(saved.children.map((node: { rule: object }) => node.rule)).toMatchObject([
    { type: "ai", description: "回答结算问题" },
    { type: "python", script: "result = False" },
    { type: "regex", pattern: "^结算.*问题$" },
  ]);
});

test.each([
  {
    title: "群",
    identity: "结算告警群（7663111815336873258）",
    tree: {
      id: "named",
      type: "leaf",
      scope: "conversation",
      rule: {
        id: "group",
        type: "group",
        chatId: "7663111815336873258",
        groupId: null,
        name: "结算告警群",
      },
    } as LarkRuleTree,
  },
  {
    title: "用户",
    identity: "张三（7123456789）",
    tree: {
      id: "named",
      type: "leaf",
      scope: "user",
      rule: { id: "user", type: "user_open_id", openId: "7123456789", name: "张三", email: null },
    } as LarkRuleTree,
  },
  {
    title: "机器人",
    identity: "告警机器人（cli_alert）",
    tree: {
      id: "named",
      type: "leaf",
      scope: "user",
      rule: { id: "bot", type: "bot_app_id", appId: "cli_alert" },
    } as LarkRuleTree,
  },
])("shows $title name and ID in expanded and collapsed rules", async ({ tree, identity }) => {
  mount(
    <LarkRuleTreeEditor
      label="用户/群白名单"
      hint="按身份显示名称"
      tree={tree}
      stage="audience"
      appId="personal_account"
      users={[]}
      chats={[]}
      bots={[{ appId: "cli_alert", name: "本地别名", bot: { name: "告警机器人" } }]}
      resolveChats={state.resolveChats}
      resolveUsers={state.resolveUsers}
      onChange={noop}
    />,
  );
  await expect.element(page.getByText(identity, { exact: true }).first()).toBeVisible();
  await page.getByTestId("lark-rule-toggle-named").click();
  await expect.element(page.getByTestId("lark-rule-summary-named")).toHaveTextContent(identity);
  await page.getByTestId("lark-rule-toggle-named").click();
  await expect.element(page.getByText(identity, { exact: true }).first()).toBeVisible();
});
function TriggerTreeHarness() {
  const [form, setForm] = useState(() =>
    migrateLarkTriggerRules({
      ...createSubstituteModeFormState(null, bots),
      name: "工作替身",
      botId: "bot-a",
      provider: "codex",
      model: "gpt",
      cwd: "/tmp",
      listenChats: ["oc-group"],
      triggerPrefix: "/ai",
      audienceAllowTree: {
        id: "all",
        type: "leaf" as const,
        scope: "conversation" as const,
        rule: { id: "all", type: "all" as const },
      },
    }),
  );
  const [saved, setSaved] = useState("");
  const updateMessageTree = useCallback(
    (messageAllowTree: LarkRuleTree | null) => setForm({ ...form, messageAllowTree }),
    [form],
  );
  const save = useCallback(
    () => setSaved(JSON.stringify(buildSubstituteModeInput({ form, selectedBot: bots[0]! }))),
    [form],
  );
  return (
    <>
      <LarkTaskIdentityFields form={form} bots={bots} accounts={accounts} onChange={setForm} />
      <LarkRuleTreeEditor
        label="消息白名单"
        hint="正文条件"
        stage="message"
        tree={form.messageAllowTree ?? null}
        onChange={updateMessageTree}
      />
      <button type="button" onClick={save}>
        保存条件
      </button>
      <div data-testid="saved-rules">{saved}</div>
    </>
  );
}

test("migrated prefix is edited and saved through the message whitelist", async () => {
  mount(<TriggerTreeHarness />);
  const script = page.getByRole("textbox").first();
  await expect.element(script).toHaveValue('result = message_text.strip().startswith("/ai")');
  await script.fill('result = "工作" in message_text');
  await page.getByRole("button", { name: "保存条件" }).click();
  const saved = page.getByTestId("saved-rules");
  await expect.element(saved).toHaveTextContent('"triggerPrefix":""');
  await expect.element(saved).toHaveTextContent('"listenChats":[]');
  await expect.element(saved).toHaveTextContent("oc-group");
  await expect.element(saved).toHaveTextContent("工作");
  await expect.element(saved).not.toHaveTextContent("startswith");
});

function IdentityHarness() {
  const [form, setForm] = useState(() => ({
    ...createSubstituteModeFormState(null, bots),
    name: "保留业务配置",
    listenChats: ["oc-group"],
    audienceAllowTree: {
      id: "all",
      type: "leaf" as const,
      scope: "conversation" as const,
      rule: { id: "all", type: "all" as const },
    },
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
      <div data-testid="identities">
        {JSON.stringify({ read: form.readIdentity, reply: form.replyIdentity })}
      </div>
      <div data-testid="business-name">{form.name}</div>
      <div data-testid="audience-tree">{JSON.stringify(form.audienceAllowTree)}</div>
      <div data-testid="chat-names">
        {directory.directory?.chats.map((chat) => chat.name).join(",")}
      </div>
      <button type="button" onClick={resolvePersonalChats}>
        解析个人群
      </button>
    </>
  );
}

function SubstituteReplyHarness() {
  const [form, setForm] = useState(() => ({
    ...createSubstituteModeFormState(null, bots),
    name: "用户监听替身",
    provider: "codex",
    model: "gpt",
    cwd: "/tmp",
  }));
  const [saved, setSaved] = useState("");
  const save = useCallback(() => {
    setSaved(JSON.stringify(buildSubstituteModeInput({ form, selectedBot: bots[0]! })));
  }, [form]);
  return (
    <>
      <LarkTaskIdentityFields
        allowBotReply
        form={form}
        bots={bots}
        accounts={accounts}
        onChange={setForm}
      />
      <LarkSubstituteReplyChatFields
        form={form}
        bots={bots}
        chats={[]}
        resolveChats={state.resolveChats}
        onChange={setForm}
      />
      <button type="button" onClick={save}>
        保存替身身份
      </button>
      <div data-testid="saved-substitute">{saved}</div>
      <div data-testid="reply-form">{JSON.stringify(form)}</div>
    </>
  );
}

test("substitute reads as user and saves automatic bot replies without mappings", async () => {
  mount(<SubstituteReplyHarness />);
  await page.getByRole("button", { name: /^身份 \(/ }).click();
  await page.getByText("用户 · 张同学", { exact: true }).click();
  await page.getByRole("button", { name: /^回答身份 \(/ }).click();
  await page.getByText("机器人 · 结算机器人", { exact: true }).click();
  await expect.element(page.getByText("机器人自动回答", { exact: true })).toBeVisible();
  await expect.element(page.getByText(/群消息在原群回答/)).toBeVisible();
  await expect.element(page.getByRole("button", { name: "添加映射" })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "保存替身身份" }).click();
  await expect
    .element(page.getByTestId("saved-substitute"))
    .toHaveTextContent('"replyIdentity":{"type":"bot","botId":"bot-a"}');
  await expect
    .element(page.getByTestId("saved-substitute"))
    .toHaveTextContent('"replyChatBindings":[]');
  expect(state.resolveChats).not.toHaveBeenCalled();
  await page.getByRole("button", { name: /^回答身份 \(/ }).click();
  await page.getByRole("button", { name: "用户 · 张同学", exact: true }).click();
  await expect.element(page.getByText("机器人自动回答", { exact: true })).not.toBeInTheDocument();
});

test("the actual substitute editor exposes bot reply only for a user reader", async () => {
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
  const rounds = page.getByRole("textbox", { name: "机器人、用户最大对话轮次", exact: true });
  await expect.element(rounds).toHaveValue("10");
  await rounds.fill("2");
  await expect.element(page.getByText(/用户新消息不重置计数/)).toBeVisible();
  await expect.element(page.getByRole("button", { name: /^回答身份 \(/ })).not.toBeInTheDocument();
  await page.getByRole("button", { name: /^身份 \(/ }).click();
  await page.getByText("用户 · 张同学", { exact: true }).click();
  await page.getByRole("button", { name: /^回答身份 \(/ }).click();
  await page.getByText("机器人 · 结算机器人", { exact: true }).click();
  await expect.element(page.getByText("机器人自动回答", { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "添加映射", exact: true }))
    .not.toBeInTheDocument();
  await expect.element(page.getByText("用户/群白名单", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^身份 \(/ }).click();
  await page.getByRole("button", { name: "机器人 · 结算机器人", exact: true }).click();
  await expect.element(page.getByRole("button", { name: /^回答身份 \(/ })).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "添加映射", exact: true }))
    .not.toBeInTheDocument();
  await expect.element(rounds).toHaveValue("2");
});
test("single identity switch restores bot chat IDs and uses only personal chat directory", async () => {
  mount(<IdentityHarness />);
  await expect.element(page.getByRole("button", { name: /^读取身份 \(/ })).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: /^回答身份 \(/ })).not.toBeInTheDocument();
  await page.getByRole("button", { name: /^身份 \(/ }).click();
  await page.getByText("用户 · 张同学", { exact: true }).click();
  await page.getByRole("button", { name: "解析个人群" }).click();
  await expect.element(page.getByTestId("chat-names")).toHaveTextContent("个人测试群");
  await expect.element(page.getByTestId("business-name")).toHaveTextContent("保留业务配置");
  await expect.element(page.getByTestId("identities")).toHaveTextContent(
    JSON.stringify({
      read: { type: "user", accountId: "account-a" },
      reply: { type: "user", accountId: "account-a" },
    }),
  );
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
  await page.getByRole("button", { name: /^身份 \(/ }).click();
  await page.getByText("机器人 · 结算机器人", { exact: true }).click();
  await expect.element(page.getByTestId("identities")).toHaveTextContent(
    JSON.stringify({
      read: { type: "bot", botId: "bot-a" },
      reply: { type: "bot", botId: "bot-a" },
    }),
  );
  await expect.element(page.getByTestId("audience-tree")).toHaveTextContent("oc-group");
  await expect
    .element(page.getByRole("textbox", { name: "监听会话 ID（可选）" }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("textbox", { name: "触发前缀（可选）" }))
    .not.toBeInTheDocument();
});

function SearchHarness({ ruleType = "user_open_id" }: { ruleType?: "user_name" | "user_open_id" }) {
  const [accountId, setAccountId] = useState("account-a");
  const [chatId, setChatId] = useState("");
  const [user, setUser] = useState<LarkSubstituteAudienceUserRule>(
    ruleType === "user_name"
      ? { id: "user-rule", type: "user_name", name: "", openId: null, email: null }
      : { id: "user-rule", type: "user_open_id", openId: "", name: null, email: null },
  );
  const directory = useLarkTaskDirectory({
    serverId: "host",
    supported: true,
    identity: { type: "user", accountId },
    directory: null,
    resolveUsers: state.resolveUsers,
    resolveChats: state.resolveChats,
  });
  const changeAccount = useCallback(() => {
    setAccountId("account-b");
    setChatId("");
  }, []);
  const { resolveChats } = directory;
  const concurrentSearch = useCallback(() => {
    void Promise.all([resolveChats(accountId, "测试群"), resolveChats(accountId, "测试群")]).then(
      ([chats]) => setChatId(chats[0]?.chatId ?? ""),
    );
  }, [accountId, resolveChats]);
  return (
    <>
      <button type="button" onClick={changeAccount}>
        切换账号
      </button>
      <button type="button" onClick={concurrentSearch}>
        并发查群
      </button>
      <LarkChatDirectoryField
        label="搜索群聊"
        appId={accountId}
        chatId={chatId}
        chats={directory.directory?.chats ?? []}
        resolveChats={directory.resolveChats}
        onChange={setChatId}
      />
      <UserRuleRow
        rule={user}
        appId={accountId}
        users={directory.directory?.users ?? []}
        disabled={false}
        groupOnly={false}
        resolveUsers={directory.resolveUsers}
        onChange={setUser}
      />
      <div data-testid="selected-chat">{chatId}</div>
      <div data-testid="selected-user">{"openId" in user ? user.openId : ""}</div>
      <div data-testid="selected-user-email">{"email" in user ? user.email : ""}</div>
      <div data-testid="directory-users">
        {directory.directory?.users.map((contact) => contact.displayName).join(",")}
      </div>
    </>
  );
}
const searchResponse = (chats: object[], groupsOnly?: boolean) => ({
  requestId: "search",
  accounts,
  modes: [],
  error: null,
  chats,
  chatQuery: { complete: true, missingTimeCount: 0, ...(groupsOnly ? { groupsOnly: true } : {}) },
});
test("capable hosts search group names directly and preserve selected labels across queries", async () => {
  state.groupSearchSupported = true;
  state.contactSearchSupported = true;
  state.client.manageLarkUserIdentity.mockImplementation(async (action) =>
    action.op === "chats"
      ? searchResponse(
          action.query === "袁"
            ? [{ id: "456", name: "袁的群", type: "group", memberCount: 0 }]
            : [],
          true,
        )
      : {
          accounts,
          modes: [],
          error: null,
          ...(action.op === "user_search" ? { users: [{ id: "222", name: "张同学" }] } : {}),
        },
  );
  mount(<SearchHarness />);
  await page.getByPlaceholder("输入群名称或群聊 ID").fill("袁");
  await page.getByRole("button", { name: "查询群聊" }).click();
  await expect.element(page.getByTestId("selected-chat")).toHaveTextContent("456");
  expect(
    state.client.manageLarkUserIdentity.mock.calls
      .filter(([a]) => a.op === "chats")
      .map(([a]) => a),
  ).toEqual([{ op: "chats", accountId: "account-a", query: "袁" }]);
  await page.getByPlaceholder("输入用户名、邮箱或用户 ID，从飞书搜索").fill("张同学");
  await page.getByRole("button", { name: "从飞书搜索", exact: true }).click();
  await expect.element(page.getByTestId("selected-user")).toHaveTextContent("222");
  await page.getByPlaceholder("输入群名称或群聊 ID").fill("不存在");
  await page.getByRole("button", { name: "查询群聊" }).click();
  await expect.element(page.getByText("未找到当前身份可见的群聊：不存在")).toBeVisible();
  await expect.element(page.getByTestId("directory-users")).toHaveTextContent("张同学");
  await expect.element(page.getByText("袁的群（456）", { exact: true })).toBeVisible();
});
test("bounded partial group search still selects the returned groups", async () => {
  state.groupSearchSupported = true;
  state.client.manageLarkUserIdentity.mockImplementation(async (action) =>
    action.op === "chats"
      ? {
          ...searchResponse([{ id: "456", name: "部分群", type: "group", memberCount: 2 }], true),
          chatQuery: { complete: false, missingTimeCount: 0, groupsOnly: true },
        }
      : { accounts, modes: [], error: null },
  );
  mount(<SearchHarness />);
  await page.getByPlaceholder("输入群名称或群聊 ID").fill("袁");
  await page.getByRole("button", { name: "查询群聊" }).click();
  await expect.element(page.getByTestId("selected-chat")).toHaveTextContent("456");
});

test("direct group search retries errors and ignores late results after switching accounts", async () => {
  state.groupSearchSupported = true;
  let finish!: (value: unknown) => void;
  let attempts = 0;
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => {
    if (action.op !== "chats") return { accounts, modes: [], error: null };
    if (++attempts === 1) return { ...searchResponse([]), error: "群聊搜索超时，请重试。" };
    if (action.accountId === "account-a")
      return new Promise((resolve) => {
        finish = resolve;
      });
    return searchResponse([{ id: "789", name: "新账号袁的群", type: "group", memberCount: 0 }]);
  });
  mount(<SearchHarness />);
  await page.getByPlaceholder("输入群名称或群聊 ID").fill("袁");
  await page.getByRole("button", { name: "查询群聊" }).click();
  await expect.element(page.getByText("群聊搜索超时，请重试。")).toBeVisible();
  await page.getByRole("button", { name: "查询群聊" }).click();
  await expect.poll(() => !!finish).toBe(true);
  await page.getByRole("button", { name: "切换账号" }).click();
  await page.getByRole("button", { name: "查询群聊" }).click();
  await expect.element(page.getByTestId("selected-chat")).toHaveTextContent("789");
  finish(searchResponse([{ id: "456", name: "旧账号袁的群", type: "group", memberCount: 0 }]));
  await new Promise((resolve) => setTimeout(resolve, 50));
  await expect.element(page.getByTestId("selected-chat")).toHaveTextContent("789");
});
test("concurrent direct group queries reuse a request while contact search completes independently", async () => {
  state.groupSearchSupported = true;
  state.contactSearchSupported = true;
  let finish!: (value: unknown) => void;
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => {
    if (action.op === "chats")
      return new Promise((resolve) => {
        finish = resolve;
      });
    return {
      accounts,
      modes: [],
      error: null,
      ...(action.op === "user_search" ? { users: [{ id: "222", name: "张同学" }] } : {}),
    };
  });
  mount(<SearchHarness />);
  await page.getByRole("button", { name: "并发查群" }).click();
  await expect.poll(() => !!finish).toBe(true);
  await page.getByPlaceholder("输入用户名、邮箱或用户 ID，从飞书搜索").fill("张同学");
  await page.getByRole("button", { name: "从飞书搜索", exact: true }).click();
  await expect.element(page.getByTestId("selected-user")).toHaveTextContent("222");
  finish(searchResponse([{ id: "456", name: "测试群", type: "group", memberCount: 0 }]));
  await expect.element(page.getByTestId("selected-chat")).toHaveTextContent("456");
  expect(
    state.client.manageLarkUserIdentity.mock.calls
      .filter(([a]) => a.op === "chats")
      .map(([a]) => a),
  ).toEqual([{ op: "chats", accountId: "account-a", query: "测试群" }]);
});
test("supported hosts use a group-only directory and reuse it for another search", async () => {
  state.groupDirectorySupported = true;
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => ({
    ...searchResponse([{ id: "456", name: "袁昌旺的群", type: "group", memberCount: 4 }]),
    chatQuery: { complete: true, missingTimeCount: 0, groupsOnly: action.groupsOnly },
  }));
  mount(<SearchHarness />);
  await page.getByPlaceholder("输入群名称或群聊 ID").fill("袁昌旺的");
  await page.getByRole("button", { name: "查询群聊" }).click();
  await expect.element(page.getByTestId("selected-chat")).toHaveTextContent("456");
  await page.getByPlaceholder("输入群名称或群聊 ID").fill("456");
  await page.getByRole("button", { name: "查询群聊" }).click();
  const calls = state.client.manageLarkUserIdentity.mock.calls
    .map(([a]) => a)
    .filter((a) => a.op === "chats");
  expect(calls).toEqual([
    { op: "chats", accountId: "account-a", background: true, groupsOnly: true },
  ]);
});

test("group search completes before a subsequent slow contact search and never replaces the full contact cache", async () => {
  state.groupDirectorySupported = true;
  let finish!: (value: unknown) => void;
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => {
    if (action.op !== "chats") return { accounts, modes: [], error: null };
    if (action.groupsOnly)
      return {
        ...searchResponse([{ id: "456", name: "测试群", type: "group", memberCount: 2 }]),
        chatQuery: { complete: true, missingTimeCount: 0, groupsOnly: true },
      };
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  mount(<SearchHarness />);
  await page.getByPlaceholder("输入群名称或群聊 ID").fill("测试群");
  await page.getByPlaceholder("输入用户名、邮箱或用户 ID，从飞书搜索").fill("张同学");
  await page.getByRole("button", { name: "查询群聊" }).click();
  await page.getByRole("button", { name: "从飞书搜索", exact: true }).click();
  await expect.element(page.getByTestId("selected-chat")).toHaveTextContent("456");
  await expect.poll(() => !!finish).toBe(true);
  expect(page.getByTestId("selected-user").element().textContent).toBe("");
  finish(
    searchResponse([
      { id: "456", name: "测试群", type: "group", memberCount: 2 },
      { id: "555", name: "张同学", type: "private", memberCount: 2, counterpartId: "222" },
    ]),
  );
  await expect.element(page.getByTestId("selected-user")).toHaveTextContent("222");
  await page.getByRole("button", { name: "查询群聊" }).click();
  await expect.element(page.getByTestId("directory-users")).toHaveTextContent("张同学");
  expect(
    state.client.manageLarkUserIdentity.mock.calls.filter(([a]) => a.op === "chats"),
  ).toHaveLength(2);
});

test("a group search shares an in-flight full directory without cancelling the contact search", async () => {
  state.groupDirectorySupported = true;
  let finish!: (value: unknown) => void;
  state.client.manageLarkUserIdentity.mockImplementation(async (action) =>
    action.op === "chats"
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : { accounts, modes: [], error: null },
  );
  mount(<SearchHarness />);
  await page.getByPlaceholder("输入群名称或群聊 ID").fill("测试群");
  await page.getByPlaceholder("输入用户名、邮箱或用户 ID，从飞书搜索").fill("张同学");
  await page.getByRole("button", { name: "从飞书搜索", exact: true }).click();
  await page.getByRole("button", { name: "查询群聊" }).click();
  await expect.poll(() => !!finish).toBe(true);
  finish(
    searchResponse([
      { id: "456", name: "测试群", type: "group", memberCount: 2 },
      { id: "555", name: "张同学", type: "private", memberCount: 2, counterpartId: "222" },
    ]),
  );
  await expect.element(page.getByTestId("selected-chat")).toHaveTextContent("456");
  await expect.element(page.getByTestId("selected-user")).toHaveTextContent("222");
  const calls = state.client.manageLarkUserIdentity.mock.calls
    .map(([a]) => a)
    .filter((a) => a.op === "chats");
  expect(calls).toHaveLength(1);
  expect(calls[0].groupsOnly).toBeUndefined();
});

test("group search rejects a daemon that does not confirm the requested group scope", async () => {
  state.groupDirectorySupported = true;
  state.client.manageLarkUserIdentity.mockResolvedValue(searchResponse([]));
  mount(<SearchHarness />);
  await page.getByPlaceholder("输入群名称或群聊 ID").fill("测试群");
  await page.getByRole("button", { name: "查询群聊" }).click();
  await expect.element(page.getByText(/未确认.*群聊/)).toBeVisible();
});
test("concurrent group requests share a background query and retain group scope on polling", async () => {
  state.groupDirectorySupported = true;
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => ({
    ...searchResponse(
      action.queryId ? [{ id: "456", name: "测试群", type: "group", memberCount: 2 }] : [],
    ),
    chatQuery: {
      groupsOnly: action.groupsOnly,
      complete: !!action.queryId,
      queryId: "group-query",
      missingTimeCount: 0,
      progress: {
        stage: action.queryId ? "complete" : "feed",
        pages: 1,
        discovered: 2,
        processed: 0,
        total: 2,
      },
    },
  }));
  mount(<SearchHarness />);
  await page.getByRole("button", { name: "并发查群" }).click();
  await expect.element(page.getByTestId("selected-chat")).toHaveTextContent("456");
  const calls = state.client.manageLarkUserIdentity.mock.calls
    .map(([a]) => a)
    .filter((a) => a.op === "chats");
  expect(calls).toHaveLength(2);
  expect(calls.every((a) => a.groupsOnly === true)).toBe(true);
  expect(calls[1].queryId).toBe("group-query");
});

test("switching accounts cancels the previous group query with its original scope", async () => {
  state.groupDirectorySupported = true;
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => {
    if (action.op !== "chats") return { accounts, modes: [], error: null };
    if (action.accountId === "account-b")
      return {
        ...searchResponse([{ id: "789", name: "新测试群", type: "group", memberCount: 2 }]),
        chatQuery: { groupsOnly: true, complete: true, missingTimeCount: 0 },
      };
    return {
      ...searchResponse([]),
      chatQuery: {
        groupsOnly: true,
        complete: false,
        queryId: "old-group",
        missingTimeCount: 0,
        progress: {
          stage: action.cancel ? "cancelled" : "feed",
          pages: 1,
          discovered: 2,
          processed: 0,
          total: 2,
        },
      },
    };
  });
  mount(<SearchHarness />);
  await page.getByPlaceholder("输入群名称或群聊 ID").fill("测试群");
  await page.getByRole("button", { name: "查询群聊" }).click();
  await page.getByRole("button", { name: "切换账号" }).click();
  await page.getByRole("button", { name: "查询群聊" }).click();
  await expect.element(page.getByTestId("selected-chat")).toHaveTextContent("789");
  await expect
    .poll(() =>
      state.client.manageLarkUserIdentity.mock.calls.some(
        ([a]) =>
          a.op === "chats" &&
          a.accountId === "account-a" &&
          a.groupsOnly &&
          a.queryId === "old-group" &&
          a.cancel,
      ),
    )
    .toBe(true);
});
test("group search waits for personal directory and selects the group rather than a private chat", async () => {
  let finish!: (value: unknown) => void;
  state.client.manageLarkUserIdentity.mockImplementation(async (action) =>
    action.op === "chats"
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : { requestId: "list", accounts, modes: [], error: null },
  );
  mount(<SearchHarness />);
  expect(
    state.client.manageLarkUserIdentity.mock.calls.filter(([a]) => a.op === "chats"),
  ).toHaveLength(0);
  await page.getByPlaceholder("输入群名称或群聊 ID").fill("袁昌旺的");
  await page.getByRole("button", { name: "查询群聊" }).click();
  await expect.poll(() => !!finish).toBe(true);
  expect(page.getByTestId("selected-chat").element().textContent).toBe("");
  finish(
    searchResponse([
      { id: "555", name: "袁昌旺的私聊", type: "private", memberCount: 2 },
      { id: "456", name: "袁昌旺的群", type: "group", memberCount: 4 },
    ]),
  );
  await expect.element(page.getByTestId("selected-chat")).toHaveTextContent("456");
  expect(state.resolveChats).not.toHaveBeenCalled();
});
test("personal group search displays read failures and lets the user retry", async () => {
  state.client.manageLarkUserIdentity.mockImplementation(async (action) =>
    action.op === "chats"
      ? { ...searchResponse([]), error: "个人账号已过期" }
      : { accounts, modes: [], error: null },
  );
  mount(<SearchHarness />);
  await page.getByPlaceholder("输入群名称或群聊 ID").fill("测试");
  await page.getByRole("button", { name: "查询群聊" }).click();
  await expect.element(page.getByText("个人账号已过期", { exact: true })).toBeVisible();
  state.client.manageLarkUserIdentity.mockImplementation(async () =>
    searchResponse([{ id: "456", name: "测试群", type: "group", memberCount: 2 }]),
  );
  await page.getByRole("button", { name: "查询群聊" }).click();
  await expect.element(page.getByTestId("selected-chat")).toHaveTextContent("456");
});
test("same-name groups require an explicit selection", async () => {
  state.client.manageLarkUserIdentity.mockImplementation(async () =>
    searchResponse([
      { id: "456", name: "测试群一", type: "group", memberCount: 2 },
      { id: "789", name: "测试群二", type: "group", memberCount: 2 },
    ]),
  );
  mount(<SearchHarness />);
  await page.getByPlaceholder("输入群名称或群聊 ID").fill("测试群");
  await page.getByRole("button", { name: "查询群聊" }).click();
  await expect.element(page.getByRole("button", { name: "选择匹配的群聊" })).toBeVisible();
  expect(page.getByTestId("selected-chat").element().textContent).toBe("");
  await page.getByRole("button", { name: "选择匹配的群聊" }).click();
  await page.getByText("测试群二（789）", { exact: true }).click();
  await expect.element(page.getByTestId("selected-chat")).toHaveTextContent("789");
});
test("group and user searches share one background directory query", async () => {
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => {
    if (action.op !== "chats") return { accounts, modes: [], error: null };
    if (!action.queryId)
      return {
        accounts,
        modes: [],
        error: null,
        chatQuery: {
          complete: false,
          queryId: "background-query",
          missingTimeCount: 0,
          progress: { stage: "feed", pages: 1, discovered: 2, processed: 0, total: 2 },
        },
      };
    return searchResponse([
      { id: "456", name: "测试群", type: "group", memberCount: 2 },
      { id: "555", name: "张同学", type: "private", memberCount: 2, counterpartId: "222" },
    ]);
  });
  mount(<SearchHarness />);
  await page.getByPlaceholder("输入群名称或群聊 ID").fill("测试群");
  await page.getByPlaceholder("输入用户名、邮箱或用户 ID，从飞书搜索").fill("张同学");
  await page.getByRole("button", { name: "查询群聊" }).click();
  await page.getByRole("button", { name: "从飞书搜索", exact: true }).click();
  await expect.element(page.getByTestId("selected-chat")).toHaveTextContent("456");
  await expect.element(page.getByTestId("selected-user")).toHaveTextContent("222");
  const calls = state.client.manageLarkUserIdentity.mock.calls
    .map(([action]) => action)
    .filter((action) => action.op === "chats");
  expect(calls.filter((action) => !action.queryId)).toHaveLength(1);
  expect(calls.some((action) => action.queryId === "background-query")).toBe(true);
});
test("group ID search reuses the directory and reports no matching groups", async () => {
  mount(<SearchHarness />);
  await page.getByPlaceholder("输入群名称或群聊 ID").fill("456");
  await page.getByRole("button", { name: "查询群聊" }).click();
  await expect.element(page.getByTestId("selected-chat")).toHaveTextContent("456");
  await page.getByPlaceholder("输入群名称或群聊 ID").fill("不存在");
  await page.getByRole("button", { name: "查询群聊" }).click();
  await expect.element(page.getByText("未找到当前身份可见的群聊：不存在")).toBeVisible();
  expect(
    state.client.manageLarkUserIdentity.mock.calls.filter(([a]) => a.op === "chats"),
  ).toHaveLength(1);
});
test("switching accounts ignores late search results and loads the newly selected account", async () => {
  let finish!: (value: unknown) => void;
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => {
    if (action.op !== "chats") return { accounts, modes: [], error: null };
    if (action.accountId === "account-a")
      return new Promise((resolve) => {
        finish = resolve;
      });
    return searchResponse([{ id: "789", name: "新账号测试群", type: "group", memberCount: 2 }]);
  });
  mount(<SearchHarness />);
  await page.getByPlaceholder("输入群名称或群聊 ID").fill("测试");
  await page.getByRole("button", { name: "查询群聊" }).click();
  await expect.poll(() => !!finish).toBe(true);
  await page.getByRole("button", { name: "切换账号" }).click();
  await page.getByRole("button", { name: "查询群聊" }).click();
  await expect.element(page.getByTestId("selected-chat")).toHaveTextContent("789");
  finish(searchResponse([{ id: "456", name: "旧账号测试群", type: "group", memberCount: 2 }]));
  await new Promise((resolve) => setTimeout(resolve, 100));
  await expect.element(page.getByTestId("selected-chat")).toHaveTextContent("789");
});
test("direct contact search shows and saves email without reading private history", async () => {
  state.contactSearchSupported = true;
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => ({
    accounts,
    modes: [],
    error: null,
    ...(action.op === "user_search"
      ? { users: [{ id: "222", name: "张同学", email: "zhang@example.com" }] }
      : {}),
  }));
  mount(<SearchHarness />);
  await page.getByPlaceholder("输入用户名、邮箱或用户 ID，从飞书搜索").fill("zhang@example.com");
  await page.getByRole("button", { name: "从飞书搜索", exact: true }).click();
  await expect.element(page.getByTestId("selected-user")).toHaveTextContent("222");
  await expect
    .element(page.getByTestId("selected-user-email"))
    .toHaveTextContent("zhang@example.com");
  await expect
    .element(page.getByRole("button", { name: /张同学.*zhang@example.com/ }))
    .toBeVisible();
  expect(state.client.manageLarkUserIdentity).toHaveBeenCalledWith({
    op: "user_search",
    accountId: "account-a",
    queries: ["zhang@example.com"],
  });
  expect(state.client.manageLarkUserIdentity.mock.calls.some(([a]) => a.op === "chats")).toBe(
    false,
  );
  await page.getByRole("button", { name: "切换账号" }).click();
  await expect.element(page.getByTestId("directory-users")).not.toHaveTextContent("张同学");
});
test("direct contact results distinguish same names by email and survive group loads", async () => {
  state.contactSearchSupported = true;
  state.groupDirectorySupported = true;
  state.client.manageLarkUserIdentity.mockImplementation(async (action) =>
    action.op === "user_search"
      ? {
          accounts,
          modes: [],
          error: null,
          users: [
            { id: "222", name: "张同学", email: "first@example.com" },
            { id: "333", name: "张同学", email: "second@example.com" },
          ],
        }
      : searchResponse([{ id: "456", name: "测试群", type: "group", memberCount: 2 }], true),
  );
  mount(<SearchHarness />);
  await page.getByPlaceholder("输入用户名、邮箱或用户 ID，从飞书搜索").fill("张同学");
  await page.getByRole("button", { name: "从飞书搜索", exact: true }).click();
  await expect.element(page.getByText("找到多个用户，请从下方结果中选择")).toBeVisible();
  await expect
    .element(page.getByRole("status"))
    .toHaveTextContent("找到多个用户，请从下方结果中选择");
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  expect(page.getByTestId("selected-user").element().textContent).toBe("");
  await page.getByRole("button", { name: /从通讯录选择用户/ }).click();
  await expect
    .element(page.getByText("张同学（first@example.com，222）", { exact: true }))
    .toBeVisible();
  await page.getByText("张同学（second@example.com，333）", { exact: true }).click();
  await expect.element(page.getByTestId("selected-user")).toHaveTextContent("333");
  await expect
    .element(page.getByTestId("selected-user-email"))
    .toHaveTextContent("second@example.com");
  await page.getByPlaceholder("输入群名称或群聊 ID").fill("测试群");
  await page.getByRole("button", { name: "查询群聊" }).click();
  await expect.element(page.getByTestId("selected-chat")).toHaveTextContent("456");
  await expect.element(page.getByTestId("directory-users")).toHaveTextContent("张同学");
});
test("repeated same-name searches keep the choice prompt and show only the current matches", async () => {
  state.contactSearchSupported = true;
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => {
    if (action.op !== "user_search") return { accounts, modes: [], error: null };
    return {
      accounts,
      modes: [],
      error: null,
      users:
        action.queries[0] === "旁人"
          ? [{ id: "111", name: "旁人", email: "other@example.com" }]
          : [
              { id: "222", name: "张同学", email: "first@example.com" },
              { id: "333", name: "张同学", email: "second@example.com" },
            ],
    };
  });
  mount(<SearchHarness ruleType="user_name" />);
  await page.getByPlaceholder("输入用户名、邮箱或用户 ID，从飞书搜索").fill("旁人");
  await page.getByRole("button", { name: "从飞书搜索", exact: true }).click();
  await expect.element(page.getByTestId("selected-user")).toHaveTextContent("111");
  await page.getByPlaceholder("输入用户名、邮箱或用户 ID，从飞书搜索").fill("张同学");
  await page.getByRole("button", { name: "从飞书搜索", exact: true }).click();
  await expect.element(page.getByText("找到多个用户，请从下方结果中选择")).toBeVisible();
  await page.getByRole("button", { name: "从飞书搜索", exact: true }).click();
  await expect.element(page.getByText("找到多个用户，请从下方结果中选择")).toBeVisible();
  expect(
    state.client.manageLarkUserIdentity.mock.calls.filter(
      ([action]) => action.op === "user_search",
    ),
  ).toHaveLength(2);
  await page.getByRole("button", { name: /从通讯录选择用户/ }).click();
  await expect
    .element(page.getByRole("button", { name: "旁人（other@example.com，111）", exact: true }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByText("张同学（first@example.com，222）", { exact: true }))
    .toBeVisible();
  await page.getByText("张同学（second@example.com，333）", { exact: true }).click();
  await expect.element(page.getByTestId("selected-user")).toHaveTextContent("333");
  await expect.element(page.getByPlaceholder("输入用户名称")).toHaveValue("张同学");
  await expect
    .element(page.getByTestId("selected-user-email"))
    .toHaveTextContent("second@example.com");
});
test("single-contact searches retain the query and confirm a repeated cached selection", async () => {
  state.contactSearchSupported = true;
  state.client.manageLarkUserIdentity.mockResolvedValue({
    accounts,
    modes: [],
    error: null,
    users: [{ id: "222", name: "张同学", email: "zhang@example.com" }],
  });
  mount(<SearchHarness />);
  await page.getByPlaceholder("输入用户名、邮箱或用户 ID，从飞书搜索").fill("张同学");
  await page.getByRole("button", { name: "从飞书搜索", exact: true }).click();
  await expect.element(page.getByTestId("selected-user")).toHaveTextContent("222");
  await page.getByRole("button", { name: "从飞书搜索", exact: true }).click();
  await expect.element(page.getByText("请输入用户名称、邮箱或用户 ID")).not.toBeInTheDocument();
  await expect.element(page.getByRole("status")).toHaveTextContent("已选择用户：张同学");
  expect(
    state.client.manageLarkUserIdentity.mock.calls.filter(
      ([action]) => action.op === "user_search",
    ),
  ).toHaveLength(1);
});
test("no contact matches show a normal status and clear previous picker results", async () => {
  state.contactSearchSupported = true;
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => ({
    accounts,
    modes: [],
    error: null,
    users:
      action.op === "user_search" && action.queries[0] === "张同学"
        ? [{ id: "222", name: "张同学", email: "zhang@example.com" }]
        : [],
  }));
  mount(<SearchHarness />);
  await page.getByPlaceholder("输入用户名、邮箱或用户 ID，从飞书搜索").fill("张同学");
  await page.getByRole("button", { name: "从飞书搜索", exact: true }).click();
  await expect.element(page.getByTestId("selected-user")).toHaveTextContent("222");
  await page.getByPlaceholder("输入用户名、邮箱或用户 ID，从飞书搜索").fill("不存在");
  await page.getByRole("button", { name: "从飞书搜索", exact: true }).click();
  await expect.element(page.getByRole("status")).toHaveTextContent("飞书未找到用户：不存在");
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  await expect.element(page.getByTestId("selected-user")).toHaveTextContent("222");
  await page.getByRole("button", { name: /从通讯录选择用户/ }).click();
  await expect
    .element(page.getByRole("button", { name: "张同学（zhang@example.com，222）", exact: true }))
    .not.toBeInTheDocument();
});
test("contact search errors remain alerts and a successful retry replaces the error", async () => {
  state.contactSearchSupported = true;
  let searchAttempts = 0;
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => {
    if (action.op === "user_search" && ++searchAttempts === 1)
      return { accounts, modes: [], error: "飞书搜索暂时不可用，请重试" };
    return {
      accounts,
      modes: [],
      error: null,
      users:
        action.op === "user_search"
          ? [{ id: "222", name: "张同学", email: "zhang@example.com" }]
          : [],
    };
  });
  mount(<SearchHarness />);
  await page.getByPlaceholder("输入用户名、邮箱或用户 ID，从飞书搜索").fill("张同学");
  await page.getByRole("button", { name: "从飞书搜索", exact: true }).click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("飞书搜索暂时不可用，请重试");
  await page.getByRole("button", { name: "从飞书搜索", exact: true }).click();
  await expect.element(page.getByTestId("selected-user")).toHaveTextContent("222");
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  await expect.element(page.getByRole("status")).toHaveTextContent("已选择用户：张同学");
  expect(searchAttempts).toBe(2);
  await page.getByRole("button", { name: "切换账号" }).click();
  await expect.element(page.getByRole("status")).not.toBeInTheDocument();
});
test("direct contact search finishes while a group query waits and rejects late results after account switch", async () => {
  state.contactSearchSupported = true;
  state.groupDirectorySupported = true;
  let finishGroup!: (value: unknown) => void;
  let finishContact!: (value: unknown) => void;
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => {
    if (action.op === "chats")
      return new Promise((resolve) => {
        finishGroup = resolve;
      });
    if (action.op === "user_search" && action.queries[0] === "李同学")
      return new Promise((resolve) => {
        finishContact = resolve;
      });
    return {
      accounts,
      modes: [],
      error: null,
      users: [{ id: "222", name: "张同学", email: "zhang@example.com" }],
    };
  });
  mount(<SearchHarness />);
  await page.getByPlaceholder("输入群名称或群聊 ID").fill("测试群");
  await page.getByRole("button", { name: "查询群聊" }).click();
  await expect.poll(() => !!finishGroup).toBe(true);
  await page.getByPlaceholder("输入用户名、邮箱或用户 ID，从飞书搜索").fill("张同学");
  await page.getByRole("button", { name: "从飞书搜索", exact: true }).click();
  await expect
    .element(page.getByTestId("selected-user-email"))
    .toHaveTextContent("zhang@example.com");
  expect(page.getByTestId("selected-chat").element().textContent).toBe("");
  finishGroup(searchResponse([{ id: "456", name: "测试群", type: "group", memberCount: 2 }], true));
  await expect.element(page.getByTestId("selected-chat")).toHaveTextContent("456");
  await page.getByPlaceholder("输入用户名、邮箱或用户 ID，从飞书搜索").fill("李同学");
  await page.getByRole("button", { name: "从飞书搜索", exact: true }).click();
  await expect.poll(() => !!finishContact).toBe(true);
  await page.getByRole("button", { name: "切换账号" }).click();
  finishContact({
    accounts,
    modes: [],
    error: null,
    users: [{ id: "333", name: "李同学", email: "li@example.com" }],
  });
  await expect.element(page.getByTestId("directory-users")).not.toHaveTextContent("李同学");
  expect(page.getByTestId("selected-user").element().textContent).not.toBe("333");
});
test("personal user search uses the counterpart user ID rather than the private chat ID", async () => {
  state.client.manageLarkUserIdentity.mockImplementation(async () =>
    searchResponse([
      {
        id: "555",
        name: "袁昌旺",
        type: "private",
        memberCount: 2,
        counterpartId: "222",
        nameResolved: true,
      },
    ]),
  );
  mount(<SearchHarness />);
  await page.getByPlaceholder("输入用户名、邮箱或用户 ID，从飞书搜索").fill("袁昌旺");
  await page.getByRole("button", { name: "从飞书搜索", exact: true }).click();
  await expect.element(page.getByTestId("selected-user")).toHaveTextContent("222");
  await expect.element(page.getByTestId("directory-users")).toHaveTextContent("袁昌旺");
  expect(state.resolveUsers).not.toHaveBeenCalled();
});
test("numeric user search does not need a private conversation or a full directory scan", async () => {
  state.client.manageLarkUserIdentity.mockImplementation(async (action) => ({
    accounts,
    modes: [],
    error: null,
    ...(action.op === "users" ? { users: [{ id: "333", name: "李同学" }] } : {}),
  }));
  mount(<SearchHarness />);
  await page.getByPlaceholder("输入用户名、邮箱或用户 ID，从飞书搜索").fill("333");
  await page.getByRole("button", { name: "从飞书搜索", exact: true }).click();
  await expect.element(page.getByTestId("selected-user")).toHaveTextContent("333");
  expect(state.client.manageLarkUserIdentity).toHaveBeenCalledWith({
    op: "users",
    accountId: "account-a",
    userIds: ["333"],
  });
  expect(state.client.manageLarkUserIdentity.mock.calls.some(([a]) => a.op === "chats")).toBe(
    false,
  );
});
test("user name search explains the limit when a private counterpart cannot be identified", async () => {
  state.client.manageLarkUserIdentity.mockImplementation(async () =>
    searchResponse([{ id: "555", name: "袁昌旺", type: "private", memberCount: 2 }]),
  );
  mount(<SearchHarness />);
  await page.getByPlaceholder("输入用户名、邮箱或用户 ID，从飞书搜索").fill("袁昌旺");
  await page.getByRole("button", { name: "从飞书搜索", exact: true }).click();
  await expect
    .element(
      page.getByText(
        "未找到已识别的联系人。姓名查询仅覆盖当前账号可识别的私聊联系人，也可输入数字用户 ID 查询。",
      ),
    )
    .toBeVisible();
  expect(page.getByTestId("selected-user").element().textContent).toBe("");
});
test("single identity keeps reply and review controls without cross-account mappings", async () => {
  mount(<IdentityHarness />);
  await page.getByRole("button", { name: /^身份 \(/ }).click();
  await page.getByText("用户 · 张同学", { exact: true }).click();
  await expect.element(page.getByText("回答会话映射", { exact: true })).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "添加映射" })).not.toBeInTheDocument();
  await page.getByRole("button", { name: /^回答方式 \(/ }).click();
  await page.getByText("引用回复", { exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: /^回答方式 \(/ }))
    .toHaveTextContent("引用回复");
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
  await expect.element(page.getByText("主动监听私聊与群 @ 消息", { exact: true })).toBeVisible();
  await expect
    .element(
      page.getByText(
        "监听可读取的私聊；机器人在群内时，仅处理 @ 授权替身用户的群消息。@ 机器人和其他群消息不触发替身。",
        { exact: true },
      ),
    )
    .toBeVisible();
  await page.getByRole("button", { name: /^身份 \(/ }).click();
  await page.getByText("用户 · 张同学", { exact: true }).click();
  await expect
    .element(
      page.getByText(
        "监听全部私聊，以及群内 @ 被替身用户的消息；其他群消息不处理。仍需满足名单、时间和触发前缀。",
        { exact: true },
      ),
    )
    .toBeVisible();
  await expect
    .element(
      page.getByText(
        "扫描个人账号可见或名单指定的群，仅补偿 @ 被替身用户的消息；仍需满足名单、时间和触发前缀。",
        { exact: true },
      ),
    )
    .toBeVisible();
  await expect.element(page.getByText("定时扫描新增私聊消息", { exact: true })).toBeVisible();
  await expect.element(page.getByText("群聊获取后文消息数", { exact: true })).toBeVisible();
  await expect.element(page.getByText("用户/群白名单", { exact: true })).toBeVisible();
  await expect.element(page.getByTestId("model-config-box")).toBeVisible();
  await expect
    .element(page.getByRole("textbox", { name: "监听会话 ID（可选）" }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("textbox", { name: "触发前缀（可选）" }))
    .not.toBeInTheDocument();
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
  await page.getByRole("button", { name: /^身份 \(/ }).click();
  await page.getByText("用户 · 张同学", { exact: true }).click();
  const rounds = page.getByRole("textbox", { name: "机器人、用户最大对话轮次", exact: true });
  await expect.element(rounds).toHaveValue("10");
  await rounds.fill("2");
  await expect.element(page.getByText(/用户新消息不重置计数/)).toBeVisible();
  await expect.element(page.getByRole("button", { name: /^回答身份 \(/ })).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "添加映射", exact: true }))
    .not.toBeInTheDocument();
  await expect.element(page.getByText("定时扫描", { exact: true })).toBeVisible();
  await expect.element(page.getByText("前文消息数量", { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("textbox", { name: "监听会话 ID（可选）" }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("textbox", { name: "触发前缀（可选）" }))
    .not.toBeInTheDocument();
  const processingType = page.getByRole("button", { name: /^处理类型 \(/ });
  processingType.element().scrollIntoView({ block: "center" });
  await processingType.click();
  await page.getByRole("button", { name: "Bash处理", exact: true }).click();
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
