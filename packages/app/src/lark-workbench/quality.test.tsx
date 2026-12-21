/** @vitest-environment jsdom */
/* oxlint-disable react-perf/jsx-no-new-object-as-prop, react-perf/jsx-no-new-function-as-prop -- Fixtures rerender scoped settings and adapt DOM events. */
import { useState, type PropsWithChildren } from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PanResponder, type GestureResponderEvent } from "react-native";
import { afterEach, expect, it, vi } from "vitest";
import { WorkbenchResizeHandle } from "./resize-handle";
import { WorkbenchAgentOutput } from "./agent-output";
import { ConfigEditor, ConversationEditor, MatterRoutingEditor } from "./settings";

const runtime = vi.hoisted(() => ({
  fetch: vi.fn(),
  listener: undefined as (() => void) | undefined,
  unsubscribe: vi.fn(),
}));
vi.mock("./styles", () => ({ useWorkbenchStyles: () => ({}) }));
vi.mock("@/runtime/host-runtime", () => {
  const client = {
    fetchAgentTimeline: runtime.fetch,
    subscribeAgentTimeline: (_id: string, listener: () => void) => {
      runtime.listener = listener;
      return runtime.unsubscribe;
    },
  };
  return {
    useHostRuntimeIsConnected: () => true,
    useHostRuntimeClient: () => client,
  };
});
vi.mock("@/hooks/use-projects", () => ({
  useProjects: () => ({
    projects: [
      { projectName: "总结项目", hosts: [{ serverId: "host", projectId: "summary-project" }] },
      { projectName: "AI 项目", hosts: [{ serverId: "host", projectId: "ai-project" }] },
    ],
  }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: [], isLoading: false }),
}));
vi.mock("@/model-scenarios/model-scenario-field", () => ({
  OptionalModelScenarioField: () => null,
}));
vi.mock("@/screens/settings/channels/lark-user-model-field", () => ({
  LarkUserModelField: () => null,
}));
vi.mock("@/screens/settings/channels/lark-agent-options", () => ({
  buildProviderOptions: () => [],
}));
vi.mock("@/screens/settings/channels/use-lark-user-identity", () => ({
  useLarkUserIdentity: () => ({ accounts: [] }),
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => true }));
vi.mock("./use-workbench", () => ({ useWorkbench: () => ({}) }));
vi.mock("@/components/ui/select-field", () => ({
  SelectField: ({
    label,
    value,
    options,
    onChange,
  }: {
    label: string;
    value: string;
    options: Array<{ id: string; value: string; label: string }>;
    onChange: (value: string) => void;
  }) => (
    <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
      {options.map((option) => (
        <option key={option.id} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    testID,
  }: {
    value: boolean;
    onValueChange?: (value: boolean) => void;
    testID?: string;
  }) => (
    <button
      type="button"
      role="switch"
      aria-checked={value}
      data-testid={testID}
      onClick={() => onValueChange?.(!value)}
    />
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, onPress }: PropsWithChildren<{ onPress: () => void }>) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/form-field", () => ({
  Field: ({ children }: PropsWithChildren) => <div>{children}</div>,
  FormTextInput: ({
    accessibilityLabel,
    value,
    onChangeText,
  }: {
    accessibilityLabel: string;
    value: string;
    onChangeText: (value: string) => void;
  }) => (
    <input
      aria-label={accessibilityLabel}
      value={value}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  runtime.fetch.mockReset();
  runtime.unsubscribe.mockReset();
  runtime.listener = undefined;
});

it("同一次拖动跨重渲染保留累计位移，下一次拖动采用新起点", () => {
  const create = vi.spyOn(PanResponder, "create");
  function Column() {
    const [value, setValue] = useState(300);
    return (
      <>
        <output>{value}</output>
        <WorkbenchResizeHandle value={value} min={240} max={500} onChange={setValue} label="列宽" />
      </>
    );
  }
  const view = render(<Column />);
  const event = (previous: number, current: number, time: number) =>
    ({
      nativeEvent: { touches: [{}] },
      touchHistory: {
        numberActiveTouches: 1,
        indexOfSingleActiveTouch: 0,
        mostRecentTimeStamp: time,
        touchBank: [
          {
            touchActive: true,
            currentTimeStamp: time,
            currentPageX: current,
            previousPageX: previous,
            currentPageY: 0,
            previousPageY: 0,
          },
        ],
      },
    }) as unknown as GestureResponderEvent;
  const handlers = () => create.mock.results.at(-1)!.value.panHandlers;
  act(() => handlers().onResponderGrant(event(100, 100, 1)));
  for (let step = 1; step <= 4; step++) {
    act(() => handlers().onResponderMove(event(100 + (step - 1) * 10, 100 + step * 10, step + 1)));
    expect(view.container.querySelector("output")?.textContent).toBe(String(300 + step * 10));
  }
  act(() => handlers().onResponderRelease(event(140, 140, 6)));
  act(() => handlers().onResponderGrant(event(140, 140, 7)));
  act(() => handlers().onResponderMove(event(140, 160, 8)));
  expect(view.container.querySelector("output")?.textContent).toBe("360");
  act(() => handlers().onResponderRelease(event(160, 160, 9)));
});

it("设置页明确重新关注的群聊移出排除名单，其他排除项保留", async () => {
  const request = vi.fn().mockResolvedValue({ requestId: "test", error: null });
  const view = render(
    <ConfigEditor
      serverId="host"
      config={{ accountId: "account", enabled: true, excludedWatchedChatIds: ["chat", "other"] }}
      request={request}
    />,
  );
  fireEvent.change(view.getByLabelText("关注群聊 ID"), { target: { value: "chat" } });
  fireEvent.click(view.getByText("保存工作台设置"));
  await waitFor(() => expect(request).toHaveBeenCalled());
  expect(request.mock.calls[0][0].config).toMatchObject({
    watchedChatIds: ["chat"],
    excludedWatchedChatIds: ["other"],
  });
});

it("设置页分别保存事项总结和其他 AI 任务的默认 Project", async () => {
  const request = vi.fn().mockResolvedValue({ requestId: "test", error: null });
  const view = render(
    <ConfigEditor
      serverId="host"
      config={{ accountId: "account", enabled: true }}
      request={request}
    />,
  );
  const projects = view.getAllByLabelText("Project");
  expect(projects).toHaveLength(2);
  fireEvent.change(projects[0]!, { target: { value: "summary-project" } });
  fireEvent.change(projects[1]!, { target: { value: "ai-project" } });
  fireEvent.click(view.getByText("保存工作台设置"));
  await waitFor(() => expect(request).toHaveBeenCalled());
  expect(request.mock.calls[0][0].config).toMatchObject({
    summaryProjectId: "summary-project",
    defaultProjectId: "ai-project",
  });
});

it("设置页默认把事项整理作为后台任务，并可切换为前台", async () => {
  const request = vi.fn().mockResolvedValue({ requestId: "test", error: null });
  const view = render(
    <ConfigEditor
      serverId="host"
      config={{ accountId: "account", enabled: true }}
      request={request}
    />,
  );
  const toggle = view.getByTestId("lark-workbench-matter-summary-background-switch");
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(view.getByText("保存工作台设置"));
  await waitFor(() => expect(request).toHaveBeenCalled());
  expect(request.mock.calls[0][0].config).toMatchObject({ matterSummaryBackground: false });
});

it("会话设置分别保存事项总结和其他 AI 任务覆盖", async () => {
  const request = vi.fn().mockResolvedValue({ requestId: "test", error: null });
  const view = render(
    <ConversationEditor
      serverId="host"
      conversation={{
        accountId: "account",
        chatId: "chat",
        chatType: "private",
        name: "私聊会话",
      }}
      modes={[]}
      request={request}
      onClose={vi.fn()}
    />,
  );
  const projects = view.getAllByLabelText("Project");
  expect(projects).toHaveLength(2);
  fireEvent.change(projects[0]!, { target: { value: "summary-project" } });
  fireEvent.change(projects[1]!, { target: { value: "ai-project" } });
  fireEvent.click(view.getByText("保存会话设置"));
  await waitFor(() => expect(request).toHaveBeenCalled());
  expect(request.mock.calls[0][0]).toMatchObject({
    op: "conversation",
    chatId: "chat",
    settings: { summaryProjectId: "summary-project", projectId: "ai-project" },
  });
});

it("事项设置保存事项专属的两套 Project", async () => {
  const request = vi.fn().mockResolvedValue({ requestId: "test", error: null });
  const onClose = vi.fn();
  const view = render(
    <MatterRoutingEditor
      serverId="host"
      matter={{
        id: "matter-1",
        accountId: "account",
        accountVersion: 1,
        chatId: "chat",
        chatType: "private",
        categories: ["private"],
        messageIds: ["message-1"],
        messageCount: 1,
        senderIds: ["person"],
        preview: "消息",
        firstMessageAt: 1,
        lastMessageAt: 1,
        completed: false,
        summary: "",
        summaryStatus: "pending",
        summarySourceMessageIds: [],
        summaryRevision: 1,
        subMatters: [],
        settings: { summaryProjectId: "summary-project", projectId: "ai-project" },
      }}
      request={request}
      onClose={onClose}
    />,
  );
  fireEvent.click(view.getByText("保存事项设置"));
  await waitFor(() => expect(request).toHaveBeenCalled());
  expect(request.mock.calls[0][0]).toMatchObject({
    op: "matter_settings",
    accountId: "account",
    matterId: "matter-1",
    settings: { summaryProjectId: "summary-project", projectId: "ai-project" },
  });
  expect(onClose).toHaveBeenCalled();
});

it("密集 AI 事件合并在途请求并保留末尾刷新，卸载取消调度", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const data = { entries: [], agent: { status: "running" } };
  client.setQueryData(["lark-workbench-agent", "host", "agent"], data);
  runtime.fetch.mockResolvedValue(data);
  const view = render(
    <QueryClientProvider client={client}>
      <WorkbenchAgentOutput serverId="host" agentId="agent" />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(runtime.fetch).toHaveBeenCalledOnce());
  await act(async () => {
    await Promise.resolve();
  });
  runtime.fetch.mockClear();
  let finish: (() => void) | undefined;
  runtime.fetch.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(data);
      }),
  );
  vi.useFakeTimers();
  act(() => {
    for (let i = 0; i < 20; i++) runtime.listener?.();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
  expect(runtime.fetch).toHaveBeenCalledOnce();
  act(() => {
    for (let i = 0; i < 20; i++) runtime.listener?.();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
  expect(runtime.fetch).toHaveBeenCalledOnce();
  await act(async () => {
    finish?.();
    await Promise.resolve();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
  expect(runtime.fetch).toHaveBeenCalledTimes(2);
  act(() => runtime.listener?.());
  view.unmount();
  await act(async () => {
    finish?.();
    await vi.advanceTimersByTimeAsync(300);
  });
  expect(runtime.fetch).toHaveBeenCalledTimes(2);
  expect(runtime.unsubscribe).toHaveBeenCalled();
  client.clear();
});
