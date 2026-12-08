import React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { page } from "vitest/browser";
import { afterEach, expect, test, vi } from "vitest";
import { I18nextProvider } from "react-i18next";
import { i18n } from "@/i18n/i18next";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type {
  LarkChannelBotStatus,
  LarkGroupMessageProcessor,
  LarkSubstituteMode,
} from "@getpaseo/protocol/messages";
import { LarkGroupMessageProcessorEditor } from "@/screens/settings/channels/lark-group-message-processor-editor";
import { LarkSubstituteModeEditor } from "@/screens/settings/channels/lark-substitute-mode-editor";
import {
  buildProcessorInput,
  formFromProcessor,
  validateProcessorForm,
} from "@/screens/settings/channels/lark-group-message-processor-form-model";
import {
  buildSubstituteModeInput,
  createSubstituteModeFormState,
} from "@/screens/settings/channels/lark-substitute-mode-form-model";

const runtime = vi.hoisted(() => ({
  create: vi.fn(async (input: unknown) => input),
  update: vi.fn(async (_id: string, input: unknown) => input),
  onSaved: vi.fn(),
  promptSettingsSupported: true,
  taskListScopeSupported: true,
}));

const entries: ProviderSnapshotEntry[] = [
  {
    provider: "codex",
    status: "ready",
    enabled: true,
    label: "Codex",
    defaultModeId: "read-only",
    modes: [
      { id: "read-only", label: "只读" },
      { id: "full-access", label: "完全访问" },
    ],
    models: [
      {
        provider: "codex",
        id: "gpt",
        label: "GPT",
        isDefault: true,
        thinkingOptions: [
          { id: "low", label: "低" },
          { id: "high", label: "高" },
        ],
      },
      {
        provider: "codex",
        id: "gpt-next",
        label: "GPT Next",
        thinkingOptions: [{ id: "medium", label: "中" }],
      },
      { provider: "codex", id: "no-thinking", label: "无思考选项" },
    ],
  },
  {
    provider: "claude",
    status: "ready",
    enabled: true,
    label: "Claude",
    modes: [{ id: "plan", label: "规划" }],
    models: [
      {
        provider: "claude",
        id: "sonnet",
        label: "Sonnet",
        thinkingOptions: [{ id: "normal", label: "普通" }],
      },
    ],
  },
];

vi.mock("@/hooks/use-providers-snapshot", () => ({ useProvidersSnapshot: () => ({ entries }) }));
vi.mock("@/hooks/use-assistants", () => ({ useAssistants: () => ({ assistants: [] }) }));
vi.mock("@/hooks/use-teams", () => ({ useTeams: () => ({ teams: [] }) }));
vi.mock("@/hooks/use-projects", () => ({ useProjects: () => ({ projects: [] }) }));
vi.mock("@/hooks/open-project", () => ({ registerProjectDescriptor: vi.fn() }));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) => {
    if (feature === "larkPromptSettings") return runtime.promptSettingsSupported;
    if (feature === "larkTaskListScope") return runtime.taskListScopeSupported;
    return true;
  },
}));
vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeClient: () => null }));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: unknown) => unknown) =>
    selector({
      upsertProject: vi.fn(),
      removeProject: vi.fn(),
      setHasHydratedWorkspaces: vi.fn(),
    }),
}));
vi.mock("@/projects/lark/lark-user-oauth-card", () => ({ LarkUserOAuthCard: () => null }));
vi.mock("@/components/settings/headings/settings-section", () => ({
  SettingsSection: ({ title, children }: { title: string; children: React.ReactNode }) => (
    <section aria-label={title}>{children}</section>
  ),
}));
vi.mock("@/screens/settings/channels/use-lark-substitute-modes", () => ({
  useLarkSubstituteModes: () => ({
    create: runtime.create,
    update: runtime.update,
    isMutating: false,
  }),
}));
vi.mock("@/screens/settings/channels/use-lark-group-message-processors", () => ({
  useLarkGroupMessageProcessors: () => ({
    create: runtime.create,
    update: runtime.update,
    isMutating: false,
  }),
}));

