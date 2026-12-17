/* oxlint-disable react-perf/jsx-no-new-object-as-prop, react-perf/jsx-no-new-function-as-prop -- Browser test render harness. */
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { page } from "vitest/browser";
import { afterEach, expect, test, vi } from "vitest";
import type { LarkSubstituteMode, LarkGroupMessageProcessor } from "@getpaseo/protocol/messages";
import type { LarkCommandConfig } from "@getpaseo/protocol/channel/lark/command-types";
import { LarkChannelBotStatusSchema } from "@getpaseo/protocol/channel/lark/types";
import { LarkCommandEditor } from "./lark-command-editor";
import { LarkSubstituteModeEditor } from "./lark-substitute-mode-editor";
import { LarkGroupMessageProcessorEditor } from "./lark-group-message-processor-editor";
import { buildLarkCommandInput, createLarkCommandForm } from "./lark-command-form";
import {
  buildSubstituteModeInput,
  createSubstituteModeFormState,
} from "./lark-substitute-mode-form-model";
import {
  buildProcessorInput,
  formFromProcessor,
  validateProcessorForm,
} from "./lark-group-message-processor-form-model";

// Exercise the actual editors and save handlers, with external host/network and
// unrelated rich settings controls replaced by deterministic boundaries.
const host = vi.hoisted(() => ({
  update: vi.fn(async (_id: string, input: unknown) => input),
  create: vi.fn(async (input: unknown) => input),
  onSaved: vi.fn(),
  projects: [
    {
      viewKey: "project",
      projectName: "项目",
      hosts: [{ serverId: "host", isOnline: true, repoRoot: "/project", projectId: "project" }],
    },
  ],
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: () => true,
  useHostFeatureMap: () => ({}),
  useHostFeatureAvailability: () => true,
  hostSupportsFeature: () => true,
  selectHostFeature: () => true,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => null,
  getHostRuntimeStore: vi.fn(),
  useHostRuntimeIsConnected: () => true,
  useHostRuntimeSnapshot: () => null,
  useHosts: () => [],
  useHostRuntimeConnectionStatus: () => "online",
  useHostRuntimeConnectionStatuses: () => ({}),
  useHostRuntimeLastError: () => null,
  useHostRuntimeHelloRejection: () => null,
  useHostRuntimeIsDirectoryLoading: () => false,
  useHostRegistryStatus: () => "ready",
  useHostRegistryLoaded: () => true,
  useHostConfirmation: () => null,
  useHostMutations: () => ({}),
  useHostRuntimeAgentDirectoryStatus: () => "ready",
  getHostRuntimeConnectionStatusSince: () => null,
}));
vi.mock("@/components/ui/select-field", () => ({
  SelectField: () => null,
  SelectFieldTrigger: () => null,
}));
vi.mock("@/hooks/use-projects", () => ({ useProjects: () => ({ projects: host.projects }) }));
vi.mock("@/hooks/use-assistants", () => ({ useAssistants: () => ({ assistants: [] }) }));
vi.mock("@/hooks/use-teams", () => ({ useTeams: () => ({ teams: [] }) }));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: [], error: null }),
}));
vi.mock("@/hooks/open-project", () => ({ registerProjectDescriptor: vi.fn() }));
vi.mock("./use-lark-commands", () => ({
  useLarkCommands: () => ({
    supported: true,
    userSupported: true,
    inheritanceSupported: true,
    connected: true,
    isMutating: false,
    create: host.create,
    update: host.update,
  }),
  LARK_COMMAND_UPGRADE_HINT: "",
  LARK_USER_COMMAND_UPGRADE_HINT: "",
  LARK_COMMAND_INHERIT_UPGRADE_HINT: "",
}));
vi.mock("./use-lark-user-identity", () => ({
  useLarkUserIdentity: () => ({ accounts: [], loading: false, connected: true }),
}));
vi.mock("./use-lark-substitute-modes", () => ({
  useLarkSubstituteModes: () => ({ isMutating: false, create: host.create, update: host.update }),
}));
vi.mock("./use-lark-group-message-processors", () => ({
  useLarkGroupMessageProcessors: () => ({
    isMutating: false,
    create: host.create,
    update: host.update,
  }),
}));
vi.mock("./use-lark-task-directory", () => ({
  useLarkTaskDirectory: () => ({
    directory: null,
    accounts: [],
    resolveUsers: async () => [],
    resolveChats: async () => [],
  }),
}));
vi.mock("@/plugins/text-assist", () => ({
  HostTextAssistControl: () => null,
  HostTextAssistScope: ({ children }: { children: import("react").ReactNode }) => children,
}));
vi.mock("@/projects/lark/lark-user-oauth-card", () => ({ LarkUserOAuthCard: () => null }));
vi.mock("@/model-scenarios/model-scenario-field", () => ({
  ModelScenarioField: () => null,
  useModelScenarioParameters: (_id: string, form: { provider: string; model: string }) => ({
    provider: form.provider,
    model: form.model,
    locked: false,
    modelDisabled: false,
  }),
}));
vi.mock("@/model-scenarios/execution-parameter-fields", () => ({
  useExecutionParameterFields: () => null,
}));
vi.mock("@/model-scenarios/single-model-fields", () => ({ SingleModelFields: () => null }));
vi.mock("./lark-agent-settings-fields", () => ({ LarkAgentSettingsFields: () => null }));
vi.mock("./lark-rule-tree-editor", () => ({
  LarkRuleTreeEditor: () => null,
  LarkRuleTreeCompatibilityHint: () => null,
}));
vi.mock("./lark-group-message-processor-rules-fields", () => ({
  LarkGroupMessageProcessorRulesFields: () => null,
  LarkGroupMessageProcessorPromptHelp: () => null,
}));
vi.mock("./lark-prompt-settings-fields", () => ({ LarkPromptSettingsFields: () => null }));
vi.mock("./lark-command-target-fields", () => ({
  LarkCommandTargetFields: () => null,
  LarkCommandTargetPreview: () => null,
}));
vi.mock("./lark-project-binding-fields", () => ({ LarkProjectBindingFields: () => null }));
vi.mock("./lark-task-list-scope-field", () => ({ LarkTaskListScopeField: () => null }));
vi.mock("@/projects/config/auto-archive-fields", () => ({ AutoArchiveFields: () => null }));
vi.mock("@/projects/config/use-project-auto-archive", () => ({
  useProjectAutoArchive: () => ({
    blocked: false,
    supported: true,
    deleteSupported: true,
    dirty: false,
    value: { enabled: false, deleteAgent: false, days: "1" },
    invalidate: async () => {},
  }),
}));

