import React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { page } from "vitest/browser";
import { afterEach, expect, test, vi } from "vitest";
import { I18nextProvider } from "react-i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
  archive: { enabled: false, days: 1 } as
    | { enabled: boolean; days: number; action?: "archive" | "delete" }
    | undefined,
  readProjectConfig: vi.fn(async () => ({
    ok: true as const,
    config: { project: { directoryMode: "multiple", autoArchive: runtime.archive } },
    revision: null,
  })),
  writeProjectConfig: vi.fn(async (input: { config: unknown }) => ({
    ok: true as const,
    config: input.config,
    revision: null,
  })),
  createDirectorylessProject: vi.fn(async () => ({
    error: null,
    project: {
      projectId: "created",
      projectRootPath: "/created",
      projectSourceDirectory: "/created",
    },
  })),
  removeProject: vi.fn(async () => ({ removedWorkspaceIds: [] })),
  onSaved: vi.fn(),
  archiveSupported: true,
  deleteSupported: true,
  promptSettingsSupported: true,
  taskListScopeSupported: true,
  bashAgentSupported: true,
  ruleTreesSupported: true,
  taskAnswerEvaluationsSupported: true,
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
vi.mock("@/hooks/use-projects", () => ({
  useProjects: () => ({
    projects: ["/repo", "/other"].map((cwd, index) => ({
      viewKey: cwd,
      projectName: index ? "Other Project" : "Test Project",
      hosts: [
        {
          serverId: "host",
          projectId: index ? "other" : "project",
          repoRoot: cwd,
          projectName: index ? "Other Project" : "Test Project",
          isOnline: true,
          workspaces: [],
          workspaceCount: 0,
        },
      ],
    })),
  }),
}));
vi.mock("@react-navigation/native", () => ({ useFocusEffect: () => undefined }));
vi.mock("@/projects/icons", () => ({ useProjectIcons: () => new Map() }));
vi.mock("@/components/project-icon-view", () => ({ ProjectIconView: () => null }));
vi.mock("@/projects/config/project-directory-list-section", () => ({
  ProjectDirectoryListSection: () => null,
}));
vi.mock("@/navigation/settings-feature-navigation", () => ({
  openProjectKnowledgeSettings: vi.fn(),
}));
vi.mock("@/components/project-edit-sheet", () => ({ ProjectEditSheet: () => null }));
vi.mock("@/projects/project-parent-link", () => ({ ProjectParentLink: () => null }));
vi.mock("@/screens/settings/memory/project-memory-card", () => ({ ProjectMemoryCard: () => null }));
vi.mock("@/plugins/project/project-linked-plugin-projects", () => ({
  ProjectLinkedPluginProjects: () => null,
}));
vi.mock("@/projects/lark/project-lark-groups-list", () => ({ ProjectLarkGroupsList: () => null }));
vi.mock("@/projects/permissions/project-call-permissions-editor", () => ({
  ProjectCallPermissionsEditor: () => null,
}));
vi.mock("@/screens/settings/security/security-request-history-page", () => ({
  SecurityRequestHistoryPage: () => null,
}));
vi.mock("@/screens/settings/security/security-request-types-page", () => ({
  SecurityRequestTypesPage: () => null,
}));
vi.mock("@/screens/settings/security/external-proxy-request-types-page", () => ({
  ExternalProxyRequestTypesPage: () => null,
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: null, patchConfig: vi.fn() }),
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ show: vi.fn() }) }));
vi.mock("@/hooks/open-project", () => ({ registerProjectDescriptor: vi.fn() }));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) => {
    if (feature === "larkPromptSettings") return runtime.promptSettingsSupported;
    if (feature === "larkTaskListScope") return runtime.taskListScopeSupported;
    if (feature === "projectAutoArchive") return runtime.archiveSupported;
    if (feature === "projectAutoDelete") return runtime.deleteSupported;
    if (feature === "larkGroupMessageProcessorBashAgent") return runtime.bashAgentSupported;
    if (feature === "larkRuleTrees") return runtime.ruleTreesSupported;
    if (feature === "larkTaskAnswerEvaluations") return runtime.taskAnswerEvaluationsSupported;
    return true;
  },
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: vi.fn(),
  useHostRuntimeConnectionStatus: () => "online",
  useHostRuntimeIsConnected: () => true,
  useHostRuntimeClient: () => ({
    readProjectConfig: runtime.readProjectConfig,
    writeProjectConfig: runtime.writeProjectConfig,
    createDirectorylessProject: runtime.createDirectorylessProject,
    removeProject: runtime.removeProject,
  }),
  useHostRuntimeSnapshot: () => ({ connectionStatus: "online" }),
}));
vi.mock("@/stores/session-store", () => ({
  getSessionAgentBase: vi.fn(),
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
let queryClient: QueryClient | null = null;
function mount(
  kind: "group" | "substitute",
  stored: LarkGroupMessageProcessor | LarkSubstituteMode | null = null,
) {
  if (!container) {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  }
  queryClient?.clear();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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
      <QueryClientProvider client={queryClient!}>
        <I18nextProvider i18n={i18n}>
          {kind === "group" ? (
            <LarkGroupMessageProcessorEditor
              key={mountRevision}
              {...props}
              processor={stored as LarkGroupMessageProcessor | null}
            />
          ) : (
            <LarkSubstituteModeEditor
              key={mountRevision}
              {...props}
              mode={stored as LarkSubstituteMode | null}
            />
          )}
        </I18nextProvider>
      </QueryClientProvider>,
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
  queryClient?.clear();
  queryClient = null;
  vi.clearAllMocks();
  runtime.archive = { enabled: false, days: 1 };
  runtime.archiveSupported = true;
  runtime.deleteSupported = true;
  runtime.promptSettingsSupported = true;
  runtime.taskListScopeSupported = true;
  runtime.bashAgentSupported = true;
  runtime.ruleTreesSupported = true;
  runtime.taskAnswerEvaluationsSupported = true;
});

test.each(["group", "substitute"] as const)(
  "%s evaluation checkbox defaults off, saves, reopens and disables independently",
  async (kind) => {
    await page.viewport(1100, 1400);
    const stored = kind === "group" ? group : substitute;
    mount(kind, { ...stored, answerEvaluationEnabled: undefined });
    const checkbox = () =>
      page.getByRole("checkbox", { name: "回答完成后生成评价卡片", exact: true });
    await expect.element(checkbox()).not.toBeChecked();
    await checkbox().screenshot({
      path: `/tmp/paseo-lark-evaluation-toggle-evidence-20261211/${kind}-evaluation-default.png`,
    });
    await checkbox().click();
    await expect.element(checkbox()).toBeChecked();
    await checkbox().screenshot({
      path: `/tmp/paseo-lark-evaluation-toggle-evidence-20261211/${kind}-evaluation-selected.png`,
    });
    await save();
    expect(payload()).toMatchObject({ answerEvaluationEnabled: true });
    mount(kind, { ...stored, ...(payload() as object) });
    await expect.element(checkbox()).toBeChecked();
    await checkbox().click();
    await save();
    expect(payload()).toMatchObject({ answerEvaluationEnabled: false });
    mount(kind, { ...stored, ...(payload() as object) });
    await expect.element(checkbox()).not.toBeChecked();
    mount(kind === "group" ? "substitute" : "group");
    await expect.element(checkbox()).not.toBeChecked();
  },
);

test.each(["group", "substitute"] as const)(
  "%s keeps established saves working on hosts without evaluation support",
  async (kind) => {
    runtime.taskAnswerEvaluationsSupported = false;
    mount(kind, { ...(kind === "group" ? group : substitute), answerEvaluationEnabled: undefined });
    await expect
      .element(page.getByRole("checkbox", { name: "回答完成后生成评价卡片", exact: true }))
      .toBeDisabled();
    await expect
      .element(page.getByText("更新宿主后可设置回答评价卡片。", { exact: true }))
      .toBeVisible();
    await save();
    expect(payload()).not.toHaveProperty("answerEvaluationEnabled");
  },
);

test("Bash editor saves and reopens Agent parameters and AI rules together", async () => {
  await page.viewport(1100, 1400);
  mount("group", {
    ...group,
    processingType: "bash",
    bashScript: "true",
    messageDenylist: [{ id: "d", type: "ai", description: "私人问题" }],
    messageDenyTree: undefined,
    target: { ...group.target, modeId: "read-only", thinkingOptionId: "high" },
  });
  await expect
    .element(page.getByRole("textbox", { name: "Bash 脚本", exact: true }))
    .toHaveValue("true");
  await expect
    .element(page.getByRole("button", { name: "模型提供方 (Codex)", exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "权限级别 (只读)", exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "智能等级 (高)", exact: true }))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: /助手或团队/ })).toBeVisible();
  await page.getByRole("button", { name: "权限级别 (只读)", exact: true }).click();
  await page.getByRole("button", { name: "完全访问", exact: true }).click();
  await save();
  expect(payload()).toMatchObject({
    processingType: "bash",
    messageDenylist: [{ id: "d", type: "ai", description: "私人问题" }],
    target: { provider: "codex", model: "gpt", modeId: "full-access", thinkingOptionId: "high" },
  });
  mount("group", { ...group, ...(payload() as object) });
  await expect
    .element(page.getByRole("button", { name: "权限级别 (完全访问)", exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "智能等级 (高)", exact: true }))
    .toBeVisible();
  await page.getByRole("button", { name: "处理类型 (Bash处理)", exact: true }).click();
  await page.getByRole("button", { name: "AI处理", exact: true }).click();
  await expect
    .element(page.getByRole("textbox", { name: "回答提示词", exact: true }))
    .toBeVisible();
  await page.getByRole("button", { name: "处理类型 (AI处理)", exact: true }).click();
  await page.getByRole("button", { name: "Bash处理", exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: "权限级别 (完全访问)", exact: true }))
    .toBeVisible();
  await page.screenshot({
    path: "/tmp/lark-rule-tree-bash-agent-settings.png",
    fullPage: true,
  });
  await page.viewport(1100, 1000);
});