const bots = [{ id: "bot", name: "测试机器人", appId: "cli_test" }] as LarkChannelBotStatus[];
const timestamp = { id: "entry", createdAt: "2026-12-06", updatedAt: "2026-12-06" };
const groupForm = {
  ...formFromProcessor(null, bots),
  name: "监听",
  provider: "codex",
  model: "gpt",
  cwd: "/repo",
};
const group: LarkGroupMessageProcessor = {
  ...buildProcessorInput({
    form: groupForm,
    ...validateProcessorForm(groupForm, "existing"),
    cwd: "/repo",
    projectId: "project",
  }),
  ...timestamp,
};
const substitute: LarkSubstituteMode = {
  ...buildSubstituteModeInput({
    form: {
      ...createSubstituteModeFormState(null, bots),
      name: "替身",
      provider: "codex",
      model: "gpt",
      cwd: "/repo",
    },
    selectedBot: bots[0],
  }),
  ...timestamp,
  autoArchiveAgent: false,
};

async function resolveDirectory(): Promise<never> {
  throw new Error("This UI test must not access Feishu");
}
let root: Root | null = null;
let container: HTMLDivElement | null = null;
let mountRevision = 0;
function mount(
  kind: "group" | "substitute",
  stored: LarkGroupMessageProcessor | LarkSubstituteMode,
) {
  if (!container) {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  }
  const props = {
    serverId: "host",
    bots,
    directory: { users: [], chats: [] },
    resolveDirectoryUsers: resolveDirectory,
    resolveDirectoryChats: resolveDirectory,
    onSaved: runtime.onSaved,
  };
  mountRevision += 1;
  flushSync(() =>
    root?.render(
      <I18nextProvider i18n={i18n}>
        {kind === "group" ? (
          <LarkGroupMessageProcessorEditor
            key={mountRevision}
            {...props}
            processor={stored as LarkGroupMessageProcessor}
          />
        ) : (
          <LarkSubstituteModeEditor
            key={mountRevision}
            {...props}
            mode={stored as LarkSubstituteMode}
          />
        )}
      </I18nextProvider>,
    ),
  );
}
function payload() {
  return runtime.update.mock.calls.at(-1)?.[1];
}
async function save() {
  const savedCount = runtime.onSaved.mock.calls.length;
  await page.getByRole("button", { name: "保存修改", exact: true }).click();
  await expect.poll(() => runtime.onSaved.mock.calls.length).toBe(savedCount + 1);
}
afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.clearAllMocks();
  runtime.promptSettingsSupported = true;
  runtime.taskListScopeSupported = true;
});

test.each(["group", "substitute"] as const)(
  "%s editor selects and reopens all task list stages without changing processing rules",
  async (kind) => {
    const original = kind === "group" ? group : substitute;
    mount(kind, original);
    let currentLabel = "仅最终处理的消息（默认）";
    for (const [taskListScope, label] of [
      ["group_whitelist", "命中群白名单即展示"],
      ["group_user_whitelist", "命中群/用户白名单即展示"],
      ["group_user_message_whitelist", "命中群/用户/消息白名单即展示"],
      ["processed", "仅最终处理的消息（默认）"],
    ] as const) {
      await page
        .getByRole("button", { name: `任务列表范围 (${currentLabel})`, exact: true })
        .click();
      await page.getByRole("button", { name: label, exact: true }).click();
      await save();
      expect(payload()).toMatchObject({
        taskListScope,
        audienceAllowRuleGroups: original.audienceAllowRuleGroups,
        audienceDenyRuleGroups: original.audienceDenyRuleGroups,
        messageAllowlist: original.messageAllowlist,
        messageDenylist: original.messageDenylist,
      });
      mount(kind, { ...original, ...(payload() as object) });
      await expect
        .element(page.getByRole("button", { name: `任务列表范围 (${label})`, exact: true }))
        .toBeVisible();
      currentLabel = label;
    }
  },
);

test.each(["group", "substitute"] as const)(
  "%s editor disables task list scope on an old host while allowing other settings to save",
  async (kind) => {
    runtime.taskListScopeSupported = false;
    mount(kind, kind === "group" ? group : substitute);
    await expect
      .element(
        page.getByRole("button", { name: "任务列表范围 (仅最终处理的消息（默认）)", exact: true }),
      )
      .toBeDisabled();
    await expect
      .element(page.getByText("当前主机尚未支持任务列表范围，请升级 daemon 后修改。"))
      .toBeVisible();
    await save();
    expect(payload()).not.toHaveProperty("taskListScope");
  },
);

