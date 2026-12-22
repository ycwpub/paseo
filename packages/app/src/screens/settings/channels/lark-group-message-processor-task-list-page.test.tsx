/**
 * @vitest-environment jsdom
 */
import React, { type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  LarkGroupMessageProcessor,
  LarkGroupMessageProcessorTask,
} from "@getpaseo/protocol/messages";
import { afterEach, describe, expect, test, vi } from "vitest";
import { LarkGroupMessageProcessorTaskListPage } from "./lark-group-message-processor-task-list-page";

vi.hoisted(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      addEventListener: () => {},
      addListener: () => {},
      dispatchEvent: () => false,
      matches: false,
      media: "",
      onchange: null,
      removeEventListener: () => {},
      removeListener: () => {},
    }),
  });
});

const { theme, taskState, confirm } = vi.hoisted(() => ({
  theme: {
    spacing: { 1: 4, 2: 8, 3: 12, 4: 16 },
    borderRadius: { sm: 4, md: 6 },
    fontSize: { sm: 13, base: 15 },
    fontWeight: { normal: "400" },
    colors: {
      border: "#444",
      foreground: "#fff",
      foregroundMuted: "#aaa",
      foregroundExtraMuted: "#777",
      primary: "#0a0",
      primaryForeground: "#fff",
      statusDanger: "#f00",
      surface1: "#111",
      surface2: "#222",
      palette: { red: { 300: "#f66" } },
    },
  },
  taskState: {
    tasks: [] as LarkGroupMessageProcessorTask[],
    isLoading: false,
    isMutating: false,
    isScanning: false,
    error: null as Error | null,
    scanNow: vi.fn(async () => 1),
    pauseTasks: vi.fn(async (_ids: string[]) => [] as LarkGroupMessageProcessorTask[]),
    retryTasks: vi.fn(async (_ids: string[]) => [] as LarkGroupMessageProcessorTask[]),
    deleteTasks: vi.fn(async (_ids: string[]) => [] as LarkGroupMessageProcessorTask[]),
  },
  confirm: vi.fn(async () => true),
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: unknown) =>
      typeof factory === "function"
        ? (factory as (value: typeof theme) => Record<string, unknown>)(theme)
        : factory,
  },
}));

(globalThis as typeof globalThis & { React: typeof React }).React = React;

vi.mock("./use-lark-group-message-processor-tasks", () => ({
  useLarkGroupMessageProcessorTasks: () => taskState,
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: confirm }));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("@/utils/navigate-to-agent", () => ({ navigateToAgent: navigate }));
vi.mock("@/runtime/host-runtime", () => ({ getHostRuntimeStore: vi.fn() }));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: {
    getState: () => ({
      sessions: {
        "server-1": {
          agents: new Map([["agent-completed", { workspaceId: "task-workspace" }]]),
          agentDetails: new Map(),
        },
      },
    }),
  },
}));
vi.mock("./lark-task-message-content", () => ({
  LarkTaskMessageContent: ({
    content,
    rawMessage,
  }: {
    content: string;
    rawMessage?: Record<string, unknown> | null;
  }) => <span data-raw-message={JSON.stringify(rawMessage)}>{content}</span>,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
  }: {
    children: ReactNode;
    onPress?: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/form-field", () => ({
  Field: ({ label, children }: { label: string; children: ReactNode }) => (
    <label>
      {label}
      {children}
    </label>
  ),
  FormTextInput: () => <input />,
}));

const processor = {
  id: "processor-1",
  name: "群消息处理器",
  enabled: true,
  botId: "bot-1",
  realtime: { enabled: true, delaySeconds: 60 },
  scan: {
    enabled: true,
    intervalMinutes: 30,
    lookbackMinutes: 60,
    excludeRecentMinutes: 10,
  },
  context: { previousMessageCount: 10, followingMessageCount: 10 },
  replyPrompt: "处理群消息",
  autoArchiveAgent: true,
  target: { kind: "workspace", cwd: null, workspaceId: null },
  createdAt: "2026-12-04T10:00:00.000Z",
  updatedAt: "2026-12-04T10:00:00.000Z",
} satisfies LarkGroupMessageProcessor;

function task(
  id: string,
  status: LarkGroupMessageProcessorTask["status"],
  source: LarkGroupMessageProcessorTask["source"] = "listener",
): LarkGroupMessageProcessorTask {
  return {
    id,
    processorId: processor.id,
    processorName: processor.name,
    botId: processor.botId,
    source,
    chatId: "oc_group",
    chatName: "研发群",
    messageId: `om_${id}`,
    senderOpenId: "ou_sender",
    senderName: "张三",
    senderKind: "human",
    senderAppId: null,
    senderUnionId: null,
    content: `消息 ${id}`,
    status,
    scheduledAt: null,
    startedAt: null,
    completedAt: null,
    agentId: null,
    error: null,
    failureStage: null,
    createdAt: "2026-12-04T10:00:00.000Z",
    updatedAt: "2026-12-04T10:00:00.000Z",
  };
}

