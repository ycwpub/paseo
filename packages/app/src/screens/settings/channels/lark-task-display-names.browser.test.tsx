import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import {
  LarkSubstituteModeSchema,
  LarkGroupMessageProcessorSchema,
  type LarkChannelBotStatus,
} from "@getpaseo/protocol/messages";
import {
  LarkUserAccountSchema,
  LarkUserModeSchema,
  type LarkUserAccount,
} from "@getpaseo/protocol/channel/lark/user-identity";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { LarkSubstituteModeSection } from "./lark-substitute-mode-section";
import { LarkGroupMessageProcessorSection } from "./lark-group-message-processor-section";
import { LarkUserModeEditor } from "./lark-user-mode-editor";

const state = vi.hoisted(() => ({
  bots: [] as LarkChannelBotStatus[],
  accounts: [] as LarkUserAccount[],
  providers: [] as ProviderSnapshotEntry[],
  assistants: [] as { id: string; name: string }[],
}));
const noop = vi.fn();
vi.mock("@/runtime/host-features", async (original) => ({
  ...(await original<typeof import("@/runtime/host-features")>()),
  useHostFeature: () => true,
}));
vi.mock("@/data/use-lark-channel-status", () => ({
  useLarkChannelStatus: () => ({ data: { bots: state.bots } }),
}));
vi.mock("./use-lark-user-identity", () => ({
  useLarkUserIdentity: () => ({ accounts: state.accounts, modes: [], act: noop }),
}));
vi.mock("./use-lark-substitute-modes", () => ({
  useLarkSubstituteModes: () => ({ modes: [substitute], isMutating: false }),
}));
vi.mock("./use-lark-group-message-processors", () => ({
  useLarkGroupMessageProcessors: () => ({ processors: [processor], isMutating: false }),
}));
vi.mock("@/hooks/use-assistants", () => ({
  useAssistants: () => ({ assistants: state.assistants }),
}));
vi.mock("@/hooks/use-teams", () => ({ useTeams: () => ({ teams: [] }) }));
vi.mock("@/hooks/use-projects", () => ({ useProjects: () => ({ projects: [] }) }));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: state.providers, isLoading: false }),
}));
vi.mock("@/plugins/text-assist", () => ({
  HostTextAssistScope: ({ children }: { children: React.ReactNode }) => children,
  HostTextAssistControl: () => null,
}));
const account = LarkUserAccountSchema.parse({
  id: "account-id",
  region: "feishu",
  userId: "123",
  name: "张同学",
  version: 1,
  state: "connected",
  error: null,
  updatedAt: "",
});
const bot = {
  id: "bot-id",
  name: "配置机器人",
  bot: { name: "飞书机器人" },
} as LarkChannelBotStatus;
const target = {
  kind: "assistant",
  assistantId: "assistant-id",
  provider: "claude",
  model: "m1",
  cwd: "/project",
  workspaceId: null,
};
const common = {
  id: "task",
  name: "测试任务",
  enabled: false,
  botId: "bot-id",
  target,
  createdAt: "",
  updatedAt: "",
};
const substitute = LarkSubstituteModeSchema.parse({
  ...common,
  disclosure: {},
  readIdentity: { type: "user", accountId: "account-id" },
  replyIdentity: { type: "bot", botId: "bot-id" },
});
const processor = LarkGroupMessageProcessorSchema.parse({ ...common });
const personal = LarkUserModeSchema.parse({
  ...common,
  identityType: "user",
  accountId: "account-id",
  revision: 1,
});
const reopened = { ...personal, target: { ...personal.target, model: "m2" } };
const unavailable = { ...personal, target: { ...personal.target, model: "unavailable-model" } };
const quotedPersonal = { ...personal, replyMode: "quote" as const };
function wrap(content: React.ReactNode) {
  return (
    <QueryClientProvider client={queryClient}>
      <SafeAreaProvider>{content}</SafeAreaProvider>
    </QueryClientProvider>
  );
}
let queryClient: QueryClient;
function section(kind: "substitute" | "group") {
  return kind === "substitute" ? (
    <LarkSubstituteModeSection
      serverId="isolated"
      bots={state.bots}
      directory={null}
      onCreate={noop}
      onEdit={noop}
      onOpenTasks={noop}
      onEditUser={noop}
      onOpenUserTasks={noop}
    />
  ) : (
    <LarkGroupMessageProcessorSection
      serverId="isolated"
      onCreate={noop}
      onEdit={noop}
      onOpenTasks={noop}
    />
  );
}
beforeEach(async () => {
  await page.viewport(1100, 1800);
  state.bots = [];
  state.accounts = [];
  state.providers = [];
  state.assistants = [];
  processor.readIdentity = undefined;
  processor.replyIdentity = undefined;
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});

test.each(["substitute", "group"] as const)(
  "%s list replaces identity IDs after directory load and rename",
  async (kind) => {
    const view = render(wrap(section(kind)));
    expect(screen.getByText(/读取：/).textContent).toContain(
      kind === "substitute" ? "account-id" : "bot-id",
    );
    state.bots = [bot];
    state.accounts = [account];
    view.rerender(wrap(section(kind)));
    expect(screen.getByText(/读取：/).textContent).toContain(
      kind === "substitute" ? "用户 张同学" : "机器人 飞书机器人",
    );
    expect(screen.getByText(/读取：/).textContent).toContain("机器人 飞书机器人");
    expect(screen.getByText(/读取：/).textContent).not.toMatch(/account-id|bot-id/);
    state.bots = [{ ...bot, bot: { ...bot.bot!, name: "更名机器人" } }];
    state.accounts = [{ ...account, name: "李同学" }];
    view.rerender(wrap(section(kind)));
    expect(screen.getByText(/读取：/).textContent).toContain("机器人 更名机器人");
    if (kind === "substitute")
      expect(screen.getByText(/读取：/).textContent).toContain("用户 李同学");
    expect(substitute.readIdentity).toEqual({ type: "user", accountId: "account-id" });
    expect(substitute.replyIdentity).toEqual({ type: "bot", botId: "bot-id" });
  },
);