test("old host blocks Bash semantic rules without discarding Agent inputs", async () => {
  await page.viewport(1100, 1400);
  runtime.bashAgentSupported = false;
  mount("group", {
    ...group,
    processingType: "bash",
    bashScript: "true",
    messageDenylist: [{ id: "d", type: "ai", description: "私人问题" }],
    messageDenyTree: undefined,
  });
  await page.getByRole("button", { name: "保存修改", exact: true }).click();
  await expect
    .element(page.getByText("更新宿主后可使用 Bash 的 AI 黑白名单", { exact: true }))
    .toBeVisible();
  expect(runtime.update).not.toHaveBeenCalled();
  await expect
    .element(page.getByRole("button", { name: "模型提供方 (Codex)", exact: true }))
    .toBeVisible();
  await page.viewport(1100, 1000);
});

test.each(["group", "substitute"] as const)(
  "%s actual editor saves all four trees and reopens nested AI leaves",
  async (kind) => {
    await page.viewport(1100, 1500);
    mount(kind, kind === "group" ? group : substitute);
    for (let i = 0; i < 4; i++) {
      await page.getByRole("button", { name: "添加条件", exact: true }).nth(0).click();
    }
    await page.getByRole("button", { name: "条件类型 (叶子)", exact: true }).nth(3).click();
    await page.getByRole("button", { name: "或", exact: true }).click();
    await page.getByRole("button", { name: "添加子条件", exact: true }).click();
    await page.getByRole("button", { name: "匹配方式 (Python 脚本)", exact: true }).nth(1).click();
    await page.getByRole("button", { name: "AI 语义", exact: true }).click();
    await page.getByPlaceholder("AI 描述 1，例如：研发和代码问题").fill("私人问题");
    await save();
    expect(payload()).toMatchObject({
      audienceAllowTree: {
        type: "leaf",
        scope: "conversation",
        rule: { type: "python", script: "result = False" },
      },
      audienceDenyTree: {
        type: "leaf",
        scope: "conversation",
        rule: { type: "python", script: "result = False" },
      },
      messageAllowTree: {
        type: "leaf",
        scope: "message",
        rule: { type: "python", script: "result = False" },
      },
      messageDenyTree: {
        type: "or",
        children: [
          { type: "leaf", scope: "message", rule: { type: "ai", description: "私人问题" } },
        ],
      },
    });
    const first = payload() as LarkGroupMessageProcessor | LarkSubstituteMode;
    mount(kind, { ...(kind === "group" ? group : substitute), ...first });
    await expect
      .element(page.getByPlaceholder("AI 描述 1，例如：研发和代码问题"))
      .toHaveValue("私人问题");
    await expect
      .element(page.getByRole("button", { name: "条件类型 (或)", exact: true }))
      .toBeVisible();
    await save();
    expect((payload() as LarkGroupMessageProcessor).messageDenyTree).toEqual(first.messageDenyTree);
    await page.screenshot({ path: `/tmp/lark-rule-tree-${kind}-editor.png`, fullPage: true });
  },
);