function page() {
  return <LarkGroupMessageProcessorTaskListPage serverId="server-1" processor={processor} />;
}

afterEach(() => {
  cleanup();
  taskState.tasks = [];
  taskState.isLoading = false;
  taskState.isMutating = false;
  taskState.isScanning = false;
  taskState.error = null;
  vi.resetAllMocks();
  taskState.scanNow.mockResolvedValue(1);
  taskState.pauseTasks.mockResolvedValue([]);
  taskState.retryTasks.mockResolvedValue([]);
  taskState.deleteTasks.mockResolvedValue([]);
  confirm.mockResolvedValue(true);
});

describe("群消息处理任务批量选择", () => {
  test("选中暂停任务后可重试，混合选择只提交失败和暂停任务", async () => {
    taskState.tasks = [
      task("paused", "paused"),
      task("failed", "failed"),
      task("pending", "pending"),
      task("running", "running"),
      task("completed", "completed"),
      task("skipped", "skipped"),
    ];
    render(page());
    const retry = screen.getByRole("button", { name: "重试任务" }) as HTMLButtonElement;
    expect(retry.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "选择群消息任务 paused" }));
    expect(retry.disabled).toBe(false);
    fireEvent.click(screen.getByRole("checkbox", { name: "选择全部群消息任务" }));
    fireEvent.click(retry);
    await waitFor(() =>
      expect(taskState.retryTasks).toHaveBeenCalledExactlyOnceWith(["paused", "failed"]),
    );
  });

  test("opens the task Agent workspace on the current host and disables unassigned tasks", () => {
    taskState.tasks = [
      { ...task("completed", "completed"), agentId: "agent-completed" },
      task("pending", "pending"),
    ];
    render(page());
    const buttons = screen.getAllByRole("button", { name: "打开 workspace" });
    fireEvent.click(buttons[0]);
    expect(navigate).toHaveBeenCalledExactlyOnceWith({
      serverId: "server-1",
      agentId: "agent-completed",
      workspaceId: "task-workspace",
      pin: true,
      asTab: true,
    });
    expect((buttons[1] as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("任务尚未关联 Agent").textContent).toBe("任务尚未关联 Agent");
    expect(taskState.deleteTasks).not.toHaveBeenCalled();
  });

  test("将原始消息 JSON 传给消息展示组件", () => {
    const rawMessage = { message_id: "om_card", content: '{"elements":[]}' };
    taskState.tasks = [{ ...task("card", "pending"), rawMessage }];
    render(page());
    expect(screen.getByText("消息 card").getAttribute("data-raw-message")).toBe(
      JSON.stringify(rawMessage),
    );
  });
  test("支持全选、单项取消与取消全选", () => {
    taskState.tasks = [task("pending", "pending"), task("failed", "failed", "scan")];
    render(page());

    const selectAll = screen.getByRole("checkbox", { name: "选择全部群消息任务" });
    expect(selectAll.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(selectAll);
    expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(3);
    expect(screen.getByText("已选择 2 项").textContent).toBe("已选择 2 项");

    fireEvent.click(screen.getByRole("checkbox", { name: "选择群消息任务 pending" }));
    expect(selectAll.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText("已选择 1 项").textContent).toBe("已选择 1 项");

    fireEvent.click(selectAll);
    fireEvent.click(selectAll);
    expect(screen.getAllByRole("checkbox", { checked: false })).toHaveLength(3);
    expect(screen.getByText("共 2 项").textContent).toBe("共 2 项");
  });

  test("刷新后移除失效选择，任务重新出现时保持未选", () => {
    taskState.tasks = [task("a", "pending"), task("b", "failed")];
    const view = render(page());
    fireEvent.click(screen.getByRole("checkbox", { name: "选择全部群消息任务" }));

    taskState.tasks = [task("b", "failed")];
    view.rerender(page());
    expect(screen.getByText("已选择 1 项").textContent).toBe("已选择 1 项");

    taskState.tasks = [task("a", "pending"), task("b", "failed")];
    view.rerender(page());
    expect(
      screen.getByRole("checkbox", { name: "选择群消息任务 a" }).getAttribute("aria-checked"),
    ).toBe("false");
    expect(screen.getByText("已选择 1 项").textContent).toBe("已选择 1 项");
  });

  test("批量暂停只提交待执行任务，成功后清空选择", async () => {
    taskState.tasks = [
      task("pending", "pending"),
      task("running", "running"),
      task("failed", "failed", "scan"),
    ];
    render(page());
    fireEvent.click(screen.getByRole("checkbox", { name: "选择全部群消息任务" }));
    fireEvent.click(screen.getByRole("button", { name: "暂停任务" }));

    await waitFor(() => {
      expect(taskState.pauseTasks).toHaveBeenCalledExactlyOnceWith(["pending"]);
      expect(screen.getByText("共 3 项").textContent).toBe("共 3 项");
      expect(screen.getAllByRole("checkbox", { checked: false })).toHaveLength(4);
    });
  });

  test("批量重试只提交失败任务", async () => {
    taskState.tasks = [
      task("failed-1", "failed"),
      task("failed-2", "failed", "scan"),
      task("completed", "completed"),
    ];
    render(page());
    fireEvent.click(screen.getByRole("checkbox", { name: "选择全部群消息任务" }));
    fireEvent.click(screen.getByRole("button", { name: "重试任务" }));

    await waitFor(() => {
      expect(taskState.retryTasks).toHaveBeenCalledExactlyOnceWith(["failed-1", "failed-2"]);
      expect(screen.getByText("共 3 项").textContent).toBe("共 3 项");
    });
  });

  test("批量删除支持确认和取消，且只删除选中任务", async () => {
    taskState.tasks = [
      task("listener", "pending"),
      task("scanner", "completed", "scan"),
      task("unselected", "running"),
    ];
    render(page());
    fireEvent.click(screen.getByRole("checkbox", { name: "选择群消息任务 listener" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "选择群消息任务 scanner" }));
    confirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole("button", { name: "删除任务" }));

    await waitFor(() => {
      expect(confirm).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ title: "删除 2 个群消息任务？", destructive: true }),
      );
    });
    expect(taskState.deleteTasks).not.toHaveBeenCalled();
    expect(screen.getByText("已选择 2 项").textContent).toBe("已选择 2 项");

    fireEvent.click(screen.getByRole("button", { name: "删除任务" }));
    await waitFor(() => {
      expect(taskState.deleteTasks).toHaveBeenCalledExactlyOnceWith(["listener", "scanner"]);
      expect(screen.getByText("共 3 项").textContent).toBe("共 3 项");
    });
  });

  test("失败后保留选中任务并展示错误，允许重试", async () => {
    taskState.tasks = [task("failed", "failed")];
    taskState.retryTasks.mockRejectedValueOnce(new Error("主机未连接，请重试"));
    render(page());
    fireEvent.click(screen.getByRole("checkbox", { name: "选择全部群消息任务" }));
    fireEvent.click(screen.getByRole("button", { name: "重试任务" }));
    await waitFor(() => {
      expect(screen.getByText("主机未连接，请重试").textContent).toBe("主机未连接，请重试");
    });
    expect(screen.getByText("已选择 1 项").textContent).toBe("已选择 1 项");
    fireEvent.click(screen.getByRole("button", { name: "重试任务" }));
    await waitFor(() => {
      expect(taskState.retryTasks).toHaveBeenCalledTimes(2);
      expect(screen.getByText("共 1 项").textContent).toBe("共 1 项");
      expect(screen.queryByText("主机未连接，请重试")).toBeNull();
    });
  });

  test.each(["isMutating", "isScanning"] as const)("忙碌时禁止选择和批量操作：%s", (flag) => {
    taskState.tasks = [task("pending", "pending"), task("failed", "failed")];
    const view = render(page());
    fireEvent.click(screen.getByRole("checkbox", { name: "选择全部群消息任务" }));
    taskState[flag] = true;
    view.rerender(page());
    for (const checkbox of screen.getAllByRole("checkbox")) {
      expect(checkbox.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(checkbox);
    }
    expect(screen.getByText("已选择 2 项").textContent).toBe("已选择 2 项");
    for (const name of ["暂停任务", "重试任务", "删除任务"]) {
      expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
    }
  });

  test("空列表禁止全选与批量操作", () => {
    render(page());
    const selectAll = screen.getByRole("checkbox", { name: "选择全部群消息任务" });
    expect(selectAll.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(selectAll);
    expect(screen.getByText("共 0 项").textContent).toBe("共 0 项");
    for (const name of ["暂停任务", "重试任务", "删除任务"]) {
      expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
    }
  });

  test("展示中文失败阶段和具体规则原因", () => {
    taskState.tasks = [
      {
        ...task("skipped-scan", "skipped", "scan"),
        error: "未命中消息允许规则（白名单）：包含「allowed」",
      },
      {
        ...task("failed-reply", "failed", "listener"),
        failureStage: "reply",
        error: "发送飞书回复失败",
      },
    ];
    render(page());
    expect(
      screen.getByText(/失败阶段：\s*群消息扫描\s*· 未命中消息允许规则（白名单）：包含「allowed」/),
    ).toBeTruthy();
    expect(screen.getByText(/失败阶段：\s*飞书回复\s*· 发送飞书回复失败/)).toBeTruthy();
  });
});