test("group list resolves personal read and reply identities", () => {
  processor.readIdentity = processor.replyIdentity = { type: "user", accountId: "account-id" };
  state.accounts = [account];
  render(wrap(section("group")));
  expect(screen.getByText(/读取：/).textContent).toContain("读取：用户 张同学 · 回答：用户 张同学");
});

test("personal task restores quote reply mode and saves a dropdown selection", async () => {
  const save = vi.fn(async () => {});
  render(
    wrap(
      <LarkUserModeEditor
        serverId="isolated"
        mode={quotedPersonal}
        accounts={[account]}
        chats={[]}
        onLoadChats={noop}
        onSave={save}
        onCancel={noop}
        busy={false}
      />,
    ),
  );
  await page.getByRole("button", { name: "回复方式 (引用回复)", exact: true }).click();
  await page.getByRole("button", { name: "直接回复", exact: true }).click();
  await page.getByRole("button", { name: "保存用户身份替身", exact: true }).click();
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ replyMode: "direct" }));
});

test("personal task model follows catalog names and saves model IDs", async () => {
  const save = vi.fn(async () => {});
  function content() {
    return (
      <LarkUserModeEditor
        serverId="isolated"
        mode={personal}
        accounts={[account]}
        chats={[]}
        onLoadChats={noop}
        onSave={save}
        onCancel={noop}
        busy={false}
      />
    );
  }
  const view = render(wrap(content()));
  state.providers = [
    {
      provider: "claude",
      label: "Claude Code",
      enabled: true,
      models: [
        { id: "m1", label: "工作模型" },
        { id: "m2", label: "备用模型" },
      ],
    } as ProviderSnapshotEntry,
  ];
  state.assistants = [{ id: "assistant-id", name: "工作助手" }];
  view.rerender(wrap(content()));
  await expect.element(page.getByText("Claude Code · 工作模型", { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Agent (智能体：工作助手)", exact: true }))
    .toBeVisible();
  state.providers = [
    {
      ...state.providers[0],
      models: [
        { provider: "claude", id: "m1", label: "更名模型" },
        { provider: "claude", id: "m2", label: "备用模型" },
      ],
    },
  ];
  view.rerender(wrap(content()));
  await expect.element(page.getByText("Claude Code · 更名模型", { exact: true })).toBeVisible();
  await page.getByTestId("model-config-edit-0").click();
  await expect
    .element(page.getByRole("button", { name: "模型提供方 (Claude Code)", exact: true }))
    .toBeVisible();
  await page.getByRole("button", { name: "模型 (更名模型)", exact: true }).click();
  await page.getByRole("button", { name: "备用模型", exact: true }).click();
  await page.getByTestId("model-config-save").click();
  await page.getByRole("button", { name: "保存用户身份替身", exact: true }).click();
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      target: expect.objectContaining({
        provider: "claude",
        model: "m2",
        assistantId: "assistant-id",
      }),
    }),
  );
  view.unmount();
  render(
    wrap(
      <LarkUserModeEditor
        serverId="isolated"
        mode={reopened}
        accounts={[account]}
        chats={[]}
        onLoadChats={noop}
        onSave={save}
        onCancel={noop}
        busy={false}
      />,
    ),
  );
  await expect.element(page.getByText("Claude Code · 备用模型", { exact: true })).toBeVisible();
  await page.getByTestId("model-config-edit-0").click();
  await page.getByRole("button", { name: "模型 (备用模型)", exact: true }).click();
  await page.getByRole("button", { name: "自定义模型", exact: true }).click();
  await page.getByRole("textbox", { name: "自定义模型 ID", exact: true }).fill("custom-model");
  await page.getByTestId("model-config-save").click();
  await page.getByRole("button", { name: "保存用户身份替身", exact: true }).click();
  expect(save).toHaveBeenLastCalledWith(
    expect.objectContaining({ target: expect.objectContaining({ model: "custom-model" }) }),
  );
});

test("personal task retains an unavailable model on reopen and allows the default model", async () => {
  const save = vi.fn(async () => {});
  render(
    wrap(
      <LarkUserModeEditor
        serverId="isolated"
        mode={unavailable}
        accounts={[account]}
        chats={[]}
        onLoadChats={noop}
        onSave={save}
        onCancel={noop}
        busy={false}
      />,
    ),
  );
  await expect.element(page.getByText("claude · unavailable-model", { exact: true })).toBeVisible();
  await page.getByTestId("model-config-edit-0").click();
  await expect
    .element(page.getByRole("textbox", { name: "自定义模型 ID", exact: true }))
    .toHaveValue("unavailable-model");
  await page.getByTestId("model-config-save").click();
  await page.getByRole("button", { name: "保存用户身份替身", exact: true }).click();
  expect(save).toHaveBeenLastCalledWith(
    expect.objectContaining({ target: expect.objectContaining({ model: "unavailable-model" }) }),
  );
  await page.getByTestId("model-config-edit-0").click();
  await page.getByTestId("model-config-model").click();
  await page.getByRole("button", { name: "默认", exact: true }).click();
  expect(screen.queryByRole("textbox", { name: "自定义模型 ID" })).toBeNull();
  await page.getByTestId("model-config-save").click();
  await page.getByRole("button", { name: "保存用户身份替身", exact: true }).click();
  expect(save).toHaveBeenLastCalledWith(
    expect.objectContaining({ target: expect.objectContaining({ model: null }) }),
  );
});