test.each(["group", "substitute"] as const)(
  "%s actual editor rejects saving when host does not advertise rule trees",
  async (kind) => {
    runtime.ruleTreesSupported = false;
    mount(kind, kind === "group" ? group : substitute);
    await expect
      .element(page.getByRole("button", { name: "添加条件", exact: true }).nth(0))
      .toBeDisabled();
    await page.getByRole("button", { name: "保存修改", exact: true }).click();
    await expect.element(page.getByText("请更新宿主后再保存规则树", { exact: true })).toBeVisible();
    expect(runtime.update).not.toHaveBeenCalled();
    expect(runtime.createDirectorylessProject).not.toHaveBeenCalled();
  },
);

test.each(["group", "substitute"] as const)(
  "%s delete draft survives a failed save and retries with the same policy",
  async (kind) => {
    runtime.archive = { enabled: true, days: 7 };
    runtime.update.mockRejectedValueOnce(new Error("stale_project_config"));
    mount(kind, { ...(kind === "group" ? group : substitute), autoArchiveDays: 7 });
    const days = page.getByRole("textbox", { name: "归档 / 删除时间（天）", exact: true });
    const deletion = page.getByRole("checkbox", { name: "自动删除", exact: true });
    await expect.element(days).toHaveValue("7");
    await deletion.click();
    await days.fill("0");
    await page.getByRole("button", { name: "保存修改", exact: true }).click();
    await expect.element(page.getByText("stale_project_config", { exact: true })).toBeVisible();
    await expect.element(days).toHaveValue("0");
    await expect.element(deletion).toHaveAttribute("aria-checked", "true");
    expect(runtime.onSaved).not.toHaveBeenCalled();
    await save();
    expect(payload()).toMatchObject({
      autoArchiveAgent: false,
      autoDeleteAgent: true,
      autoArchiveDays: 0,
    });
  },
);

