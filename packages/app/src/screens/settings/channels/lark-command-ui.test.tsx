/** @vitest-environment jsdom */
/* eslint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- Test-only DOM event adapters and immutable test snapshots. */
import React, { type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LarkChannelBotStatus } from "@getpaseo/protocol/messages";
import { LarkCommandSection } from "./lark-command-section";
import { LarkCommandEditor } from "./lark-command-editor";
import { LarkCommandExecutionList } from "./lark-command-execution-list";
import { LarkUserIdentityPanel } from "./lark-user-identity-panel";
import { buildLarkCommandInput, createLarkCommandForm } from "./lark-command-form";

(globalThis as typeof globalThis & { React: typeof React }).React = React;
const state = vi.hoisted(() => ({
  commands: {
    inheritanceSupported: true,
    userSupported: true,
    supported: true,
    connected: true,
    upgradeHint: "当前主机不支持指令任务，请升级并重启 daemon。",
    configs: [] as unknown[],
    isLoading: false,
    isMutating: false,
    error: null,
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    refresh: vi.fn(),
  },
  tasks: {
    supported: true,
    connected: true,
    executions: [] as unknown[],
    isLoading: false,
    isMutating: false,
    error: null,
    pause: vi.fn(),
    remove: vi.fn(),
    refresh: vi.fn(),
  },
  confirm: vi.fn(),
  client: { createDirectorylessProject: vi.fn(), removeProject: vi.fn() },
  accounts: [{ id: "account", name: "个人账号", state: "connected", error: null }],
  executionQuery: vi.fn(),
}));
vi.mock("./use-lark-commands", async (original) => ({
  ...(await original<object>()),
  useLarkCommands: () => state.commands,
  useLarkCommandExecutions: (...args: unknown[]) => {
    state.executionQuery(...args);
    return state.tasks;
  },
}));
vi.mock("react-native", () => ({
  Platform: { OS: "web", select: (values: { web?: unknown }) => values.web },
  View: ({ children, testID }: { children: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  Text: ({ children, accessibilityRole }: { children: ReactNode; accessibilityRole?: string }) => (
    <span role={accessibilityRole === "header" ? "heading" : undefined}>{children}</span>
  ),
  FlatList: ({
    data = [],
    renderItem,
  }: {
    data?: unknown[];
    renderItem?: (input: { item: unknown; index: number }) => ReactNode;
  }) => <div>{data.map((item, index) => renderItem?.({ item, index }))}</div>,
}));
vi.mock("@/styles/settings", () => ({ settingsStyles: {} }));
vi.mock("@/components/settings/headings/settings-section", () => ({
  SettingsSection: ({ title, children }: { title: string; children: ReactNode }) => (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  ),
}));
vi.mock("@/components/settings/headings/settings-group", () => ({
  SettingsGroup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    testID,
  }: {
    children: ReactNode;
    onPress: () => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress} disabled={disabled}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    accessibilityLabel,
    disabled,
  }: {
    value: boolean;
    onValueChange: (v: boolean) => void;
    accessibilityLabel: string;
    disabled?: boolean;
  }) => (
    <input
      type="checkbox"
      aria-label={accessibilityLabel}
      checked={value}
      disabled={disabled}
      onChange={(e) => onValueChange(e.target.checked)}
    />
  ),
}));
vi.mock("@/components/ui/form-field", () => ({
  Field: ({ label, children }: { label: string; children: ReactNode }) => (
    <label>
      {label}
      {children}
    </label>
  ),
  FormTextInput: ({
    initialValue,
    value,
    onChangeText,
  }: {
    initialValue?: string;
    value?: string;
    onChangeText: (v: string) => void;
  }) => (
    <input
      value={value}
      defaultValue={initialValue}
      onChange={(e) => onChangeText(e.target.value)}
    />
  ),
}));
vi.mock("@/components/ui/checkbox", () => ({
  CheckboxRow: ({
    checked,
    onToggle,
    disabled,
    accessibilityLabel,
    children,
  }: {
    checked: boolean;
    onToggle: () => void;
    disabled?: boolean;
    accessibilityLabel: string;
    children: ReactNode;
  }) => (
    <label>
      <input
        type="checkbox"
        checked={checked}
        onChange={onToggle}
        disabled={disabled}
        aria-label={accessibilityLabel}
      />
      {children}
    </label>
  ),
}));
vi.mock("@/components/ui/select-field", () => ({
  SelectField: ({
    label,
    value,
    options,
    onChange,
    disabled,
    placeholder,
  }: {
    label: string;
    value: string;
    options: { value: string; label: string }[];
    onChange: (v: string) => void;
    disabled?: boolean;
    placeholder?: string;
  }) => (
    <label>
      {label}
      <select value={value ?? ""} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        <option value="">{placeholder ?? "请选择"}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  ),
}));
vi.mock("@/hooks/use-projects", () => ({
  useProjects: () => ({
    projects: [
      {
        viewKey: "p",
        projectName: "项目",
        hosts: [{ serverId: "host", isOnline: true, projectId: "project", repoRoot: "/project" }],
      },
    ],
  }),
}));
vi.mock("@/hooks/use-assistants", () => ({ useAssistants: () => ({ assistants: [] }) }));
vi.mock("@/hooks/use-teams", () => ({ useTeams: () => ({ teams: [] }) }));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({
    entries: [
      {
        provider: "codex",
        enabled: true,
        models: [{ id: "m", label: "M", thinkingOptions: [{ id: "high", label: "High" }] }],
        modes: [{ id: "admin", label: "Admin" }],
      },
      {
        provider: "claude",
        enabled: true,
        models: [{ id: "claude-model", label: "Claude Model" }],
      },
    ],
    refetchIfStale: vi.fn(),
  }),
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({
    config: { modelScenarios: [] },
    isLoading: false,
    patchConfig: vi.fn(),
  }),
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => true }));
vi.mock("@/data/query", () => ({
  useFetchQuery: () => ({ data: undefined, isError: false, isLoading: false }),
  useReplicaQuery: () => ({ data: undefined, isError: false, isLoading: false }),
}));
vi.mock("./use-lark-user-identity", () => ({
  useLarkUserIdentity: () => ({
    accounts: state.accounts,
    loading: false,
    connected: true,
    error: null,
  }),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => state.client,
  useHostRuntimeIsConnected: () => true,
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: unknown) => unknown) =>
    selector({ upsertProject: vi.fn(), removeProject: vi.fn(), setHasHydratedWorkspaces: vi.fn() }),
}));
vi.mock("@/hooks/open-project", () => ({ registerProjectDescriptor: vi.fn() }));
vi.mock("@/utils/confirm-dialog", () => ({
  confirmDialog: (input: unknown) => state.confirm(input),
}));
vi.mock("./lark-task-workspace-action", () => ({
  LarkTaskWorkspaceAction: ({ agentId }: { agentId: string }) => (
    <button type="button">打开 Agent {agentId}</button>
  ),
}));
const config = {
  ...buildLarkCommandInput(
    {
      ...createLarkCommandForm(null, "bot"),
      targetMode: "custom",
      name: "日报",
      command: "/c1",
      provider: "codex",
      cwd: "/project",
      model: "m",
      modeId: "admin",
      thinkingOptionId: "high",
    },
    "project",
  ),
  command: "c1",
  id: "config",
  createdAt: "now",
  updatedAt: "now",
};
const bot: LarkChannelBotStatus = {
  id: "bot",
  name: "bot",
  connectionStatus: "connected",
  enabled: true,
  error: null,
  appId: "app",
  hasAppSecret: true,
  hasEncryptKey: false,
  hasVerificationToken: false,
  domain: "feishu",
  substitute: { enabled: false, openId: null, name: null },
  bot: null,
  pendingPairings: [],
  authorizedUsers: [],
  target: config.target,
  replyMode: "thread",
  replyMentionSender: true,
  voiceMessageEnabled: false,
  answerEvaluationEnabled: true,
  autoArchiveAgent: false,
  autoDeleteAgent: false,
  autoArchiveDays: 1,
};
beforeEach(() => {
  Object.assign(state.commands, {
    inheritanceSupported: true,
    userSupported: true,
    supported: true,
    connected: true,
    configs: [config],
    isLoading: false,
    isMutating: false,
    error: null,
  });
  state.accounts = [{ id: "account", name: "个人账号", state: "connected", error: null }];
  state.tasks.executions = [];
  state.tasks.error = null;
  state.confirm.mockResolvedValue(true);
  state.commands.create.mockResolvedValue({});
  state.commands.update.mockResolvedValue({});
  state.commands.remove.mockResolvedValue({});
  state.tasks.pause.mockResolvedValue({});
  state.tasks.remove.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
describe("Lark command management UI", () => {
  it.each(["bot-inherit", "bot-custom", "user"] as const)(
    "%s defaults reply mentions on and preserves a saved opt-out",
    async (kind) => {
      const bots = kind === "user" ? [] : [{ ...bot, replyMentionSender: false }];
      const saved = vi.fn();
      const view = render(
        <LarkCommandEditor serverId="host" bots={bots} onSaved={saved} onCancel={vi.fn()} />,
      );
      if (kind === "bot-custom")
        fireEvent.change(screen.getByLabelText("目标配置方式"), { target: { value: "custom" } });
      const mention = screen.getByRole("checkbox", { name: "回答时 @ 消息发送方" });
      expect((mention as HTMLInputElement).checked).toBe(true);
      fireEvent.click(mention);
      expect((mention as HTMLInputElement).checked).toBe(false);
      const signature = screen.getByLabelText("回答提示");
      expect((signature as HTMLInputElement).value).toBe("【机器人代答】");
      fireEvent.change(signature, { target: { value: "【值班助手】" } });
      fireEvent.change(screen.getByLabelText("配置名称"), { target: { value: "日报" } });
      fireEvent.change(screen.getByLabelText("指令名"), { target: { value: "/report" } });
      if (kind === "user")
        fireEvent.change(screen.getByLabelText("已有项目"), { target: { value: "/project" } });
      fireEvent.click(screen.getByText("保存指令任务"));
      await waitFor(() => expect(saved).toHaveBeenCalledOnce());
      const input = state.commands.create.mock.calls[0][0];
      expect(input.replyMentionSender).toBe(false);
      expect(input.replySignature).toBe("【值班助手】");
      view.unmount();
      render(
        <LarkCommandEditor
          serverId="host"
          bots={bots}
          config={{ ...input, id: "saved", createdAt: "now", updatedAt: "now" }}
          onSaved={saved}
          onCancel={vi.fn()}
        />,
      );
      const reopened = screen.getByRole("checkbox", { name: "回答时 @ 消息发送方" });
      expect((reopened as HTMLInputElement).checked).toBe(false);
      expect((screen.getByLabelText("回答提示") as HTMLInputElement).value).toBe("【值班助手】");
      fireEvent.change(screen.getByLabelText("回答提示"), { target: { value: "" } });
      fireEvent.click(reopened);
      fireEvent.click(screen.getByText("保存指令任务"));
      await waitFor(() =>
        expect(state.commands.update).toHaveBeenCalledWith(
          "saved",
          expect.objectContaining({ replyMentionSender: true, replySignature: "" }),
        ),
      );
    },
  );
  it("groups interleaved commands by concrete bot and user identities, preserving row actions", async () => {
    const botOne = { ...config, id: "bot-one", name: "巡检", botId: "shared", identity: undefined };
    const userOne = {
      ...config,
      id: "user-one",
      name: "个人日报",
      identity: { type: "user", accountId: "shared" },
    };
    const botTwo = { ...config, id: "bot-two", name: "提醒", botId: "other", identity: undefined };
    const botThree = { ...botOne, id: "bot-three", name: "汇总" };
    state.commands.configs = [botOne, userOne, botTwo, botThree];
    state.accounts = [{ id: "shared", name: "小李", state: "connected", error: null }];
    const edit = vi.fn(),
      tasks = vi.fn();
    render(
      <LarkCommandSection
        serverId="host"
        bots={
          [
            { id: "shared", name: "值班机器人" },
            { id: "other", name: "值班机器人" },
          ] as LarkChannelBotStatus[]
        }
        onCreate={vi.fn()}
        onEdit={edit}
        onOpenTasks={tasks}
      />,
    );
    const groups = screen.getAllByTestId(/^lark-command-group-/);
    expect(groups).toHaveLength(3);
    expect(
      within(groups[0]).getByRole("heading", { name: "机器人：值班机器人（2）" }),
    ).toBeTruthy();
    expect(within(groups[0]).getByText("巡检 · /c1")).toBeTruthy();
    expect(within(groups[0]).getByText("汇总 · /c1")).toBeTruthy();
    expect(within(groups[0]).queryByText("个人日报 · /c1")).toBeNull();
    const user = within(screen.getByTestId("lark-command-group-user:shared"));
    expect(user.getByRole("heading", { name: "用户：小李（1）" })).toBeTruthy();
    fireEvent.click(user.getByText("编辑"));
    expect(edit).toHaveBeenCalledWith(userOne);
    fireEvent.click(user.getByText("任务列表"));
    expect(tasks).toHaveBeenCalledWith(userOne);
    fireEvent.click(user.getByRole("checkbox"));
    await waitFor(() =>
      expect(state.commands.update).toHaveBeenCalledWith("user-one", { enabled: false }),
    );
    fireEvent.click(user.getByText("删除"));
    await waitFor(() => expect(state.commands.remove).toHaveBeenCalledWith("user-one"));
  });
  it("keeps missing identities separate and refreshes names and counts with the authoritative list", () => {
    state.commands.configs = [
      { ...config, id: "missing-bot", botId: "private-bot", identity: undefined },
      { ...config, id: "missing-user", identity: { type: "user", accountId: "private-user" } },
    ];
    const props = {
      serverId: "host",
      bots: [],
      onCreate: vi.fn(),
      onEdit: vi.fn(),
      onOpenTasks: vi.fn(),
    };
    const rendered = render(<LarkCommandSection {...props} />);
    expect(screen.getByRole("heading", { name: "机器人：名称暂不可用（1）" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "用户：姓名暂不可用（1）" })).toBeTruthy();
    expect(screen.queryByText(/private-bot|private-user/)).toBeNull();
    state.accounts = [{ id: "private-user", name: " 小王 ", state: "connected", error: null }];
    state.commands.configs = [state.commands.configs[1]];
    rendered.rerender(<LarkCommandSection {...props} />);
    expect(screen.getByRole("heading", { name: "用户：小王（1）" })).toBeTruthy();
    expect(screen.getAllByTestId(/^lark-command-group-/)).toHaveLength(1);
    state.commands.configs = [];
    rendered.rerender(<LarkCommandSection {...props} />);
    expect(screen.queryAllByTestId(/^lark-command-group-/)).toHaveLength(0);
    expect(screen.getByText("暂无指令任务")).toBeTruthy();
  });

  it("shows an identity conversion error without discarding input when the inherited bot is deleted", () => {
    const inherited = { ...config, targetMode: "inherit" as const };
    render(
      <LarkCommandEditor
        serverId="host"
        bots={[]}
        config={inherited}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("描述"), { target: { value: "Unsaved description" } });
    fireEvent.change(screen.getByLabelText("执行身份"), { target: { value: "user:account" } });
    expect(screen.getByText("所选机器人已删除，无法复制默认配置，请重新选择机器人")).toBeTruthy();
    expect((screen.getByLabelText("描述") as HTMLInputElement).value).toBe("Unsaved description");
    expect(screen.getByText("连接状态：机器人未连接")).toBeTruthy();
    expect(state.commands.create).not.toHaveBeenCalled();
    expect(state.commands.update).not.toHaveBeenCalled();
  });
  it("creates and saves a personal command with no bot and hides bot evaluation", async () => {
    const saved = vi.fn();
    render(<LarkCommandEditor serverId="host" bots={[]} onSaved={saved} onCancel={vi.fn()} />);
    expect((screen.getByLabelText("执行身份") as HTMLSelectElement).value).toBe("user:account");
    expect(screen.queryByLabelText("回答评价")).toBeNull();
    fireEvent.change(screen.getByLabelText("配置名称"), { target: { value: "个人日报" } });
    fireEvent.change(screen.getByLabelText("指令名"), { target: { value: "/report" } });
    fireEvent.change(screen.getByLabelText("已有项目"), { target: { value: "/project" } });
    fireEvent.click(screen.getByText("保存指令任务"));
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    expect(state.commands.create).toHaveBeenCalledWith(
      expect.objectContaining({
        identity: { type: "user", accountId: "account" },
        targetMode: "custom",
        target: expect.objectContaining({ provider: "claude", model: null }),
      }),
    );
  });
  it("adds a model through the model config box", () => {
    render(<LarkCommandEditor serverId="host" bots={[]} onSaved={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByText("尚未添加模型")).toBeTruthy();
    fireEvent.click(screen.getByTestId("model-config-add"));
    const scenario = screen.getByLabelText("模型场景") as HTMLSelectElement;
    expect(scenario.value).toBe("");
    fireEvent.change(scenario, { target: { value: "custom" } });
    const provider = screen.getByLabelText("模型提供方") as HTMLSelectElement;
    expect(provider.value).toBe("");
    fireEvent.change(provider, { target: { value: "codex" } });
    const model = screen.getByLabelText("模型") as HTMLSelectElement;
    expect(model.value).toBe("");
    expect(screen.getByRole("option", { name: "M" })).toBeTruthy();
    fireEvent.change(model, { target: { value: "m" } });
    fireEvent.click(screen.getByTestId("model-config-save"));
    expect(screen.getByTestId("model-config-entry-0")).toBeTruthy();
    expect(screen.getByText("codex · M")).toBeTruthy();
  });
  it("mounts list actions, confirms deletion and saves authoritative enabled value", async () => {
    const create = vi.fn(),
      edit = vi.fn(),
      tasks = vi.fn();
    render(
      <LarkCommandSection
        serverId="host"
        bots={[]}
        onCreate={create}
        onEdit={edit}
        onOpenTasks={tasks}
      />,
    );
    expect(screen.getByRole("heading", { name: "指令任务（1）" })).toBeTruthy();
    expect(screen.getByText("日报 · /c1")).toBeTruthy();
    expect(screen.getByText(/Project：项目/)).toBeTruthy();
    expect(screen.getByText(/模型：M/)).toBeTruthy();
    expect(screen.getByText(/Provider：codex/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "机器人：名称暂不可用（1）" })).toBeTruthy();
    expect(screen.getByRole("checkbox").getAttribute("checked")).not.toBeNull();
    fireEvent.click(screen.getByText("新增指令任务"));
    expect(create).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByText("编辑"));
    expect(edit).toHaveBeenCalledWith(config);
    fireEvent.click(screen.getByText("任务列表"));
    expect(tasks).toHaveBeenCalledWith(config);
    fireEvent.click(screen.getByRole("checkbox"));
    await waitFor(() =>
      expect(state.commands.update).toHaveBeenCalledWith("config", { enabled: false }),
    );
    fireEvent.click(screen.getByText("删除"));
    await waitFor(() => expect(state.commands.remove).toHaveBeenCalledWith("config"));
    expect(state.confirm).toHaveBeenCalled();
    expect(state.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "删除指令任务" }));
  });
  it("renders Chinese upgrade state without legacy actions", () => {
    state.commands.supported = false;
    render(
      <LarkCommandSection
        serverId="host"
        bots={[]}
        onCreate={vi.fn()}
        onEdit={vi.fn()}
        onOpenTasks={vi.fn()}
      />,
    );
    expect(screen.getByText(/升级并重启 daemon/)).toBeTruthy();
    expect(screen.queryByText("新增指令任务")).toBeNull();
  });
  it("edits independent fields, clears settings when provider changes and never creates an edit project", async () => {
    const saved = vi.fn();
    render(
      <LarkCommandEditor
        serverId="host"
        bots={[bot]}
        config={config}
        onSaved={saved}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId("model-config-edit-0"));
    fireEvent.change(screen.getByLabelText("模型提供方"), { target: { value: "claude" } });
    expect((screen.getByLabelText("模型") as HTMLSelectElement).value).toBe("");
    fireEvent.change(screen.getByLabelText("模型"), { target: { value: "claude-model" } });
    fireEvent.click(screen.getByTestId("model-config-save"));
    fireEvent.click(screen.getByText("保存指令任务"));
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    expect(state.commands.update).toHaveBeenCalledWith(
      "config",
      expect.objectContaining({
        target: expect.objectContaining({
          provider: "claude",
          model: "claude-model",
          modeId: null,
          thinkingOptionId: null,
          projectId: "project",
        }),
      }),
    );
    expect(state.client.createDirectorylessProject).not.toHaveBeenCalled();
  });
  it("blocks incomplete new forms before calling daemon", async () => {
    render(<LarkCommandEditor serverId="host" bots={[]} onSaved={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByText("保存指令任务"));
    await waitFor(() => expect(screen.getByText(/请输入配置名称/)).toBeTruthy());
    expect(state.commands.create).not.toHaveBeenCalled();
  });
  it("saves a description-only edit from a canonical server snapshot", async () => {
    const saved = vi.fn();
    render(
      <LarkCommandEditor
        serverId="host"
        bots={[bot]}
        config={config}
        onSaved={saved}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("指令名").getAttribute("value")).toBe("/c1");
    fireEvent.change(screen.getByLabelText("描述"), { target: { value: "新说明" } });
    fireEvent.click(screen.getByText("保存指令任务"));
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    expect(state.commands.update).toHaveBeenCalledWith(
      "config",
      expect.objectContaining({
        command: "c1",
        description: "新说明",
        target: config.target,
      }),
    );
  });
  it("updates the count and shows disabled state and default model for an empty replica", () => {
    state.commands.configs = [
      { ...config, enabled: false, target: { ...config.target, model: null } },
    ];
    const view = render(
      <LarkCommandSection
        serverId="host"
        bots={[]}
        onCreate={vi.fn()}
        onEdit={vi.fn()}
        onOpenTasks={vi.fn()}
      />,
    );
    expect(screen.getByText(/已停用/)).toBeTruthy();
    expect(screen.getByText(/模型：默认/)).toBeTruthy();
    state.commands.configs = [];
    view.rerender(
      <LarkCommandSection
        serverId="host"
        bots={[]}
        onCreate={vi.fn()}
        onEdit={vi.fn()}
        onOpenTasks={vi.fn()}
      />,
    );
    expect(screen.getByRole("heading", { name: "指令任务（0）" })).toBeTruthy();
    expect(screen.getByText("暂无指令任务")).toBeTruthy();
  });
  it.each([
    [
      "同一机器人已存在 /c1 指令任务（停用任务也占用指令名）",
      "同一机器人已存在 /c1 指令任务（停用任务也占用指令名）",
    ],
    ["connection refused", "指令任务操作失败，请重试；若仍失败，请检查主机连接和任务配置。"],
    [
      JSON.stringify([
        {
          code: "too_big",
          path: ["description"],
          maximum: 2000,
          message: "Too big: expected string to have <=2000 characters",
        },
      ]),
      "描述不能超过 2000 个字符",
    ],
  ])("shows a Chinese save error instead of raw server error %s", async (message, expected) => {
    const saved = vi.fn();
    state.commands.update.mockRejectedValueOnce(new Error(message));
    render(
      <LarkCommandEditor
        serverId="host"
        bots={[bot]}
        config={config}
        onSaved={saved}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByText("保存指令任务"));
    await waitFor(() => expect(screen.getByText(expected)).toBeTruthy());
    expect(saved).not.toHaveBeenCalled();
    expect(screen.queryByText(/Too big|connection refused/)).toBeNull();
  });
  it("shows inherited current values and identity-scoped task count in the list", () => {
    state.commands.configs = [{ ...config, targetMode: "inherit" }];
    state.tasks.executions = [{ id: "execution" }];
    render(
      <LarkCommandSection
        serverId="host"
        bots={[{ ...bot, target: { ...bot.target, model: "latest" } }]}
        onCreate={vi.fn()}
        onEdit={vi.fn()}
        onOpenTasks={vi.fn()}
      />,
    );
    expect(screen.getByText(/继承机器人当前配置/)).toBeTruthy();
    expect(screen.getByText(/模型：latest/)).toBeTruthy();
    expect(screen.getByText(/任务数：1/)).toBeTruthy();
  });
  it("shows personal account state and preserves same-name configs across identities", () => {
    state.accounts[0].state = "disconnected";
    state.commands.configs = [
      config,
      {
        ...config,
        id: "personal",
        botId: undefined,
        identity: { type: "user", accountId: "account" },
      },
    ];
    render(
      <LarkCommandSection
        serverId="host"
        bots={[bot]}
        onCreate={vi.fn()}
        onEdit={vi.fn()}
        onOpenTasks={vi.fn()}
      />,
    );
    expect(screen.getAllByText("日报 · /c1")).toHaveLength(2);
    expect(screen.getByText(/用户：个人账号.*未连接/)).toBeTruthy();
  });
  it("filters list counts and actions by the selected identity", () => {
    state.commands.configs = [
      config,
      {
        ...config,
        id: "personal",
        name: "个人日报",
        botId: undefined,
        identity: { type: "user", accountId: "account" },
      },
    ];
    render(
      <LarkCommandSection
        serverId="host"
        bots={[bot]}
        onCreate={vi.fn()}
        onEdit={vi.fn()}
        onOpenTasks={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("筛选执行身份"), { target: { value: "user:account" } });
    expect(screen.getByRole("heading", { name: "指令任务（1）" })).toBeTruthy();
    expect(screen.getAllByTestId(/^lark-command-group-/)).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "用户：个人账号（1）" })).toBeTruthy();
    expect(screen.queryByText("日报 · /c1")).toBeNull();
    expect(screen.getByText("个人日报 · /c1")).toBeTruthy();
  });
  it("opens a command from a disconnected personal account without any bot", () => {
    state.accounts[0].state = "disconnected";
    const create = vi.fn();
    render(<LarkUserIdentityPanel serverId="host" onAdd={vi.fn()} onCreateCommand={create} />);
    fireEvent.click(screen.getByText("新增指令任务"));
    expect(create).toHaveBeenCalledWith({ type: "user", accountId: "account" });
  });
  it("starts a personal command from its account entry even when bots exist", () => {
    render(
      <LarkCommandEditor
        serverId="host"
        bots={[bot]}
        initialIdentity={{ type: "user", accountId: "account" }}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect((screen.getByLabelText("执行身份") as HTMLSelectElement).value).toBe("user:account");
    expect(screen.queryByLabelText("回答评价")).toBeNull();
  });
  it("saves a disabled disconnected personal config and refuses enable without losing edits", async () => {
    state.accounts[0].state = "disconnected";
    const saved = vi.fn();
    render(<LarkCommandEditor serverId="host" bots={[]} onSaved={saved} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("配置名称"), { target: { value: "离线日报" } });
    fireEvent.change(screen.getByLabelText("指令名"), { target: { value: "/offline" } });
    fireEvent.change(screen.getByLabelText("已有项目"), { target: { value: "/project" } });
    const enabled = screen.getByLabelText("启用指令任务") as HTMLInputElement;
    expect(enabled.checked).toBe(false);
    fireEvent.click(enabled);
    fireEvent.click(screen.getByText("保存指令任务"));
    await waitFor(() => expect(screen.getByText(/个人账号未连接，请重新登录后启用/)).toBeTruthy());
    expect(state.commands.create).not.toHaveBeenCalled();
    fireEvent.click(enabled);
    fireEvent.click(screen.getByText("保存指令任务"));
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    expect(state.commands.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "离线日报",
        enabled: false,
        identity: { type: "user", accountId: "account" },
      }),
    );
  });
  it("gates new identity and inheritance options independently while legacy bot custom saves", async () => {
    state.commands.userSupported = false;
    state.commands.inheritanceSupported = false;
    const saved = vi.fn();
    render(
      <LarkCommandEditor
        serverId="host"
        bots={[bot]}
        config={config}
        onSaved={saved}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.queryByRole("option", { name: "个人账号 · 个人账号" })).toBeNull();
    expect(screen.queryByRole("option", { name: "继承机器人当前配置" })).toBeNull();
    expect(screen.getByText(/仍可使用独立配置/)).toBeTruthy();
    fireEvent.click(screen.getByText("保存指令任务"));
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  });
  it("preserves unsupported personal configuration with an explicit upgrade error", async () => {
    state.commands.userSupported = false;
    const personal = {
      ...config,
      identity: { type: "user" as const, accountId: "account" },
      botId: undefined,
    };
    render(
      <LarkCommandEditor
        serverId="host"
        bots={[]}
        config={personal}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByText("保存指令任务"));
    await waitFor(() =>
      expect(screen.getAllByText(/不支持个人账号指令任务/).length).toBeGreaterThan(0),
    );
    expect((screen.getByLabelText("配置名称") as HTMLInputElement).value).toBe("日报");
    expect(state.commands.update).not.toHaveBeenCalled();
  });
  it("keeps edited input while inherited previews follow a changed bot and saves without a model", async () => {
    const saved = vi.fn();
    const props = { serverId: "host", bots: [bot], onSaved: saved, onCancel: vi.fn() };
    const view = render(<LarkCommandEditor {...props} />);
    fireEvent.change(screen.getByLabelText("配置名称"), { target: { value: "实时日报" } });
    fireEvent.change(screen.getByLabelText("指令名"), { target: { value: "/live" } });
    view.rerender(
      <LarkCommandEditor
        {...props}
        bots={[{ ...bot, target: { ...bot.target, model: "live-model" } }]}
      />,
    );
    await waitFor(() => expect(screen.getByText(/模型：live-model/)).toBeTruthy());
    expect((screen.getByLabelText("配置名称") as HTMLInputElement).value).toBe("实时日报");
    fireEvent.click(screen.getByText("保存指令任务"));
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    expect(state.commands.create).toHaveBeenCalledWith(
      expect.objectContaining({ targetMode: "inherit" }),
    );
  });
  it("shows unknown delivery evidence and scopes bulk pause and delete to the personal config", async () => {
    const personal = {
      ...config,
      identity: { type: "user" as const, accountId: "account" },
      botId: undefined,
    };
    const execution = {
      id: "running",
      configId: config.id,
      configurationSnapshot: personal,
      status: "running",
      request: "需求",
      attachments: [],
      identityDelivery: {
        requestId: "request",
        chatId: "destination",
        body: "回答内容",
        status: "unknown",
        error: "发送结果不确定",
      },
    };
    state.tasks.executions = [
      execution,
      { ...execution, id: "done", status: "completed", identityDelivery: undefined },
    ];
    render(<LarkCommandExecutionList serverId="host" config={personal} />);
    expect(state.executionQuery).toHaveBeenCalledWith("host", "config", {
      type: "user",
      accountId: "account",
    });
    expect(screen.getByText(/发送结果待核对/)).toBeTruthy();
    expect(screen.getByText(/destination/)).toBeTruthy();
    expect(screen.getByText(/不提供重发/)).toBeTruthy();
    expect(screen.getByText(/回答内容/)).toBeTruthy();
    fireEvent.click(screen.getByText("暂停全部执行中任务"));
    await waitFor(() => expect(state.tasks.pause).toHaveBeenCalledWith(["running"]));
    fireEvent.click(screen.getByText("删除全部记录"));
    await waitFor(() => expect(state.tasks.remove).toHaveBeenCalledWith(["running", "done"]));
    expect(state.confirm).toHaveBeenCalled();
  });
  it("reports the real connected bot status in the editor", () => {
    render(<LarkCommandEditor serverId="host" bots={[bot]} onSaved={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByText("连接状态：机器人已连接")).toBeTruthy();
  });
  it("shows execution source, request, status, agent, result and error with scoped actions", async () => {
    state.tasks.executions = [
      {
        id: "task",
        configId: "config",
        configurationSnapshot: config,
        chatName: "来源群",
        chatId: "chat",
        senderName: "张三",
        senderOpenId: "user",
        messageId: "message",
        rootId: "root",
        threadId: "thread",
        request: "生成日报",
        status: "running",
        agentId: "agent",
        result: "结果",
        error: "错误",
        attachments: [],
        createdAt: "now",
        updatedAt: "now",
      },
    ];
    render(<LarkCommandExecutionList serverId="host" config={config} />);
    for (const text of [/来源群/, /张三/, /生成日报/, /执行中/, /结果/, /错误/, /打开 Agent agent/])
      expect(screen.getAllByText(text).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByText("暂停"));
    await waitFor(() => expect(state.tasks.pause).toHaveBeenCalledWith(["task"]));
    fireEvent.click(screen.getByText("删除记录"));
    await waitFor(() => expect(state.tasks.remove).toHaveBeenCalledWith(["task"]));
  });
});
