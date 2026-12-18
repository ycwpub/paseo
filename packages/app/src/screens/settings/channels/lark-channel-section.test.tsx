/**
 * @vitest-environment jsdom
 */
import React, { type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render as renderComponent,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type {
  LarkBotApplication,
  LarkChannelBotStatus,
  LarkChannelStatus,
  LarkGroupMessageProcessor,
  LarkReminder,
  LarkSubstituteMode,
  LarkAnswerEvaluationRecord,
} from "@getpaseo/protocol/messages";
import { afterEach, describe, expect, test, vi } from "vitest";
import { LarkChannelSection } from "./lark-channel-section";
import {
  LarkUserModeInputSchema,
  type LarkUserMode,
} from "@getpaseo/protocol/channel/lark/user-identity";

(globalThis as typeof globalThis & { React: typeof React }).React = React;

vi.mock("./lark-command-section", () => ({
  LarkCommandSection: ({ onCreate }: { onCreate: () => void }) => (
    <button type="button" onClick={onCreate}>
      新增指令任务
    </button>
  ),
}));
vi.mock("./lark-command-editor", () => ({
  LarkCommandEditor: ({ onSaved }: { onSaved: () => void }) => (
    <button type="button" onClick={onSaved}>
      保存指令任务
    </button>
  ),
  LarkCommandEditPage: () => <span>指令任务编辑页</span>,
}));
vi.mock("./lark-command-execution-list", () => ({
  LarkCommandExecutionList: () => <span>指令任务执行页</span>,
}));

vi.mock("@/components/ui/checkbox", () => ({
  CheckboxRow: ({
    checked,
    onToggle,
    accessibilityLabel,
    disabled,
    children,
  }: {
    checked: boolean;
    onToggle: () => void;
    accessibilityLabel: string;
    disabled?: boolean;
    children: ReactNode;
  }) => (
    <label>
      <input
        type="checkbox"
        checked={checked}
        onChange={onToggle}
        aria-label={accessibilityLabel}
        disabled={disabled}
      />
      {children}
    </label>
  ),
}));

vi.mock("@/components/settings/headings/settings-group", () => ({
  SettingsGroup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

function render(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return renderComponent(ui, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

const { theme } = vi.hoisted(() => ({
  theme: {
    spacing: { 1: 4, 2: 8, 3: 12, 4: 16, 6: 24 },
    borderRadius: { md: 6, lg: 8, full: 9999 },
    borderWidth: { 1: 1 },
    fontSize: { xs: 11, sm: 13, base: 15 },
    fontFamily: { mono: "monospace" },
    fontWeight: { normal: "400", medium: "500" },
    opacity: { 50: 0.5 },
    colors: {
      foreground: "#fff",
      foregroundMuted: "#aaa",
      surface1: "#111",
      surface2: "#222",
      surface3: "#333",
      border: "#444",
      borderAccent: "#555",
      accent: "#0a0",
      accentForeground: "#fff",
      destructive: "#a00",
      destructiveForeground: "#fff",
      statusSuccess: "#0f0",
      statusWarning: "#ff0",
      statusDanger: "#f00",
    },
  },
}));

const channelState = vi.hoisted(() => ({
  current: {
    status: null as LarkChannelStatus | null,
    configure: vi.fn(),
    deleteBot: vi.fn(),
    testConnection: vi.fn(),
    setEnabled: vi.fn(),
    approvePairing: vi.fn(),
    rejectPairing: vi.fn(),
    revokeUser: vi.fn(),
    resolveDirectoryUsers: vi.fn(),
    resolveDirectoryUser: vi.fn(),
    resolveDirectoryChats: vi.fn(),
    scanDirectoryPrivateUsers: vi.fn(),
    scanDirectoryGroupUsers: vi.fn(),
    addDirectoryPrivateUser: vi.fn(),
    clearDirectoryFirstMessages: vi.fn(),
    createDirectoryUser: vi.fn(),
    deleteDirectoryUsers: vi.fn(),
    updateDirectoryUser: vi.fn(),
    application: null as LarkBotApplication | null,
    applyBot: vi.fn(),
    refreshApplication: vi.fn(),
    clearApplication: vi.fn(),
  },
}));

const projectRuntime = vi.hoisted(() => ({
  createDirectorylessProject: vi.fn(),
  removeProject: vi.fn(),
  registerProjectDescriptor: vi.fn(),
  upsertProject: vi.fn(),
  removeProjectFromStore: vi.fn(),
  setHasHydratedWorkspaces: vi.fn(),
  listLarkAnswerEvaluations: vi.fn(
    async (): Promise<{ evaluations: LarkAnswerEvaluationRecord[]; error: string | null }> => ({
      evaluations: [],
      error: null,
    }),
  ),
  listLarkHandoffs: vi.fn(async () => ({ handoffs: [], error: null })),
  listLarkVoiceSummaries: vi.fn(async () => ({ jobs: [], error: null })),
  on: vi.fn(() => () => {}),
}));

const openConsole = vi.hoisted(() => vi.fn(async (_url: string) => {}));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: openConsole }));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: unknown) => (typeof factory === "function" ? factory(theme) : factory),
  },
  withUnistyles:
    (Component: React.ComponentType<Record<string, unknown>>) =>
    ({
      uniProps,
      ...rest
    }: { uniProps?: (theme: unknown) => Record<string, unknown> } & Record<string, unknown>) => {
      const themed = uniProps ? uniProps(theme) : {};
      return React.createElement(Component, { ...rest, ...themed });
    },
}));

vi.mock("lucide-react-native", () => ({
  Bot: () => <span data-testid="bot-icon" />,
  ExternalLink: () => <span data-testid="external-link-icon" />,
}));

vi.mock("react-native-svg", () => ({
  SvgXml: () => <span data-testid="qr-code" />,
}));

vi.mock("@/projects/lark/lark-user-oauth-card", () => ({
  LarkUserOAuthCard: ({ appId }: { appId: string }) => (
    <span data-testid="lark-user-oauth-card">{appId}</span>
  ),
}));

vi.mock("./use-lark-channel", () => ({
  useLarkChannel: () => ({
    status: channelState.current.status,
    isLoading: false,
    isConnected: true,
    error: null,
    configure: channelState.current.configure,
    deleteBot: channelState.current.deleteBot,
    testConnection: channelState.current.testConnection,
    setEnabled: channelState.current.setEnabled,
    approvePairing: channelState.current.approvePairing,
    rejectPairing: channelState.current.rejectPairing,
    revokeUser: channelState.current.revokeUser,
    resolveDirectoryUsers: channelState.current.resolveDirectoryUsers,
    resolveDirectoryUser: channelState.current.resolveDirectoryUser,
    resolveDirectoryChats: channelState.current.resolveDirectoryChats,
    scanDirectoryPrivateUsers: channelState.current.scanDirectoryPrivateUsers,
    scanDirectoryGroupUsers: channelState.current.scanDirectoryGroupUsers,
    addDirectoryPrivateUser: channelState.current.addDirectoryPrivateUser,
    clearDirectoryFirstMessages: channelState.current.clearDirectoryFirstMessages,
    createDirectoryUser: channelState.current.createDirectoryUser,
    deleteDirectoryUsers: channelState.current.deleteDirectoryUsers,
    updateDirectoryUser: channelState.current.updateDirectoryUser,
    application: channelState.current.application,
    applyBot: channelState.current.applyBot,
    refreshApplication: channelState.current.refreshApplication,
    clearApplication: channelState.current.clearApplication,
    isApplying: false,
    isMutating: false,
    mutationError: null,
  }),
}));

vi.mock("@/runtime/host-features", () => ({
  useHostFeature: () => true,
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeIsConnected: () => true,
  useHostRuntimeClient: () => projectRuntime,
}));

vi.mock("@/hooks/open-project", () => ({
  registerProjectDescriptor: (input: { project: unknown }) => {
    projectRuntime.registerProjectDescriptor(input.project);
    return true;
  },
}));

vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      upsertProject: projectRuntime.upsertProject,
      removeProject: projectRuntime.removeProjectFromStore,
      setHasHydratedWorkspaces: projectRuntime.setHasHydratedWorkspaces,
    }),
}));