test.each(["group", "substitute"] as const)(
  "%s deletion switches exclusively, retains days when off, saves and reopens task policy",
  async (kind) => {
    runtime.archive = { enabled: true, days: 7 };
    mount(kind, { ...(kind === "group" ? group : substitute), autoArchiveDays: 7 });
    const days = page.getByRole("textbox", { name: "归档 / 删除时间（天）", exact: true });
    const archive = page.getByRole("checkbox", { name: "自动归档", exact: true });
    const deletion = page.getByRole("checkbox", { name: "自动删除", exact: true });
    await expect.element(days).toHaveValue("7");
    await deletion.click();
    await expect.element(archive).toHaveAttribute("aria-checked", "false");
    await expect.element(days).toHaveValue("7");
    await days.fill("0");
    await save();
    expect(payload()).toMatchObject({
      autoArchiveAgent: false,
      autoDeleteAgent: true,
      autoArchiveDays: 0,
    });
    mount(kind, { ...(kind === "group" ? group : substitute), ...(payload() as object) });
    await expect.element(deletion).toHaveAttribute("aria-checked", "true");
    await expect.element(days).toHaveValue("0");
    await page
      .getByTestId("auto-archive-fields")
      .screenshot({ path: `/tmp/session-retention-ui-${kind}.png` });
    await deletion.click();
    await save();
    expect(payload()).toMatchObject({
      autoArchiveAgent: false,
      autoDeleteAgent: false,
      autoArchiveDays: 0,
    });
    await archive.click();
    await save();
    expect(payload()).toMatchObject({
      autoArchiveAgent: true,
      autoDeleteAgent: false,
      autoArchiveDays: 0,
    });
    expect(runtime.archive).toEqual({ enabled: true, days: 7 });
    expect(runtime.writeProjectConfig).not.toHaveBeenCalled();
  },
);

