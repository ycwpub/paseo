/** @vitest-environment jsdom */
/* eslint-disable react-perf/jsx-no-new-function-as-prop -- Test-only DOM event adapters. */
import React, { type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LarkCommandSection } from "./lark-command-section";
import { LarkCommandEditor } from "./lark-command-editor";
import { LarkCommandExecutionList } from "./lark-command-execution-list";
import { buildLarkCommandInput, createLarkCommandForm } from "./lark-command-form";

(globalThis as typeof globalThis & { React: typeof React }).React = React;
const state = vi.hoisted(() => ({
  commands: {
    supported: true,
    connected: true,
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
}));
vi.mock("./use-lark-commands", async (original) => ({
  ...(await original<object>()),
  useLarkCommands: () => state.commands,
  useLarkCommandExecutions: () => state.tasks,
}));
vi.mock("react-native", () => ({
  Platform: { OS: "web", select: (values: { web?: unknown }) => values.web },
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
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
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
  }: {
    children: ReactNode;
    onPress: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" onClick={onPress} disabled={disabled}>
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
    onChangeText,
  }: {
    initialValue: string;
    onChangeText: (v: string) => void;
  }) => <input defaultValue={initialValue} onChange={(e) => onChangeText(e.target.value)} />,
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
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => true }));
vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeClient: () => state.client }));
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
beforeEach(() => {
  Object.assign(state.commands, {
    supported: true,
    connected: true,
    configs: [config],
    isLoading: false,
    isMutating: false,
    error: null,
  });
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
  it("offers only concrete models and shows a Chinese placeholder before selection", () => {
    render(<LarkCommandEditor serverId="host" bots={[]} onSaved={vi.fn()} onCancel={vi.fn()} />);
    const model = screen.getByLabelText("模型") as HTMLSelectElement;
    expect(model.value).toBe("");
    expect(model.selectedOptions[0].textContent).toBe("选择模型");
    expect(screen.queryByRole("option", { name: "Provider 默认模型" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "codex" } });
    expect(model.value).toBe("");
    expect(model.selectedOptions[0].textContent).toBe("选择模型");
    expect(screen.queryByRole("option", { name: "Provider 默认模型" })).toBeNull();
    expect(screen.getByRole("option", { name: "M" })).toBeTruthy();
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
    expect(screen.getByText(/模型：m/)).toBeTruthy();
    expect(screen.getByText(/Provider：codex/)).toBeTruthy();
    expect(screen.getByText(/机器人：bot/)).toBeTruthy();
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
        bots={[]}
        config={config}
        onSaved={saved}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "claude" } });
    expect((screen.getByLabelText("模型") as HTMLSelectElement).value).toBe("");
    fireEvent.click(screen.getByText("保存指令任务"));
    await waitFor(() => expect(screen.getByText("请选择具体模型")).toBeTruthy());
    expect(saved).not.toHaveBeenCalled();
    expect(state.commands.update).not.toHaveBeenCalled();
    expect(state.client.createDirectorylessProject).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("模型"), { target: { value: "claude-model" } });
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
        bots={[]}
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
    expect(screen.getByText(/模型：Provider 默认模型/)).toBeTruthy();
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
        bots={[]}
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