vi.mock("./lark-project-binding-fields", () => ({
  LarkProjectBindingFields: ({
    mode,
    cwd,
    newProjectName,
    projectOptions,
    onModeChange,
    onCwdChange,
    onNewProjectNameChange,
  }: {
    mode: "existing" | "create";
    cwd: string;
    newProjectName: string;
    projectOptions: Array<{ value: string; label: string }>;
    onModeChange: (value: "existing" | "create") => void;
    onCwdChange: (value: string) => void;
    onNewProjectNameChange: (value: string) => void;
  }) => {
    const handleModeChange = React.useCallback(
      (event: React.ChangeEvent<HTMLSelectElement>) => {
        onModeChange(event.currentTarget.value as "existing" | "create");
      },
      [onModeChange],
    );
    const handleCwdChange = React.useCallback(
      (event: React.ChangeEvent<HTMLSelectElement>) => {
        onCwdChange(event.currentTarget.value);
      },
      [onCwdChange],
    );
    const handleNameChange = React.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => {
        onNewProjectNameChange(event.currentTarget.value);
      },
      [onNewProjectNameChange],
    );

    return (
      <>
        <label>
          <span>项目配置方式</span>
          <select aria-label="项目配置方式" value={mode} onChange={handleModeChange}>
            <option value="existing">选择已有项目</option>
            <option value="create">创建新项目</option>
          </select>
        </label>
        {mode === "existing" ? (
          <label>
            <span>已有项目</span>
            <select aria-label="已有项目" value={cwd} onChange={handleCwdChange}>
              {projectOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label>
            <span>新项目名称</span>
            <input
              aria-label="新项目名称"
              placeholder="新项目名称"
              value={newProjectName}
              onChange={handleNameChange}
            />
          </label>
        )}
      </>
    );
  },
}));

vi.mock("@/hooks/use-assistants", () => ({
  useAssistants: () => ({
    assistants: [
      { id: "assistant-1", name: "Settlement", description: "Settlement helper" },
      { id: "assistant-2", name: "Reviewer", description: "Reviews changes" },
    ],
    isLoading: false,
  }),
}));

vi.mock("@/hooks/use-teams", () => ({
  useTeams: () => ({
    teams: [
      {
        id: "team-1",
        name: "Delivery team",
        leaderAssistantId: "assistant-1",
        assistantIds: ["assistant-1", "assistant-2"],
        assistants: [],
      },
    ],
    isLoading: false,
  }),
}));

vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({
    entries: [
      {
        provider: "claude",
        label: "Claude",
        enabled: true,
        defaultModeId: "accept-edits",
        modes: [
          { id: "ask", label: "Ask every time" },
          { id: "accept-edits", label: "Accept edits" },
        ],
        models: [
          {
            id: "sonnet",
            label: "Sonnet",
            description: "Sonnet",
            defaultThinkingOptionId: "high",
            thinkingOptions: [
              { id: "low", label: "Low" },
              { id: "high", label: "High", isDefault: true },
            ],
          },
        ],
      },
    ],
    isLoading: false,
    isFetching: false,
  }),
}));

vi.mock("@/hooks/use-projects", () => ({
  useProjects: () => ({
    projects: [
      {
        projectKey: "project-1",
        projectName: "Repo",
        projectCustomName: null,
        hosts: [{ serverId: "server-1", isOnline: true, repoRoot: "/repo/app" }],
      },
    ],
  }),
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    testID,
    variant,
    accessibilityLabel,
  }: {
    children: ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    testID?: string;
    variant?: string;
    accessibilityLabel?: string;
  }) => (
    <button
      type="button"
      disabled={disabled}
      onClick={onPress}
      data-testid={testID}
      data-variant={variant}
      aria-label={accessibilityLabel}
    >
      {children}
    </button>
  ),
}));

vi.mock("@/components/ui/form-field", () => ({
  Field: ({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) => (
    <label>
      <span>{label}</span>
      {children}
      {hint ? <small>{hint}</small> : null}
    </label>
  ),
  FormTextInput: ({
    initialValue,
    value: controlledValue,
    accessibilityLabel,
    placeholder,
    resetKey,
    onChangeText,
  }: {
    initialValue?: string;
    value?: string;
    accessibilityLabel?: string;
    placeholder?: string;
    resetKey?: string | number;
    onChangeText: (value: string) => void;
  }) => {
    const [value, setValue] = React.useState(initialValue ?? "");
    React.useEffect(() => {
      setValue(initialValue ?? "");
    }, [initialValue, resetKey]);
    return React.createElement("input", {
      value: controlledValue ?? value,
      "aria-label": accessibilityLabel,
      placeholder,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
        setValue(event.currentTarget.value);
        onChangeText(event.currentTarget.value);
      },
    });
  },
}));

vi.mock("@/components/ui/select-field", () => ({
  SelectField: (props: {
    label: string;
    value?: string | null;
    selectedDisplay?: { label: string } | null;
    options?: Array<{ value: string; label: string }>;
    onChange?: (value: string) => void;
    disabled?: boolean;
  }) => {
    const { onChange } = props;
    const handleChange = React.useCallback(
      (event: React.ChangeEvent<HTMLSelectElement>) => {
        onChange?.(event.currentTarget.value);
      },
      [onChange],
    );
    return (
      <label>
        <span>{props.label}</span>
        <select
          aria-label={props.label}
          value={props.value ?? ""}
          disabled={props.disabled}
          onChange={handleChange}
        >
          <option value="" />
          {(props.options ?? []).map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <span>{props.selectedDisplay?.label ?? ""}</span>
      </label>
    );
  },
}));

vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    disabled,
    accessibilityLabel,
  }: {
    value: boolean;
    onValueChange: (value: boolean) => void;
    disabled?: boolean;
    accessibilityLabel?: string;
  }) =>
    React.createElement("input", {
      type: "checkbox",
      checked: value,
      disabled,
      "aria-label": accessibilityLabel,
      onChange: () => undefined,
      onClick: () => onValueChange(!value),
    }),
}));

vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span>Loading</span>,
}));

vi.mock("@/components/settings/headings/settings-section", () => ({
  SettingsSection: ({ title, children }: { title: string; children: ReactNode }) => (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  ),
}));