test.each(["group", "substitute"] as const)(
  "%s old host preserves a delete draft and blocks save until archive is selected",
  async (kind) => {
    runtime.deleteSupported = false;
    runtime.archive = { enabled: true, days: 7, action: "delete" };
    mount(kind, {
      ...(kind === "group" ? group : substitute),
      autoArchiveAgent: false,
      autoDeleteAgent: true,
      autoArchiveDays: 7,
    });
    const days = page.getByRole("textbox", { name: "归档 / 删除时间（天）", exact: true });
    await expect.element(days).toHaveValue("7");
    await expect
      .element(page.getByRole("checkbox", { name: "自动删除", exact: true }))
      .toHaveAttribute("aria-checked", "true");
    await expect
      .element(page.getByRole("button", { name: "保存修改", exact: true }))
      .toBeDisabled();
    await expect.element(page.getByText(/更新宿主后可使用自动删除/u)).toBeVisible();
    await days.fill("3");
    await page.getByRole("checkbox", { name: "自动归档", exact: true }).click();
    await save();
    expect(payload()).toMatchObject({ autoArchiveAgent: true, autoArchiveDays: 3 });
    expect(payload()).not.toHaveProperty("autoDeleteAgent");
  },
);

test.each(["group", "substitute"] as const)(
  "%s archive retains task days, omits untouched days, saves zero and reopens",
  async (kind) => {
    runtime.archive = { enabled: true, days: 7 };
    mount(kind, {
      ...(kind === "group" ? group : substitute),
      autoArchiveAgent: false,
      autoArchiveDays: 3,
    });
    const checkbox = page.getByRole("checkbox", { name: "自动归档", exact: true });
    const days = page.getByRole("textbox", { name: "归档 / 删除时间（天）", exact: true });
    await expect.element(days).toHaveValue("3");
    await expect.element(checkbox).toHaveAttribute("aria-checked", "false");
    await expect.element(page.getByText(/两项均不勾选时继承 Project 的策略/u)).toBeVisible();
    expect(runtime.readProjectConfig).not.toHaveBeenCalled();
    await save();
    expect(payload()).not.toHaveProperty("autoArchiveDays");
    expect(payload()).toMatchObject({ autoArchiveAgent: false });
    await days.fill("0");
    await checkbox.click();
    await checkbox.click();
    await save();
    expect(payload()).toMatchObject({ autoArchiveAgent: false, autoArchiveDays: 0 });
    mount(kind, { ...(kind === "group" ? group : substitute), ...(payload() as object) });
    await expect.element(days).toHaveValue("0");
    await expect.element(checkbox).toHaveAttribute("aria-checked", "false");
    await page.getByTestId("auto-archive-fields").screenshot({
      path: `/tmp/project-auto-archive-app/${kind}-archive-zero.png`,
    });
    await days.fill("-1");
    await expect
      .element(page.getByRole("button", { name: "保存修改", exact: true }))
      .toBeDisabled();
    await days.fill("1.5");
    await expect
      .element(page.getByRole("button", { name: "保存修改", exact: true }))
      .toBeDisabled();
    await days.fill("1");
    await expect.element(page.getByRole("button", { name: "保存修改", exact: true })).toBeEnabled();
  },
);

