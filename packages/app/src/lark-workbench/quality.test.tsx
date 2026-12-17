/** @vitest-environment jsdom */
/* oxlint-disable react-perf/jsx-no-new-object-as-prop, react-perf/jsx-no-new-function-as-prop -- Fixtures rerender scoped settings and adapt DOM events. */
import { useState, type PropsWithChildren } from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PanResponder, type GestureResponderEvent } from "react-native";
import { afterEach, expect, it, vi } from "vitest";
import { WorkbenchResizeHandle } from "./resize-handle";
import { WorkbenchAgentOutput } from "./agent-output";
import { ConfigEditor } from "./settings";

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
vi.mock("@/hooks/use-projects", () => ({ useProjects: () => ({ projects: [] }) }));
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
vi.mock("@/components/ui/select-field", () => ({ SelectField: () => null }));
vi.mock("@/components/ui/switch", () => ({ Switch: () => null }));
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