test.each(["group", "substitute"] as const)(
  "%s editor gates only new prompt controls on old hosts and preserves saved settings",
  async (kind) => {
    runtime.promptSettingsSupported = false;
    const stored = {
      ...(kind === "group" ? group : substitute),
      includeCurrentMessage: false,
      includeInvocationContext: false,
      promptVariables: [{ name: "order_id", type: "regex" as const, pattern: "(.*)" }],
    };
    mount(kind, stored);
    await expect
      .element(page.getByText("更新宿主后可配置提示词开关和自定义变量", { exact: true }))
      .toBeVisible();
    await expect
      .element(page.getByRole("switch", { name: "携带当前消息", exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("switch", { name: "携带 lark_invocation_context", exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "添加提示词变量", exact: true }))
      .not.toBeInTheDocument();
    await save();
    expect(payload()).toMatchObject({
      includeCurrentMessage: false,
      includeInvocationContext: false,
      promptVariables: stored.promptVariables,
    });
  },
);

test.each(["group", "substitute"] as const)(
  "%s editor validates reserved and duplicate prompt variables and recovers before save",
  async (kind) => {
    mount(kind, kind === "group" ? group : substitute);
    await page.getByRole("button", { name: "添加提示词变量", exact: true }).click();
    const name = page.getByRole("textbox", { name: "变量名 1", exact: true });
    await name.fill("message");
    await page.getByRole("textbox", { name: "正则表达式 1", exact: true }).fill("(.*)");
    await page.getByRole("button", { name: "保存修改", exact: true }).click();
    await expect
      .element(page.getByText("提示词变量：自定义变量不能覆盖内置变量", { exact: true }))
      .toBeVisible();
    expect(runtime.update).not.toHaveBeenCalled();
    expect(runtime.onSaved).not.toHaveBeenCalled();
    await name.fill("order_id");
    await page.getByRole("button", { name: "添加提示词变量", exact: true }).click();
    await page.getByRole("textbox", { name: "变量名 2", exact: true }).fill("order_id");
    await page.getByRole("textbox", { name: "正则表达式 2", exact: true }).fill("(.*)");
    await page.getByRole("button", { name: "保存修改", exact: true }).click();
    await expect
      .element(page.getByText("提示词变量：自定义变量名不能重复", { exact: true }))
      .toBeVisible();
    expect(runtime.update).not.toHaveBeenCalled();
    await page.getByRole("textbox", { name: "变量名 2", exact: true }).fill("summary");
    await save();
    expect(payload()).toMatchObject({
      promptVariables: [
        { name: "order_id", type: "regex", pattern: "(.*)" },
        { name: "summary", type: "regex", pattern: "(.*)" },
      ],
    });
    await expect
      .element(page.getByText("提示词变量：自定义变量名不能重复", { exact: true }))
      .not.toBeInTheDocument();
  },
);

test.each(["group", "substitute"] as const)(
  "%s editor saves preset regex inputs and can return to message text",
  async (kind) => {
    mount(kind, kind === "group" ? group : substitute);
    await page.getByRole("button", { name: "添加提示词变量", exact: true }).click();
    await page.getByRole("textbox", { name: "变量名 1", exact: true }).fill("extracted");
    await page.getByRole("textbox", { name: "正则表达式 1", exact: true }).fill("(.*)");
    let selectedLabel = "消息正文（message_text）";
    for (const path of ["message.content", "message.message_id", "message.chat_id"]) {
      await page
        .getByRole("button", { name: `正则取值原字段 1 (${selectedLabel})`, exact: true })
        .click();
      selectedLabel = `原始 ${path}`;
      await page.getByRole("button", { name: selectedLabel, exact: true }).click();
      await save();
      expect(payload()).toMatchObject({
        promptVariables: [
          {
            name: "extracted",
            type: "regex",
            pattern: "(.*)",
            input: { type: "raw_message", path },
          },
        ],
      });
      mount(kind, { ...(kind === "group" ? group : substitute), ...(payload() as object) });
      await expect
        .element(
          page.getByRole("button", { name: `正则取值原字段 1 (${selectedLabel})`, exact: true }),
        )
        .toBeVisible();
      await expect
        .element(page.getByRole("textbox", { name: "字段路径 1", exact: true }))
        .not.toBeInTheDocument();
    }
    await page
      .getByRole("button", { name: `正则取值原字段 1 (${selectedLabel})`, exact: true })
      .click();
    await page.getByRole("button", { name: "其他路径", exact: true }).click();
    await page.getByRole("textbox", { name: "字段路径 1", exact: true }).fill("message_text");
    await save();
    expect(payload()).toMatchObject({
      promptVariables: [{ input: { type: "raw_message", path: "message_text" } }],
    });
    mount(kind, { ...(kind === "group" ? group : substitute), ...(payload() as object) });
    await expect
      .element(page.getByRole("textbox", { name: "字段路径 1", exact: true }))
      .toHaveValue("message_text");
    await page.getByRole("button", { name: "正则取值原字段 1 (其他路径)", exact: true }).click();
    await page.getByRole("button", { name: "消息正文（message_text）", exact: true }).click();
    await save();
    expect(payload()).toMatchObject({ promptVariables: [{ input: { type: "message_text" } }] });
  },
);

test.each(["group", "substitute"] as const)(
  "%s editor adds, saves, reloads and removes regex and Python prompt variables",
  async (kind) => {
    mount(kind, kind === "group" ? group : substitute);
    await page.getByRole("button", { name: "添加提示词变量", exact: true }).click();
    await page.getByRole("textbox", { name: "变量名 1", exact: true }).fill("order_id");
    await page.getByRole("textbox", { name: "正则表达式 1", exact: true }).fill("order=(\\w+)");
    await page
      .getByRole("button", { name: "正则取值原字段 1 (消息正文（message_text）)", exact: true })
      .click();
    await page.getByRole("button", { name: "其他路径", exact: true }).click();
    await page
      .getByRole("textbox", { name: "字段路径 1", exact: true })
      .fill("message_content.title");
    await page.getByRole("button", { name: "添加提示词变量", exact: true }).click();
    await page.getByRole("textbox", { name: "变量名 2", exact: true }).fill("summary");
    await page.getByRole("button", { name: "提取方式 2 (正则)", exact: true }).click();
    await page.getByRole("button", { name: "Python", exact: true }).click();
    await page
      .getByRole("textbox", { name: "Python 脚本 2", exact: true })
      .fill('result = message_text + "!"');
    await save();
    const variables = [
      {
        name: "order_id",
        type: "regex",
        pattern: "order=(\\w+)",
        input: { type: "raw_message", path: "message_content.title" },
      },
      { name: "summary", type: "python", script: 'result = message_text + "!"' },
    ];
    expect(payload()).toMatchObject({ promptVariables: variables });
    mount(kind, { ...(kind === "group" ? group : substitute), ...(payload() as object) });
    await expect
      .element(page.getByRole("textbox", { name: "变量名 1", exact: true }))
      .toHaveValue("order_id");
    await expect
      .element(page.getByRole("textbox", { name: "字段路径 1", exact: true }))
      .toHaveValue("message_content.title");
    await expect
      .element(page.getByRole("textbox", { name: "Python 脚本 2", exact: true }))
      .toHaveValue('result = message_text + "!"');
    await expect
      .element(
        page.getByText("在提示词中使用 {{name}} 引用变量。Python 必须将字符串赋给 result。", {
          exact: true,
        }),
      )
      .toBeVisible();
    await page.viewport(1100, 1400);
    await page.getByTestId("lark-prompt-settings").screenshot({
      path: `/tmp/paseo-message-path-prompt-settings-${kind}.png`,
    });
    await page.viewport(1100, 1000);
    await page.getByRole("button", { name: "删除提示词变量 1", exact: true }).click();
    await expect
      .element(page.getByRole("textbox", { name: "变量名 1", exact: true }))
      .toHaveValue("summary");
    await save();
    expect(payload()).toMatchObject({ promptVariables: [variables[1]] });
    await page.getByRole("button", { name: "删除提示词变量 1", exact: true }).click();
    await save();
    expect(payload()).toMatchObject({ promptVariables: [] });
  },
);

test.each(["group", "substitute"] as const)(
  "%s editor independently saves and reloads prompt inputs",
  async (kind) => {
    mount(kind, kind === "group" ? group : substitute);
    const current = page.getByRole("switch", { name: "携带当前消息", exact: true });
    const invocation = page.getByRole("switch", {
      name: "携带 lark_invocation_context",
      exact: true,
    });
    await expect.element(current).toHaveAttribute("aria-checked", "true");
    await expect.element(invocation).toHaveAttribute("aria-checked", "true");
    await current.click();
    await save();
    expect(payload()).toMatchObject({
      includeCurrentMessage: false,
      includeInvocationContext: true,
      promptVariables: [],
    });
    mount(kind, { ...(kind === "group" ? group : substitute), ...(payload() as object) });
    await expect.element(current).toHaveAttribute("aria-checked", "false");
    await expect.element(invocation).toHaveAttribute("aria-checked", "true");
    await current.click();
    await invocation.click();
    await save();
    expect(payload()).toMatchObject({
      includeCurrentMessage: true,
      includeInvocationContext: false,
    });
  },
);

test.each(["group", "substitute"] as const)(
  "%s editor selects, saves, reloads and clears Agent settings",
  async (kind) => {
    await page.viewport(1100, 1000);
    mount(kind, kind === "group" ? group : substitute);
    await page.getByRole("button", { name: "权限级别 (默认)", exact: true }).click();
    await page.getByRole("button", { name: "只读", exact: true }).click();
    await page.getByRole("button", { name: "智能等级 (默认)", exact: true }).click();
    await page.getByRole("button", { name: "高", exact: true }).click();
    const archive = page.getByRole("switch", { name: "任务完成后自动归档 Agent", exact: true });
    await archive.click();
    await save();
    expect(payload()).toMatchObject({
      target: { modeId: "read-only", thinkingOptionId: "high" },
      autoArchiveAgent: kind !== "group",
    });

    mount(kind, { ...(kind === "group" ? group : substitute), ...(payload() as object) });
    await expect
      .element(page.getByRole("button", { name: "权限级别 (只读)", exact: true }))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "智能等级 (高)", exact: true }))
      .toBeVisible();
    await expect.element(archive).toHaveAttribute("aria-checked", String(kind !== "group"));
    await page.viewport(1100, 3400);
    await page.screenshot({
      path: `/Users/bytedance/paseo/artifacts/lark-prompt-controls-20261206/agent-settings-${kind}.png`,
      fullPage: true,
    });
    await page.viewport(1100, 1000);

    await page.getByRole("button", { name: /^模型(?:（可选）)? \(GPT\)$/u }).click();
    await page.getByRole("button", { name: "GPT Next", exact: true }).click();
    await expect
      .element(page.getByRole("button", { name: "智能等级 (默认)", exact: true }))
      .toBeVisible();
    await page.getByRole("button", { name: "智能等级 (默认)", exact: true }).click();
    await expect
      .element(page.getByRole("button", { name: "高", exact: true }))
      .not.toBeInTheDocument();
    await page.getByRole("button", { name: "中", exact: true }).click();
    await save();
    expect(payload()).toMatchObject({
      target: { modeId: "read-only", thinkingOptionId: "medium" },
    });

    await page.getByRole("button", { name: "模型提供方 (Codex)", exact: true }).click();
    await page.getByRole("button", { name: "Claude", exact: true }).click();
    await expect
      .element(page.getByRole("button", { name: "权限级别 (默认)", exact: true }))
      .toBeVisible();
    await page.getByRole("button", { name: /^模型(?:（可选）)? \(选择模型\)$/u }).click();
    await page.getByRole("button", { name: "Sonnet", exact: true }).click();
    await save();
    expect(payload()).toMatchObject({
      target: { provider: "claude", modeId: null, thinkingOptionId: null },
    });
  },
);

test("preserves saved unavailable choices and disables unsupported thinking settings", async () => {
  mount("group", {
    ...group,
    target: {
      ...group.target,
      model: "no-thinking",
      modeId: "legacy",
      thinkingOptionId: "legacy-high",
    },
  });
  await expect
    .element(page.getByRole("button", { name: "权限级别 (legacy)", exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "智能等级 (legacy-high)", exact: true }))
    .toBeDisabled();
  await save();
  expect(payload()).toMatchObject({
    target: { modeId: "legacy", thinkingOptionId: "legacy-high" },
  });
  await page.getByRole("button", { name: "权限级别 (legacy)", exact: true }).click();
  await page.getByRole("button", { name: "默认", exact: true }).click();
  await save();
  expect(payload()).toMatchObject({ target: { modeId: null, thinkingOptionId: "legacy-high" } });
});