test.each(["group", "substitute"] as const)(
  "%s archive rebind keeps its edited task policy on the new Project",
  async (kind) => {
    runtime.archive = { enabled: true, days: 7 };
    mount(kind, {
      ...(kind === "group" ? group : substitute),
      autoArchiveAgent: true,
      autoArchiveDays: 7,
    });
    const days = page.getByRole("textbox", { name: "归档 / 删除时间（天）", exact: true });
    await expect.element(days).toHaveValue("7");
    await days.fill("0");
    runtime.archive = { enabled: false, days: 3 };
    await page.getByRole("button", { name: /^已有项目 \(/u }).click();
    await page.getByRole("button", { name: "Other Project", exact: true }).click();
    await expect.element(days).toHaveValue("0");
    await save();
    expect(payload()).toMatchObject({
      target: { cwd: "/other", projectId: "other" },
      autoArchiveAgent: true,
      autoArchiveDays: 0,
    });
    expect(runtime.writeProjectConfig).not.toHaveBeenCalled();
  },
);

test.each(["group", "substitute"] as const)(
  "%s old host hides archive controls without blocking unrelated saves",
  async (kind) => {
    runtime.archiveSupported = false;
    mount(kind, { ...(kind === "group" ? group : substitute), autoArchiveAgent: true });
    await expect.element(page.getByTestId("auto-archive-fields")).not.toBeInTheDocument();
    await save();
    expect(runtime.readProjectConfig).not.toHaveBeenCalled();
    expect(payload()).toMatchObject({ autoArchiveAgent: true });
    expect(payload()).not.toHaveProperty("autoArchiveDays");
  },
);

test.each(["group", "substitute"] as const)(
  "%s new Project never replaces the task's unedited archive defaults with Project policy",
  async (kind) => {
    runtime.archive = { enabled: kind !== "group", days: 9, action: "delete" };
    mount(kind);
    await page.getByRole("textbox").nth(0).fill("New channel");
    await page.getByRole("button", { name: /^模型提供方 \(/u }).click();
    await page.getByRole("button", { name: "Codex", exact: true }).click();
    await page.getByRole("button", { name: /^模型(?:（可选）)? \(选择模型\)$/u }).click();
    await page.getByRole("button", { name: "GPT", exact: true }).click();
    const days = page.getByRole("textbox", { name: "归档 / 删除时间（天）", exact: true });
    await expect.element(days).toHaveValue("1");
    await page
      .getByRole("button", {
        name: kind === "group" ? "创建群消息处理器" : "创建替身模式",
        exact: true,
      })
      .click();
    await expect.poll(() => runtime.onSaved.mock.calls.length).toBe(1);
    expect(runtime.create.mock.calls[0]?.[0]).toMatchObject({
      autoArchiveAgent: kind === "group",
      autoArchiveDays: 1,
      target: { cwd: "/created", projectId: "created" },
    });
    expect(runtime.readProjectConfig).not.toHaveBeenCalled();
    expect(runtime.writeProjectConfig).not.toHaveBeenCalled();
  },
);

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
        page.getByText(
          "在回答提示词或 Bash 脚本中使用 {{name}} 引用变量。Python 必须将字符串赋给 result。",
          {
            exact: true,
          },
        ),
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
    runtime.archive = { enabled: kind === "group", days: 1 };
    mount(kind, kind === "group" ? group : substitute);
    await page.getByRole("button", { name: "权限级别 (默认)", exact: true }).click();
    await page.getByRole("button", { name: "只读", exact: true }).click();
    await page.getByRole("button", { name: "智能等级 (默认)", exact: true }).click();
    await page.getByRole("button", { name: "高", exact: true }).click();
    const archive = page.getByRole("checkbox", { name: "自动归档", exact: true });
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
      path: `/tmp/project-auto-archive-app/agent-settings-${kind}.png`,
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