vi.mock("@/components/settings/detail-row", () => ({
  SettingsDetailRow: ({
    label,
    hint,
    onPress,
    disabled,
    testID,
  }: {
    label: string;
    hint?: string;
    onPress: () => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <button type="button" disabled={disabled} data-testid={testID} onClick={onPress}>
      {label}
      {hint ? <span>{hint}</span> : null}
    </button>
  ),
}));

vi.mock("./lark-reminder-section", () => ({
  LarkReminderSection: ({
    onCreate,
    onEdit,
  }: {
    onCreate: () => void;
    onEdit: (reminder: LarkReminder) => void;
  }) => {
    const handleEdit = React.useCallback(() => {
      onEdit({
        id: "reminder-1",
        name: "等待确认",
        botId: "bot-1",
        chatId: "oc_group",
        targetOpenIds: ["ou_alice"],
        message: "请确认",
        frequencySeconds: 600,
        sender: { type: "bot" },
        status: "active",
        createdAt: "2026-08-29T00:00:00.000Z",
        updatedAt: "2026-08-29T00:00:00.000Z",
        startedAt: "2026-08-29T00:00:00.000Z",
        completedAt: null,
        lastSentAt: null,
        nextRunAt: "2026-08-29T00:00:00.000Z",
        sendCount: 0,
        lastError: null,
        reply: null,
      });
    }, [onEdit]);
    return (
      <div>
        <button type="button" onClick={onCreate}>
          创建定时任务
        </button>
        <button type="button" onClick={handleEdit}>
          编辑定时任务
        </button>
      </div>
    );
  },
  LarkReminderEditor: ({ reminder, onSaved }: { reminder?: LarkReminder; onSaved: () => void }) => (
    <div>
      <span>{reminder ? `正在编辑 ${reminder.name}` : "正在创建定时任务"}</span>
      <button type="button" onClick={onSaved}>
        保存定时任务
      </button>
    </div>
  ),
}));

vi.mock("./lark-substitute-mode-section", () => ({
  LarkSubstituteModeSection: ({
    onCreate,
    onEdit,
    onOpenTasks,
    onEditUser,
    onOpenUserTasks,
  }: {
    onCreate: () => void;
    onOpenTasks: (mode: LarkSubstituteMode) => void;
    onEdit: (mode: LarkSubstituteMode) => void;
    onEditUser: (mode: LarkUserMode) => void;
    onOpenUserTasks: (mode: LarkUserMode) => void;
  }) => {
    const mode = React.useMemo<LarkSubstituteMode>(
      () => ({
        id: "substitute-1",
        name: "工作替身",
        enabled: true,
        botId: "bot-1",
        privateScan: {
          enabled: true,
          intervalMinutes: 30,
          lookbackMinutes: 60,
          excludeRecentMinutes: 20,
        },
        disclosure: { enabled: true, prompt: "【机器人代答】" },
        customPrompt: "",
        delaySeconds: 10,
        autoArchiveAgent: false,
        groupCategoryAutoArchiveAgent: false,
        activeTimeRanges: [],
        allowlist: [],
        denylist: [],
        target: makeBot().target,
        createdAt: "2026-09-04T00:00:00.000Z",
        updatedAt: "2026-09-04T00:00:00.000Z",
      }),
      [],
    );
    const handleEdit = React.useCallback(() => {
      onEdit(mode);
    }, [mode, onEdit]);
    const handleOpenTasks = React.useCallback(() => {
      onOpenTasks(mode);
    }, [mode, onOpenTasks]);
    const userMode = React.useMemo<LarkUserMode>(
      () => ({
        ...LarkUserModeInputSchema.parse({
          identityType: "user",
          accountId: "personal",
          name: "个人工作替身",
          target: makeBot().target,
        }),
        id: "user-mode-1",
        revision: 1,
        createdAt: "now",
        updatedAt: "now",
      }),
      [],
    );
    const editUser = React.useCallback(() => onEditUser(userMode), [onEditUser, userMode]);
    const userTasks = React.useCallback(
      () => onOpenUserTasks(userMode),
      [onOpenUserTasks, userMode],
    );
    return (
      <div>
        <button type="button" onClick={onCreate}>
          创建替身模式
        </button>
        <button type="button" onClick={handleEdit}>
          编辑替身模式
        </button>
        <button type="button" onClick={handleOpenTasks}>
          工作替身任务
        </button>
        <button type="button" onClick={editUser}>
          编辑用户身份替身
        </button>
        <button type="button" onClick={userTasks}>
          用户替身任务
        </button>
      </div>
    );
  },
  LarkSubstituteModeEditor: ({
    mode,
    onSaved,
  }: {
    mode?: { name: string } | null;
    onSaved: () => void;
  }) => (
    <div>
      <span>{mode ? `正在编辑 ${mode.name}` : "正在创建替身模式"}</span>
      <button type="button" onClick={onSaved}>
        保存替身模式
      </button>
    </div>
  ),
}));

vi.mock("./lark-substitute-task-list-page", () => ({
  LarkSubstituteTaskListPage: ({ mode }: { mode: LarkSubstituteMode | null }) => (
    <div>{mode ? `${mode.name}任务列表页面` : "未选择替身"}</div>
  ),
}));

vi.mock("./lark-user-identity-panel", () => ({
  LarkUserIdentityPanel: ({ onAdd }: { onAdd: () => void }) => (
    <button type="button" onClick={onAdd}>
      添加个人账号
    </button>
  ),
}));
vi.mock("./lark-user-identity-pages", () => ({
  LarkUserAccountAddPage: ({ onDone }: { onDone: () => void }) => (
    <button type="button" onClick={onDone}>
      完成个人账号登录
    </button>
  ),
  LarkUserTasksPage: ({ mode }: { mode: LarkUserMode | null }) => (
    <div>{mode?.name}用户身份任务列表</div>
  ),
}));
vi.mock("./lark-unified-substitute-editor", () => ({
  LarkUnifiedSubstituteEditor: ({
    selection,
    onSaved,
    onChatDirectoryChange,
  }: {
    selection?: { mode: { name: string } } | null;
    onSaved: () => void;
    onChatDirectoryChange?: (onBack: (() => void) | null) => void;
  }) => {
    const open = React.useCallback(
      () => onChatDirectoryChange?.(() => onChatDirectoryChange?.(null)),
      [onChatDirectoryChange],
    );
    return (
      <div>
        <span>{selection ? `正在编辑 ${selection.mode.name}` : "正在创建替身模式"}</span>
        <button type="button" onClick={onSaved}>
          保存替身模式
        </button>
        <button type="button" onClick={open}>
          读取个人会话列表
        </button>
      </div>
    );
  },
}));

vi.mock("./lark-group-message-processor-section", () => ({
  LarkGroupMessageProcessorSection: ({
    onCreate,
    onEdit,
    onOpenTasks,
  }: {
    onCreate: () => void;
    onEdit: (processor: LarkGroupMessageProcessor) => void;
    onOpenTasks: (processor: LarkGroupMessageProcessor) => void;
  }) => {
    const processor = React.useMemo<LarkGroupMessageProcessor>(
      () => ({
        id: "group-processor-1",
        name: "研发群自动答疑",
        enabled: true,
        botId: "bot-1",
        realtime: { enabled: true, delaySeconds: 60 },
        scan: { enabled: true, intervalMinutes: 30, lookbackMinutes: 60, excludeRecentMinutes: 10 },
        context: { previousMessageCount: 10, followingMessageCount: 10 },
        replyPrompt: "回答问题",
        autoArchiveAgent: true,
        target: makeBot().target,
        createdAt: "2026-10-13T00:00:00.000Z",
        updatedAt: "2026-10-13T00:00:00.000Z",
      }),
      [],
    );
    const handleEdit = React.useCallback(() => onEdit(processor), [onEdit, processor]);
    const handleOpenTasks = React.useCallback(
      () => onOpenTasks(processor),
      [onOpenTasks, processor],
    );
    return (
      <div>
        <button type="button" onClick={onCreate}>
          创建群消息处理器
        </button>
        <button type="button" onClick={handleEdit}>
          编辑群消息处理器
        </button>
        <button type="button" onClick={handleOpenTasks}>
          群消息处理器任务
        </button>
      </div>
    );
  },
  LarkGroupMessageProcessorEditor: ({
    processor,
    onSaved,
  }: {
    processor?: { name: string } | null;
    onSaved: () => void;
  }) => (
    <div>
      <span>{processor ? `正在编辑 ${processor.name}` : "正在创建群消息处理器"}</span>
      <button type="button" onClick={onSaved}>
        保存群消息处理器
      </button>
    </div>
  ),
}));

vi.mock("./lark-group-message-processor-task-list-page", () => ({
  LarkGroupMessageProcessorTaskListPage: ({
    processor,
  }: {
    processor: LarkGroupMessageProcessor;
  }) => <div>{`${processor.name}群消息任务列表`}</div>,
}));

vi.mock("./lark-group-message-processor-editor", () => ({
  LarkGroupMessageProcessorEditor: ({
    processor,
    onSaved,
  }: {
    processor?: { name: string } | null;
    onSaved: () => void;
  }) => (
    <div>
      <span>{processor ? `正在编辑 ${processor.name}` : "正在创建群消息处理器"}</span>
      <button type="button" onClick={onSaved}>
        保存群消息处理器
      </button>
    </div>
  ),
}));

function makeBot(overrides: Partial<LarkChannelBotStatus> = {}): LarkChannelBotStatus {
  return {
    id: "bot-1",
    name: "Settlement bot",
    enabled: false,
    connectionStatus: "disabled",
    error: null,
    appId: "cli_settle",
    hasAppSecret: true,
    hasEncryptKey: false,
    hasVerificationToken: false,
    domain: "feishu",
    substitute: {
      enabled: false,
      openId: null,
      name: null,
    },
    target: {
      kind: "assistant",
      assistantId: "assistant-1",
      provider: "claude",
      model: "sonnet",
      modeId: "accept-edits",
      thinkingOptionId: "high",
      cwd: "/repo/app",
      workspaceId: null,
    },
    bot: null,
    pendingPairings: [],
    authorizedUsers: [],
    ...overrides,
  };
}

function makeStatus(
  bots: LarkChannelBotStatus[],
  activeBotId: string | null = bots[0]?.id ?? null,
): LarkChannelStatus {
  const active = bots.find((bot) => bot.id === activeBotId) ?? bots[0] ?? makeBot();
  return {
    enabled: active.enabled,
    connectionStatus: active.connectionStatus,
    error: active.error,
    appId: active.appId,
    hasAppSecret: active.hasAppSecret,
    hasEncryptKey: active.hasEncryptKey,
    hasVerificationToken: active.hasVerificationToken,
    domain: active.domain,
    target: active.target,
    substitute: active.substitute,
    bot: active.bot,
    pendingPairings: active.pendingPairings,
    authorizedUsers: active.authorizedUsers,
    activeBotId,
    bots,
  };
}

describe("LarkChannelSection", () => {
  test("starts the automatic Feishu bot application flow", async () => {
    channelState.current.status = makeStatus([]);
    channelState.current.applyBot.mockResolvedValue({
      id: "application-1",
      status: "starting",
    });

    render(<LarkChannelSection serverId="server-1" />);
    fireEvent.click(screen.getByRole("button", { name: "申请飞书机器人" }));

    await waitFor(() => {
      expect(channelState.current.applyBot).toHaveBeenCalledWith();
    });
  });

  test("shows the permissions and callback allowlist submitted with the application", () => {
    channelState.current.status = makeStatus([]);
    channelState.current.application = {
      id: "application-1",
      status: "waiting_for_scan",
      qrUrl: null,
      expiresAt: null,
      message: "请扫码确认",
      error: null,
      botId: null,
      appId: null,
      domain: null,
      requirements: {
        tenantScopes: ["im:message:readonly", "im:message:send_as_bot"],
        userScopes: ["offline_access"],
        events: ["im.message.receive_v1"],
        callbacks: ["card.action.trigger"],
      },
    };

    render(<LarkChannelSection serverId="server-1" />);

    expect(screen.getByText(/机器人权限 2 项、用户权限 1 项/)).toBeTruthy();
    expect(
      screen.getByText("事件与回调白名单：im.message.receive_v1、card.action.trigger"),
    ).toBeTruthy();
  });

  afterEach(() => {
    cleanup();
    openConsole.mockReset();
    channelState.current.status = null;
    channelState.current.application = null;
    channelState.current.configure.mockReset();
    channelState.current.deleteBot.mockReset();
    channelState.current.applyBot.mockReset();
    channelState.current.refreshApplication.mockReset();
    channelState.current.clearApplication.mockReset();
    channelState.current.testConnection.mockReset();
    channelState.current.setEnabled.mockReset();
    channelState.current.approvePairing.mockReset();
    channelState.current.rejectPairing.mockReset();
    channelState.current.revokeUser.mockReset();
    channelState.current.resolveDirectoryUsers.mockReset();
    channelState.current.resolveDirectoryUser.mockReset();
    channelState.current.resolveDirectoryChats.mockReset();
    channelState.current.scanDirectoryPrivateUsers.mockReset();
    channelState.current.scanDirectoryGroupUsers.mockReset();
    channelState.current.addDirectoryPrivateUser.mockReset();
    channelState.current.clearDirectoryFirstMessages.mockReset();
    channelState.current.createDirectoryUser.mockReset();
    channelState.current.deleteDirectoryUsers.mockReset();
    channelState.current.updateDirectoryUser.mockReset();
    projectRuntime.createDirectorylessProject.mockReset();
    projectRuntime.removeProject.mockReset();
    projectRuntime.registerProjectDescriptor.mockReset();
    projectRuntime.upsertProject.mockReset();
    projectRuntime.removeProjectFromStore.mockReset();
    projectRuntime.setHasHydratedWorkspaces.mockReset();
    projectRuntime.listLarkAnswerEvaluations.mockReset();
    projectRuntime.listLarkAnswerEvaluations.mockResolvedValue({ evaluations: [], error: null });
  });

  test("keeps evaluation records on a dedicated secondary page with overview navigation", async () => {
    channelState.current.status = makeStatus([makeBot()]);
    const evaluations: LarkAnswerEvaluationRecord[] = Array.from({ length: 11 }, (_, index) => ({
      agentId: `evaluation-agent-${index}`,
      sessionId: "session",
      invocationId: "invocation",
      turnId: `turn-${index}`,
      source: { botId: "bot-1", appId: "cli_settle", chatId: "oc_feedback", messageId: "message" },
      delivery: { messageId: "answer", cardId: "card", threadId: null },
      carrierId: `carrier-${index}`,
      policySnapshot: {},
      rating: index === 0 ? "positive" : null,
      reason: index === 0 ? "准确解决问题" : null,
      comment: index === 0 ? "回复很及时" : null,
      operatorId: null,
      revision: 1,
      updatedAt: 1_796_780_000_000,
    }));
    projectRuntime.listLarkAnswerEvaluations.mockResolvedValue({ evaluations, error: null });
    const navigation = vi.fn();
    render(<LarkChannelSection serverId="server-1" onDetailNavigationChange={navigation} />);

    await waitFor(() => expect(projectRuntime.listLarkAnswerEvaluations).toHaveBeenCalled());
    expect(screen.queryByText(/evaluation-agent-0/)).toBeNull();
    expect(screen.queryByText(/准确解决问题/)).toBeNull();
    fireEvent.click(screen.getByTestId("host-page-lark-evaluations-open"));
    await waitFor(() => expect(screen.getByText(/evaluation-agent-0/)).toBeTruthy());
    expect(screen.getByTestId("host-page-channels-answer-evaluations")).toBeTruthy();
    expect(screen.queryByTestId("host-page-channels")).toBeNull();
    expect(screen.getByText(/准确解决问题/)).toBeTruthy();
    expect(screen.getByText(/回复很及时/)).toBeTruthy();
    expect(navigation).toHaveBeenLastCalledWith({
      title: "飞书回答评价",
      onBack: expect.any(Function),
    });
    const detail = navigation.mock.lastCall?.[0];
    act(() => detail.onBack());
    expect(screen.getByTestId("host-page-channels")).toBeTruthy();
    expect(screen.queryByText(/evaluation-agent-0/)).toBeNull();
    expect(navigation).toHaveBeenLastCalledWith(null);
    fireEvent.click(screen.getByTestId("host-page-lark-evaluations-open"));
    await waitFor(() => expect(screen.getByText(/evaluation-agent-10/)).toBeTruthy());
  });

  test("opens the management console for the selected bot without editing it", async () => {
    channelState.current.status = makeStatus([
      makeBot(),
      makeBot({ id: "bot-2", appId: "cli_ops", domain: "lark" }),
    ]);
    render(<LarkChannelSection serverId="server-1" />);
    const buttons = screen.getAllByRole("button", { name: "后台管理" });
    fireEvent.click(buttons[0]);
    await waitFor(() =>
      expect(openConsole).toHaveBeenCalledWith("https://open.feishu.cn/app/cli_settle"),
    );
    fireEvent.click(buttons[1]);
    await waitFor(() =>
      expect(openConsole).toHaveBeenCalledWith("https://open.larksuite.com/app/cli_ops"),
    );
    expect(channelState.current.configure).not.toHaveBeenCalled();
    expect(screen.queryByText("机器人配置")).toBeNull();
  });

  test("disables the console without an App ID and displays opening failures for retry", async () => {
    channelState.current.status = makeStatus([makeBot({ appId: null }), makeBot({ id: "bot-2" })]);
    openConsole.mockRejectedValueOnce(new Error("浏览器启动失败"));
    render(<LarkChannelSection serverId="server-1" />);
    const buttons = screen.getAllByRole("button", { name: "后台管理" });
    expect((buttons[0] as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("未配置 App ID").textContent).toBe("未配置 App ID");
    fireEvent.click(buttons[1]);
    await waitFor(() =>
      expect(screen.getByText(/浏览器启动失败/).textContent).toBe("打开后台失败：浏览器启动失败"),
    );
    fireEvent.click(buttons[1]);
    await waitFor(() => {
      expect(openConsole).toHaveBeenCalledTimes(2);
      expect(screen.queryByText(/浏览器启动失败/)).toBeNull();
    });
  });

  test("shows multiple configured Lark bots and loads the selected bot", async () => {
    channelState.current.status = makeStatus([
      makeBot({
        bot: {
          name: "袁昌旺的paseo_mac",
        },
      }),
      makeBot({ id: "bot-2", name: "Ops bot", appId: "cli_ops" }),
    ]);
    const onDetailNavigationChange = vi.fn();

    render(
      <LarkChannelSection
        serverId="server-1"
        onDetailNavigationChange={onDetailNavigationChange}
      />,
    );

    expect(screen.getAllByText("袁昌旺的paseo_mac").length).toBeGreaterThan(0);
    expect(screen.getByText(/本地备注：Settlement bot/)).toBeTruthy();
    expect(screen.getByText("Ops bot", { selector: "div" })).toBeTruthy();
    expect(screen.getByTestId("host-page-lark-bot-edit-bot-1").getAttribute("data-variant")).toBe(
      "outline",
    );
    expect(screen.getByTestId("host-page-lark-bot-edit-bot-2").getAttribute("data-variant")).toBe(
      "outline",
    );

    fireEvent.click(screen.getByTestId("host-page-lark-bot-edit-bot-1"));
    expect(screen.getByText("编辑飞书机器人")).toBeTruthy();
    expect(screen.getByText(/下方连接、模型与项目配置只对这个飞书机器人生效/)).toBeTruthy();
    expect(screen.getByDisplayValue("cli_settle")).toBeTruthy();

    const detailNavigation = onDetailNavigationChange.mock.calls
      .map(([navigation]) => navigation)
      .find((navigation) => navigation?.title === "编辑飞书机器人");
    expect(detailNavigation).toBeTruthy();
    act(() => detailNavigation?.onBack());
    fireEvent.click(screen.getByTestId("host-page-lark-bot-edit-bot-2"));

    await waitFor(() => expect(screen.getByDisplayValue("cli_ops")).toBeTruthy());
  });

  test("shows legacy single-bot status as a bot list item", async () => {
    channelState.current.status = {
      ...makeStatus([], null),
      enabled: true,
      connectionStatus: "connected",
      appId: "cli_legacy",
      hasAppSecret: true,
      target: {
        kind: "assistant",
        assistantId: "assistant-1",
        provider: "claude",
        model: "sonnet",
        cwd: "/repo/app",
        workspaceId: null,
      },
      bots: [],
      activeBotId: null,
    };

    render(<LarkChannelSection serverId="server-1" />);

    expect(screen.getByText("飞书机器人列表（1）")).toBeTruthy();
    expect(screen.getAllByText(/cli_legacy/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByTestId("host-page-lark-bot-edit-__legacy_lark_bot__"));
    expect(screen.getByDisplayValue("cli_legacy")).toBeTruthy();
  });

  test("adds and deletes Lark bots through channel mutations", async () => {
    const existingBot = makeBot();
    const newBot = makeBot({ id: "bot-2", name: "New bot", appId: "cli_new" });
    channelState.current.status = makeStatus([existingBot]);
    channelState.current.configure.mockResolvedValue(makeStatus([existingBot, newBot], newBot.id));
    channelState.current.deleteBot.mockResolvedValue(makeStatus([], null));

    render(<LarkChannelSection serverId="server-1" />);

    fireEvent.click(screen.getByRole("button", { name: "添加" }));
    fireEvent.change(screen.getByLabelText("机器人名称"), { target: { value: "New bot" } });
    fireEvent.change(screen.getByLabelText("应用 ID"), { target: { value: "cli_new" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(channelState.current.configure).toHaveBeenCalledWith(
        expect.objectContaining({
          createNew: true,
          name: "New bot",
          appId: "cli_new",
          substitute: { enabled: false, openId: null, name: null },
        }),
      ),
    );

    cleanup();
    channelState.current.status = makeStatus([existingBot]);
    render(<LarkChannelSection serverId="server-1" />);

    fireEvent.click(screen.getByTestId("host-page-lark-bot-edit-bot-1"));
    fireEvent.click(screen.getByRole("button", { name: "删除机器人" }));
    await waitFor(() => expect(channelState.current.deleteBot).toHaveBeenCalledWith("bot-1"));
  });

  test("loads custom actions, blocks invalid links, and saves the edited list", async () => {
    const actions = [
      { id: "docs", type: "link" as const, label: "业务文档", url: "https://example.com/docs" },
    ];
    const bot = makeBot({ answerCardActions: actions });
    channelState.current.status = makeStatus([bot]);
    channelState.current.configure.mockResolvedValue(makeStatus([bot]));
    render(<LarkChannelSection serverId="server-1" />);
    fireEvent.click(screen.getByTestId("host-page-lark-bot-edit-bot-1"));
    expect(screen.getByDisplayValue("业务文档")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("按钮 1 名称"), { target: { value: "查看文档" } });
    fireEvent.change(screen.getByLabelText("按钮 1 链接"), {
      target: { value: "javascript:alert(1)" },
    });
    expect((screen.getByRole("button", { name: "保存" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("按钮 1 链接"), {
      target: { value: "https://example.com/updated" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(channelState.current.configure).toHaveBeenCalledWith(
        expect.objectContaining({
          botId: bot.id,
          answerCardActions: [
            { id: "docs", type: "link", label: "查看文档", url: "https://example.com/updated" },
          ],
        }),
      ),
    );
  });

  test.each([undefined, "thread", "direct", "quote"] as const)(
    "edits bot reply mode %s and saves the selection",
    async (replyMode) => {
      const bot = makeBot({ replyMode });
      channelState.current.status = makeStatus([bot]);
      channelState.current.configure.mockResolvedValue(makeStatus([bot]));
      render(<LarkChannelSection serverId="server-1" />);
      fireEvent.click(screen.getByTestId("host-page-lark-bot-edit-bot-1"));
      const select = screen.getByRole("combobox", { name: "回复方式" });
      expect(select).toHaveProperty("value", replyMode ?? "thread");
      const options = Array.from((select as HTMLSelectElement).options).filter(
        (option) => option.value,
      );
      expect(options.map((option) => [option.value, option.text])).toEqual([
        ["thread", "话题回复"],
        ["direct", "直接回复"],
        ["quote", "引用回复"],
      ]);
      const nextModes = { thread: "direct", direct: "quote", quote: "thread" } as const;
      const next = nextModes[replyMode ?? "direct"];
      fireEvent.change(select, { target: { value: next } });
      fireEvent.click(screen.getByRole("button", { name: "保存" }));
      await waitFor(() =>
        expect(channelState.current.configure).toHaveBeenCalledWith(
          expect.objectContaining({
            botId: bot.id,
            replyMode: next,
          }),
        ),
      );
    },
  );

  test.each([undefined, false, true])(
    "edits direct bot evaluation preference %s independently",
    async (enabled) => {
      const bot = makeBot({ answerEvaluationEnabled: enabled });
      channelState.current.status = makeStatus([bot]);
      channelState.current.configure.mockResolvedValue(makeStatus([bot]));
      render(<LarkChannelSection serverId="server-1" />);
      fireEvent.click(screen.getByTestId("host-page-lark-bot-edit-bot-1"));
      const toggle = screen.getByLabelText("发送评价按钮") as HTMLInputElement;
      expect(toggle.checked).toBe(enabled === true);
      expect(screen.getByText(/仅控制直接 @ 机器人的回答/)).toBeTruthy();
      fireEvent.click(toggle);
      fireEvent.click(screen.getByRole("button", { name: "保存" }));
      await waitFor(() =>
        expect(channelState.current.configure).toHaveBeenCalledWith(
          expect.objectContaining({ botId: bot.id, answerEvaluationEnabled: enabled !== true }),
        ),
      );
    },
  );

  test.each([undefined, false, true])(
    "restores and saves progress messages preference %s",
    async (enabled) => {
      const bot = makeBot({ progressMessagesEnabled: enabled });
      channelState.current.status = makeStatus([bot]);
      channelState.current.configure.mockResolvedValue(makeStatus([bot]));
      render(<LarkChannelSection serverId="server-1" />);
      fireEvent.click(screen.getByTestId("host-page-lark-bot-edit-bot-1"));
      const toggle = screen.getByLabelText("发送过程/思考信息") as HTMLInputElement;
      expect(toggle.checked).toBe(enabled === true);
      fireEvent.click(toggle);
      fireEvent.click(screen.getByRole("button", { name: "保存" }));
      await waitFor(() =>
        expect(channelState.current.configure).toHaveBeenCalledWith(
          expect.objectContaining({ botId: bot.id, progressMessagesEnabled: enabled !== true }),
        ),
      );
    },
  );

  test("new bots default progress off after selecting a bot with progress enabled", async () => {
    channelState.current.status = makeStatus([makeBot({ progressMessagesEnabled: true })]);
    render(<LarkChannelSection serverId="server-1" />);
    fireEvent.click(screen.getByRole("button", { name: "添加" }));
    expect((screen.getByLabelText("发送过程/思考信息") as HTMLInputElement).checked).toBe(false);
  });

  test("edits bot archive and delete timing with exclusive actions", async () => {
    const bot = makeBot({ autoArchiveAgent: true, autoDeleteAgent: false, autoArchiveDays: 3 });
    channelState.current.status = makeStatus([bot]);
    channelState.current.configure.mockResolvedValue(makeStatus([bot]));
    render(<LarkChannelSection serverId="server-1" />);
    fireEvent.click(screen.getByTestId("host-page-lark-bot-edit-bot-1"));
    expect(screen.getByLabelText("归档 / 删除时间（天）")).toHaveProperty("value", "3");
    fireEvent.click(screen.getByLabelText("自动删除"));
    fireEvent.change(screen.getByLabelText("归档 / 删除时间（天）"), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(channelState.current.configure).toHaveBeenCalledWith(
        expect.objectContaining({
          botId: bot.id,
          autoArchiveAgent: false,
          autoDeleteAgent: true,
          autoArchiveDays: 0,
        }),
      ),
    );
  });

  test.each([undefined, false, true])("edits bot sender mention preference %s", async (enabled) => {
    const bot = makeBot({ replyMentionSender: enabled });
    channelState.current.status = makeStatus([bot]);
    channelState.current.configure.mockResolvedValue(makeStatus([bot]));
    render(<LarkChannelSection serverId="server-1" />);
    fireEvent.click(screen.getByTestId("host-page-lark-bot-edit-bot-1"));
    const toggle = screen.getByLabelText("回答时 @ 消息发送方") as HTMLInputElement;
    expect(toggle.checked).toBe(enabled !== false);
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(channelState.current.configure).toHaveBeenCalledWith(
        expect.objectContaining({ botId: bot.id, replyMentionSender: enabled === false }),
      ),
    );
  });

  test("creates and binds a same-name Project when adding a Lark bot", async () => {
    const existingBot = makeBot();
    const newBot = makeBot({
      id: "bot-2",
      name: "财务机器人",
      appId: "cli_finance",
      target: {
        ...existingBot.target,
        cwd: "/Users/test/.paseo/projects/prj_finance",
      },
    });
    channelState.current.status = makeStatus([existingBot]);
    projectRuntime.createDirectorylessProject.mockResolvedValue({
      project: {
        projectId: "prj_finance",
        projectKey: "prj_finance",
        projectDisplayName: "财务机器人",
        projectCustomName: null,
        projectRootPath: "/Users/test/.paseo/projects/prj_finance",
        projectSourceDirectory: "/Users/test/.paseo/projects/prj_finance",
        projectDirectoryless: true,
        projectKind: "directory",
      },
      error: null,
    });
    channelState.current.configure.mockResolvedValue(makeStatus([existingBot, newBot], newBot.id));

    render(<LarkChannelSection serverId="server-1" />);

    fireEvent.click(screen.getByRole("button", { name: "添加" }));
    fireEvent.change(screen.getByLabelText("机器人名称"), {
      target: { value: "财务机器人" },
    });
    fireEvent.change(screen.getByLabelText("应用 ID"), {
      target: { value: "cli_finance" },
    });
    fireEvent.change(screen.getByLabelText("项目配置方式"), {
      target: { value: "create" },
    });

    expect((screen.getByPlaceholderText("新项目名称") as HTMLInputElement).value).toBe(
      "财务机器人",
    );
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(projectRuntime.createDirectorylessProject).toHaveBeenCalledWith({
        name: "财务机器人",
      }),
    );
    expect(projectRuntime.registerProjectDescriptor).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "prj_finance" }),
    );
    expect(channelState.current.configure).toHaveBeenCalledWith(
      expect.objectContaining({
        createNew: true,
        name: "财务机器人",
        target: expect.objectContaining({
          cwd: "/Users/test/.paseo/projects/prj_finance",
          projectId: "prj_finance",
        }),
      }),
    );
  });

  test("saves the selected thinking and safety modes", async () => {
    const bot = makeBot();
    channelState.current.status = makeStatus([bot]);
    channelState.current.configure.mockResolvedValue(makeStatus([bot]));

    render(<LarkChannelSection serverId="server-1" />);

    fireEvent.click(screen.getByTestId("host-page-lark-bot-edit-bot-1"));
    expect((screen.getByLabelText("安全模式") as HTMLSelectElement).value).toBe("accept-edits");

    fireEvent.click(screen.getByTestId("model-config-edit-0"));
    expect((screen.getByLabelText("智能等级") as HTMLSelectElement).value).toBe("high");
    fireEvent.change(screen.getByLabelText("智能等级"), { target: { value: "low" } });
    fireEvent.click(screen.getByTestId("model-config-save"));
    fireEvent.change(screen.getByLabelText("安全模式"), { target: { value: "ask" } });

    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(channelState.current.configure).toHaveBeenCalledWith(
        expect.objectContaining({
          target: expect.objectContaining({
            modeId: "ask",
            models: [
              expect.objectContaining({
                provider: "claude",
                model: "sonnet",
                thinkingOptionId: "low",
              }),
            ],
          }),
        }),
      ),
    );
  });

  test("opens independent create and edit pages for substitute modes", async () => {
    channelState.current.status = makeStatus([makeBot()]);
    render(<LarkChannelSection serverId="server-1" />);

    fireEvent.click(screen.getByRole("button", { name: "创建替身模式" }));
    expect(await screen.findByText("正在创建替身模式")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "保存替身模式" }));

    fireEvent.click(screen.getByRole("button", { name: "编辑替身模式" }));
    expect(await screen.findByText("正在编辑 工作替身")).toBeTruthy();
  });

  test("opens the command editor as a secondary page and returns on save or header back", () => {
    channelState.current.status = makeStatus([makeBot()]);
    const navigation = vi.fn();
    render(<LarkChannelSection serverId="server-1" onDetailNavigationChange={navigation} />);
    fireEvent.click(screen.getByRole("button", { name: "新增指令任务" }));
    expect(screen.queryByTestId("host-page-channels")).toBeNull();
    expect(navigation).toHaveBeenLastCalledWith({
      title: "新增指令任务",
      onBack: expect.any(Function),
    });
    fireEvent.click(screen.getByRole("button", { name: "保存指令任务" }));
    expect(screen.getByTestId("host-page-channels")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "新增指令任务" }));
    act(() => navigation.mock.lastCall?.[0].onBack());
    expect(screen.getByTestId("host-page-channels")).toBeTruthy();
    expect(channelState.current.configure).not.toHaveBeenCalled();
  });

  test("opens personal login as a secondary page and returns through the header or completion", async () => {
    channelState.current.status = makeStatus([makeBot()]);
    const navigation = vi.fn();
    render(<LarkChannelSection serverId="server-1" onDetailNavigationChange={navigation} />);
    expect(screen.queryByRole("button", { name: "完成个人账号登录" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "添加个人账号" }));
    expect(screen.getByTestId("host-page-channels-personal-account-add")).toBeTruthy();
    expect(screen.queryByTestId("host-page-channels")).toBeNull();
    expect(navigation).toHaveBeenLastCalledWith({
      title: "添加个人账号",
      onBack: expect.any(Function),
    });
    act(() => navigation.mock.lastCall?.[0].onBack());
    expect(screen.getByTestId("host-page-channels")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "添加个人账号" }));
    fireEvent.click(screen.getByRole("button", { name: "完成个人账号登录" }));
    expect(screen.getByTestId("host-page-channels")).toBeTruthy();
    expect(navigation).toHaveBeenLastCalledWith(null);
    expect(channelState.current.configure).not.toHaveBeenCalled();
  });

  test("personal chat directory header goes back to the same substitute editor before the list", async () => {
    channelState.current.status = makeStatus([makeBot()]);
    const navigation = vi.fn();
    render(<LarkChannelSection serverId="server-1" onDetailNavigationChange={navigation} />);
    fireEvent.click(screen.getByRole("button", { name: "编辑用户身份替身" }));
    fireEvent.click(screen.getByRole("button", { name: "读取个人会话列表" }));
    expect(navigation).toHaveBeenLastCalledWith({
      title: "个人会话列表",
      onBack: expect.any(Function),
    });
    expect(screen.queryByText("编辑替身模式")).toBeNull();
    act(() => navigation.mock.lastCall?.[0].onBack());
    expect(screen.getByText("正在编辑 个人工作替身")).toBeTruthy();
    expect(navigation).toHaveBeenLastCalledWith({
      title: "编辑替身模式",
      onBack: expect.any(Function),
    });
    act(() => navigation.mock.lastCall?.[0].onBack());
    expect(screen.getByTestId("host-page-channels")).toBeTruthy();
  });

  test("uses the shared edit page and user task page for personal modes", async () => {
    channelState.current.status = makeStatus([makeBot()]);
    const navigation = vi.fn();
    render(<LarkChannelSection serverId="server-1" onDetailNavigationChange={navigation} />);
    fireEvent.click(screen.getByRole("button", { name: "编辑用户身份替身" }));
    expect(screen.getByTestId("host-page-channels-substitute-edit")).toBeTruthy();
    expect(screen.getByText("正在编辑 个人工作替身")).toBeTruthy();
    expect(navigation).toHaveBeenLastCalledWith({
      title: "编辑替身模式",
      onBack: expect.any(Function),
    });
    fireEvent.click(screen.getByRole("button", { name: "保存替身模式" }));
    fireEvent.click(screen.getByRole("button", { name: "用户替身任务" }));
    expect(screen.getByTestId("host-page-channels-user-substitute-tasks")).toBeTruthy();
    expect(screen.getByText("个人工作替身用户身份任务列表")).toBeTruthy();
    expect(navigation).toHaveBeenLastCalledWith({
      title: "替身任务",
      onBack: expect.any(Function),
    });
    act(() => navigation.mock.lastCall?.[0].onBack());
    expect(screen.getByTestId("host-page-channels")).toBeTruthy();
  });

  test("opens the substitute task list as an independent page", async () => {
    channelState.current.status = makeStatus([makeBot()]);
    render(<LarkChannelSection serverId="server-1" />);

    fireEvent.click(screen.getByRole("button", { name: "工作替身任务" }));

    expect(await screen.findByText("工作替身任务列表页面")).toBeTruthy();
    expect(screen.getByText("工作替身 · 任务列表")).toBeTruthy();
  });

  test("shows authorized users and groups with friendly directory identities", async () => {
    const bot = makeBot({
      authorizedUsers: [
        {
          id: "authorized-1",
          openId: "ou_alice",
          unionId: null,
          chatId: "oc_settlement",
          displayName: "Alice",
          authorizedAt: "2026-08-29T00:00:00.000Z",
        },
      ],
    });
    channelState.current.status = {
      ...makeStatus([bot]),
      directory: {
        users: [
          {
            appId: "cli_settle",
            email: "alice@example.com",
            openId: "ou_alice",
            displayName: "张三",
            updatedAt: "2026-08-29T00:00:00.000Z",
          },
        ],
        chats: [
          {
            appId: "cli_settle",
            groupId: "group_settlement",
            chatId: "oc_settlement",
            name: "结算研发群",
            updatedAt: "2026-08-29T00:00:00.000Z",
          },
        ],
      },
    };

    render(<LarkChannelSection serverId="server-1" />);

    fireEvent.click(screen.getByTestId("host-page-lark-bot-edit-bot-1"));
    expect(await screen.findByText("张三（alice@example.com，ou_alice）")).toBeTruthy();
    expect(screen.getByText("结算研发群（oc_settlement）")).toBeTruthy();
  });

  test("automatically resolves incomplete authorized chat identities", async () => {
    const bot = makeBot({
      authorizedUsers: [
        {
          id: "authorized-1",
          openId: "ou_alice",
          unionId: null,
          chatId: "oc_settlement",
          displayName: "Alice",
          authorizedAt: "2026-08-29T00:00:00.000Z",
        },
      ],
    });
    channelState.current.status = makeStatus([bot]);
    channelState.current.resolveDirectoryChats.mockResolvedValue([]);

    render(<LarkChannelSection serverId="server-1" />);

    fireEvent.click(screen.getByTestId("host-page-lark-bot-edit-bot-1"));
    await waitFor(() => {
      expect(channelState.current.resolveDirectoryChats).toHaveBeenCalledWith(
        "cli_settle",
        "oc_settlement",
      );
    });
  });

  test("shows pending pairing users and groups with complete directory identities", async () => {
    const bot = makeBot({
      pendingPairings: [
        {
          code: "pair-123",
          openId: "ou_alice",
          unionId: null,
          chatId: "oc_settlement",
          displayName: "Alice",
          createdAt: "2026-08-29T00:00:00.000Z",
          expiresAt: "2026-08-29T00:10:00.000Z",
        },
      ],
    });
    channelState.current.status = {
      ...makeStatus([bot]),
      directory: {
        users: [
          {
            appId: "cli_settle",
            email: "alice@example.com",
            openId: "ou_alice",
            displayName: "张三",
            updatedAt: "2026-08-29T00:00:00.000Z",
          },
        ],
        chats: [
          {
            appId: "cli_settle",
            groupId: "group_settlement",
            chatId: "oc_settlement",
            name: "结算研发群",
            updatedAt: "2026-08-29T00:00:00.000Z",
          },
        ],
      },
    };

    render(<LarkChannelSection serverId="server-1" />);

    fireEvent.click(screen.getByTestId("host-page-lark-bot-edit-bot-1"));
    expect(await screen.findByText("张三（alice@example.com，ou_alice）")).toBeTruthy();
    expect(screen.getByText("结算研发群（oc_settlement） · 配对码 pair-123")).toBeTruthy();
  });

  test("selects a team as the Lark bot target", async () => {
    const bot = makeBot();
    const teamBot = makeBot({
      target: {
        kind: "team",
        teamId: "team-1",
        provider: "claude",
        model: "sonnet",
        modeId: "accept-edits",
        thinkingOptionId: "high",
        cwd: "/repo/app",
        workspaceId: null,
      },
    });
    channelState.current.status = makeStatus([bot]);
    channelState.current.configure.mockResolvedValue(makeStatus([teamBot]));

    render(<LarkChannelSection serverId="server-1" />);

    fireEvent.click(screen.getByTestId("host-page-lark-bot-edit-bot-1"));
    expect((screen.getByLabelText("助手或团队") as HTMLSelectElement).value).toBe(
      "assistant:assistant-1",
    );
    fireEvent.change(screen.getByLabelText("助手或团队"), {
      target: { value: "team:team-1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(channelState.current.configure).toHaveBeenCalledWith(
        expect.objectContaining({
          target: expect.objectContaining({
            kind: "team",
            teamId: "team-1",
          }),
        }),
      ),
    );
  });

  test("shows reminder tasks directly on the channel overview", () => {
    channelState.current.status = makeStatus([makeBot()]);
    const onDetailNavigationChange = vi.fn();

    render(
      <LarkChannelSection
        serverId="server-1"
        onDetailNavigationChange={onDetailNavigationChange}
      />,
    );

    expect(screen.getByTestId("host-page-channels")).toBeTruthy();
    expect(screen.getByTestId("host-page-lark-reminders-section")).toBeTruthy();
    expect(screen.getByRole("button", { name: "创建定时任务" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "编辑定时任务" })).toBeTruthy();
    expect(onDetailNavigationChange).toHaveBeenCalledWith(null);
  });

  test("shows the actual voice summary section in the existing Lark overview", async () => {
    channelState.current.status = makeStatus([makeBot()]);
    render(<LarkChannelSection serverId="server-1" />);
    expect(screen.getByRole("heading", { name: "Voice summary jobs" })).toBeTruthy();
    await waitFor(() => expect(projectRuntime.listLarkVoiceSummaries).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText("No manageable voice jobs")).toBeTruthy());
    expect(projectRuntime.on).toHaveBeenCalledWith(
      "channel.lark.voice_summary.changed",
      expect.any(Function),
    );
  });

  test("opens group message processor creation, editing, and task pages", () => {
    channelState.current.status = makeStatus([makeBot()]);

    render(<LarkChannelSection serverId="server-1" />);

    fireEvent.click(screen.getByRole("button", { name: "创建群消息处理器" }));
    expect(screen.getByTestId("host-page-channels-group-processor-create")).toBeTruthy();
    expect(screen.getByText("正在创建群消息处理器")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "保存群消息处理器" }));
    fireEvent.click(screen.getByRole("button", { name: "编辑群消息处理器" }));
    expect(screen.getByTestId("host-page-channels-group-processor-edit")).toBeTruthy();
    expect(screen.getByText("正在编辑 研发群自动答疑")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "保存群消息处理器" }));
    fireEvent.click(screen.getByRole("button", { name: "群消息处理器任务" }));
    expect(screen.getByTestId("host-page-channels-group-processor-tasks")).toBeTruthy();
    expect(screen.getByText("研发群自动答疑群消息任务列表")).toBeTruthy();
  });

  test("searches contacts and opens a dedicated page to supplement identity fields", async () => {
    const contact = {
      appId: "cli_settle",
      email: null,
      openId: "ou_alice",
      displayName: null,
      firstMessageContent: "请帮忙确认结算订单",
      firstMessageAt: "2026-09-06T01:00:00.000Z",
      updatedAt: "2026-09-06T01:00:00.000Z",
    };
    channelState.current.status = {
      ...makeStatus([makeBot()]),
      directory: { users: [contact], chats: [] },
    };
    channelState.current.updateDirectoryUser.mockResolvedValue({
      ...contact,
      displayName: "张三",
      email: "alice@example.com",
    });
    const onDetailNavigationChange = vi.fn();

    render(
      <LarkChannelSection
        serverId="server-1"
        onDetailNavigationChange={onDetailNavigationChange}
      />,
    );

    fireEvent.click(screen.getByTestId("host-page-lark-contacts-open"));
    expect(screen.getByTestId("host-page-channels-directory")).toBeTruthy();
    expect(screen.getByText("第一条消息：请帮忙确认结算订单")).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText("搜索用户名、邮箱、ou_id 或第一条消息"), {
      target: { value: "结算订单" },
    });
    expect(screen.getByText(/ou_alice/)).toBeTruthy();

    fireEvent.click(screen.getByTestId("host-page-lark-contact-edit-ou_alice"));
    expect(screen.getByTestId("host-page-channels-contact-edit")).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("输入用户名"), { target: { value: "张三" } });
    fireEvent.change(screen.getByPlaceholderText("输入用户邮箱"), {
      target: { value: "alice@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存联系人" }));

    await waitFor(() => {
      expect(channelState.current.updateDirectoryUser).toHaveBeenCalledWith({
        appId: "cli_settle",
        openId: "ou_alice",
        displayName: "张三",
        email: "alice@example.com",
      });
    });
    expect(screen.getByTestId("host-page-channels-directory")).toBeTruthy();
  });

  test("scans group and topic speakers, then adds only selected candidates", async () => {
    const candidate = {
      appId: "cli_settle",
      openId: "ou_alice",
      displayName: "张三",
      latestMessageContent: "话题里的最新消息",
      latestMessageAt: "2026-10-15T00:00:00.000Z",
      messageCount: 2,
      inDirectory: false,
    };
    channelState.current.status = {
      ...makeStatus([makeBot()]),
      directory: {
        users: [],
        chats: [
          {
            appId: "cli_settle",
            groupId: "oc_settlement",
            chatId: "oc_settlement",
            name: "结算研发群",
            updatedAt: "2026-10-15T00:00:00.000Z",
          },
        ],
      },
    };
    channelState.current.scanDirectoryGroupUsers.mockResolvedValue({
      users: [],
      candidates: [candidate],
      scannedMessageCount: 18,
    });
    channelState.current.createDirectoryUser.mockResolvedValue({
      appId: "cli_settle",
      email: null,
      openId: "ou_alice",
      displayName: "张三",
      updatedAt: "2026-10-15T00:00:00.000Z",
    });
    channelState.current.resolveDirectoryChats.mockResolvedValue([
      {
        appId: "cli_settle",
        groupId: "oc_settlement",
        chatId: "oc_settlement",
        name: "结算研发群",
        updatedAt: "2026-10-15T00:00:00.000Z",
      },
    ]);

    render(<LarkChannelSection serverId="server-1" />);
    fireEvent.click(screen.getByTestId("host-page-lark-contacts-open"));
    fireEvent.change(screen.getByPlaceholderText("输入群名称或群聊 ID"), {
      target: { value: "结算研发群" },
    });
    fireEvent.click(screen.getAllByRole("button", { name: "查询群聊" }).at(-1)!);
    await waitFor(() =>
      expect(channelState.current.resolveDirectoryChats).toHaveBeenCalledWith(
        "cli_settle",
        "结算研发群",
      ),
    );
    const groupRangeInputs = screen.getAllByPlaceholderText("YYYY-MM-DD HH:mm");
    fireEvent.change(groupRangeInputs.at(-2)!, {
      target: { value: "2026-10-15 09:30" },
    });
    fireEvent.change(groupRangeInputs.at(-1)!, {
      target: { value: "2026-10-15 10:30" },
    });
    fireEvent.click(screen.getByRole("button", { name: "扫描群内用户" }));

    await waitFor(() => {
      expect(channelState.current.scanDirectoryGroupUsers).toHaveBeenCalledWith(
        "cli_settle",
        "oc_settlement",
        expect.objectContaining({
          lookbackMinutes: 10_080,
          startTime: expect.any(Number),
          endTime: expect.any(Number),
        }),
      );
    });
    expect(screen.getByText("已扫描 18 条消息，发现 1 名用户")).toBeTruthy();
    expect(screen.getByText("最新消息：话题里的最新消息")).toBeTruthy();
    expect(screen.getByText("ou_id：ou_alice")).toBeTruthy();

    fireEvent.click(screen.getByRole("checkbox", { name: "选择 张三（ou_alice）" }));
    fireEvent.click(screen.getByRole("button", { name: "加入通讯录（1）" }));
    await waitFor(() => {
      expect(channelState.current.createDirectoryUser).toHaveBeenCalledWith({
        appId: "cli_settle",
        openId: "ou_alice",
        displayName: "张三",
        email: null,
      });
    });
    expect(screen.getByText("已加入 1 名联系人")).toBeTruthy();
  });

  test("opens create and edit reminder forms as dedicated secondary pages", () => {
    channelState.current.status = makeStatus([makeBot()]);
    const onDetailNavigationChange = vi.fn();

    render(
      <LarkChannelSection
        serverId="server-1"
        onDetailNavigationChange={onDetailNavigationChange}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "创建定时任务" }));
    expect(screen.getByTestId("host-page-channels-reminder-create")).toBeTruthy();
    expect(screen.getByText("正在创建定时任务")).toBeTruthy();

    const createNavigation = onDetailNavigationChange.mock.calls
      .map(([navigation]) => navigation)
      .find((navigation) => navigation?.title === "创建定时任务");
    expect(createNavigation).toBeTruthy();
    act(() => createNavigation?.onBack());
    expect(screen.getByTestId("host-page-channels")).toBeTruthy();
    expect(screen.getByTestId("host-page-lark-reminders-section")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "编辑定时任务" }));
    expect(screen.getByTestId("host-page-channels-reminder-edit")).toBeTruthy();
    expect(screen.getByText("正在编辑 等待确认")).toBeTruthy();

    const editNavigation = onDetailNavigationChange.mock.calls
      .map(([navigation]) => navigation)
      .find((navigation) => navigation?.title === "编辑定时任务");
    expect(editNavigation).toBeTruthy();
    act(() => editNavigation?.onBack());
    expect(screen.getByTestId("host-page-channels")).toBeTruthy();
    expect(screen.getByTestId("host-page-lark-reminders-section")).toBeTruthy();
  });
});