const bot = LarkChannelBotStatusSchema.parse({
  id: "bot",
  name: "测试机器人",
  appId: "app",
  enabled: true,
  connectionStatus: "connected",
  error: null,
  hasAppSecret: true,
  hasEncryptKey: false,
  hasVerificationToken: false,
  domain: "feishu",
  bot: null,
  pendingPairings: [],
  authorizedUsers: [],
  target: {
    kind: "workspace",
    cwd: "/project",
    projectId: "project",
    workspaceId: null,
    provider: "codex",
    model: "model",
  },
  answerEvaluationEnabled: true,
  answerCardActions: [
    { id: "docs", type: "link", label: "机器人文档", url: "https://example.com/bot" },
  ],
});
const directory = {
  serverId: "host",
  bots: [bot],
  directory: null,
  resolveDirectoryUsers: async () => [],
  resolveDirectoryChats: async () => [],
  onSaved: host.onSaved,
};
let root: Root;
let container: HTMLDivElement;
afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
  vi.clearAllMocks();
});

test.each(["command", "substitute", "group"] as const)(
  "%s real editor saves and reopens custom, empty and inherited buttons",
  async (kind) => {
    await page.viewport(720, 1000);
    const form = {
      name: "测试任务",
      botId: "bot",
      provider: "codex",
      model: "model",
      cwd: "/project",
      answerEvaluationEnabled: true,
    };
    function initialInput() {
      if (kind === "command")
        return buildLarkCommandInput(
          {
            ...createLarkCommandForm(null, "bot"),
            ...form,
            command: "/report",
            targetMode: "inherit",
          },
          "project",
        );
      if (kind === "substitute")
        return buildSubstituteModeInput({
          form: { ...createSubstituteModeFormState(null, [bot]), ...form },
          selectedBot: bot,
        });
      return buildProcessorInput({
        form: { ...formFromProcessor(null, [bot]), ...form },
        ...validateProcessorForm({ ...formFromProcessor(null, [bot]), ...form }, "existing"),
        cwd: "/project",
        projectId: "project",
      });
    }
    const input = initialInput();
    let saved = { ...input, id: "task", createdAt: "now", updatedAt: "now" };
    container = document.createElement("div");
    Object.assign(container.style, { padding: "16px", maxWidth: "700px" });
    document.body.append(container);
    root = createRoot(container);
    let revision = 0;
    function render() {
      revision++;
      let editor: import("react").ReactNode;
      if (kind === "command")
        editor = (
          <LarkCommandEditor
            key={revision}
            serverId="host"
            bots={[bot]}
            config={saved as LarkCommandConfig}
            onSaved={host.onSaved}
            onCancel={() => {}}
          />
        );
      else if (kind === "substitute")
        editor = (
          <LarkSubstituteModeEditor
            key={revision}
            {...directory}
            mode={saved as LarkSubstituteMode}
          />
        );
      else
        editor = (
          <LarkGroupMessageProcessorEditor
            key={revision}
            {...directory}
            processor={saved as LarkGroupMessageProcessor}
          />
        );
      flushSync(() => root.render(editor));
    }
    async function save() {
      const count = host.update.mock.calls.length;
      await page
        .getByRole("button", {
          name: kind === "command" ? "保存指令任务" : "保存修改",
          exact: true,
        })
        .click();
      await expect.poll(() => host.update.mock.calls.length).toBe(count + 1);
      await expect.poll(() => host.onSaved.mock.calls.length).toBe(count + 1);
      saved = { ...saved, ...(host.update.mock.calls.at(-1)![1] as object) };
    }
    render();
    await expect
      .element(page.getByText("沿用发送机器人：机器人文档", { exact: true }))
      .toBeVisible();
    await page.getByRole("button", { name: "本任务自定义", exact: true }).click();
    await page.getByRole("textbox", { name: "按钮 1 名称", exact: true }).fill("任务文档");
    await page
      .getByRole("textbox", { name: "按钮 1 链接", exact: true })
      .fill("https://example.com/task");
    await save();
    expect(saved.answerCardActions).toEqual([
      { id: "docs", label: "任务文档", type: "link", url: "https://example.com/task" },
    ]);
    render();
    await expect
      .element(page.getByRole("textbox", { name: "按钮 1 名称", exact: true }))
      .toHaveValue("任务文档");
    await page.getByTestId("lark-task-answer-card-actions").screenshot({
      path: `/Users/bytedance/paseo/lark-task-answer-buttons-20261217/${kind}-custom.png`,
    });
    await page.getByRole("button", { name: "清空按钮", exact: true }).click();
    await save();
    expect(saved.answerCardActions).toEqual([]);
    render();
    await expect
      .element(page.getByText("本任务独立配置：无按钮，使用普通消息", { exact: true }))
      .toBeVisible();
    await page.getByRole("button", { name: "沿用发送机器人", exact: true }).click();
    await save();
    expect(saved.answerCardActions).toBeNull();
    render();
    await expect
      .element(page.getByText("沿用发送机器人：机器人文档", { exact: true }))
      .toBeVisible();
    expect(bot.answerCardActions?.[0]?.label).toBe("机器人文档");
  },
);
