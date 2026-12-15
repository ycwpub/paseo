import React from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type {
  UsageScopeQuery,
  UsageScopeReport,
} from "@getpaseo/protocol/usage/usage-scope-messages";
import { UsageScopeScreen } from "./usage-scope-screen";
import { usageTotals } from "./usage-fixtures";

const runtime = vi.hoisted(() => ({ hosts: new Map<string, ReturnType<typeof host>>() }));
vi.mock("expo-router", () => ({ useRouter: () => ({ push: vi.fn() }), router: {} }));
vi.mock("@/keyboard", () => ({
  useOverlayRegistration: () => () => {},
  getTopOverlayLayer: () => 0,
}));
vi.mock("@/keyboard/shift", () => ({ useSettledKeyboardHeight: () => 0 }));
vi.mock("@/plugins/text-assist", () => ({ HostTextAssistControl: () => null }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeSnapshot: (id: string) => runtime.hosts.get(id)?.snapshot,
  getHostRuntimeStore: () => ({ getSnapshot: (id: string) => runtime.hosts.get(id)?.snapshot }),
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (id: string, feature: string) => {
    expect(feature).toBe("usageScopes");
    return runtime.hosts.get(id)?.supported;
  },
}));
vi.mock("@/components/adaptive-modal-sheet", async () => {
  const { TextInput, View } = await import("react-native");
  return { AdaptiveTextInput: TextInput, InlineHeaderView: View, SheetHeaderView: View };
});
function report(query: UsageScopeQuery, name: string): UsageScopeReport {
  const totals = { ...usageTotals(), totalTokens: null, totalTokensRows: 0 };
  const project = { id: "p", name, taskType: null };
  const bot = { id: "b", name: "机器人甲", taskType: null };
  const task = { id: "t", name: "执行一", taskType: "lark-command" as const };
  const groups = { project, bot, task };
  return {
    source: "invocation-ledger-attempts",
    from: query.from,
    to: query.to,
    scope: query.scope,
    totals,
    groups: [{ ...groups[query.scope], totals }],
    objects: {
      projects: [project],
      bots: [bot],
      tasks: [task],
      providers: ["claude"],
      models: ["sonnet"],
    },
    attribution: { projectUnknownRows: 0, botUnknownRows: 0, taskUnknownRows: 0 },
    retention: {
      rowLimit: 5000,
      retainedRows: 1,
      retainedFrom: null,
      evictedRows: 4,
      historicalCoverageComplete: false,
    },
  };
}
function host(id: string) {
  const connection = { status: "connected" };
  const client = {
    getConnectionState: () => connection,
    queryUsageScopes: vi.fn(async (q: UsageScopeQuery) => ({ report: report(q, `项目-${id}`) })),
  };
  const value = {
    client,
    supported: true,
    snapshot: {
      client,
      connectionStatus: "online",
      clientGeneration: 1,
      connectionEpoch: 1,
      activeConnectionId: id,
    },
  };
  runtime.hosts.set(id, value);
  return value;
}
function mount(id = "a") {
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const element = (serverId: string) => (
    <QueryClientProvider client={cache}>
      <UsageScopeScreen serverId={serverId} />
    </QueryClientProvider>
  );
  const result = render(element(id));
  return { ...result, switchHost: (serverId: string) => result.rerender(element(serverId)) };
}
beforeEach(() => {
  vi.stubGlobal("React", React);
  host("a");
});
afterEach(() => {
  cleanup();
  runtime.hosts.clear();
  vi.unstubAllGlobals();
});

test.each([390, 640, 1200])(
  "scope controls filter together and fit at %i pixels",
  async (width) => {
    await page.viewport(width, 844);
    const h = runtime.hosts.get("a")!;
    mount();
    await screen.findByText("项目-a");
    screen.getByTestId("usage-scope-screen").scrollIntoView({ block: "start" });
    await page.screenshot({ path: `/tmp/paseo-token-scopes-${width}-top.png` });
    await page.getByRole("button", { name: "筛选此Project", exact: true }).click();
    await waitFor(() =>
      expect(h.client.queryUsageScopes.mock.lastCall?.[0]).toMatchObject({ projectId: "p" }),
    );
    await page.getByRole("button", { name: "机器人", exact: true }).click();
    await page.getByRole("button", { name: "筛选此机器人", exact: true }).click();
    await page.getByRole("button", { name: "任务", exact: true }).click();
    await page.getByRole("button", { name: "筛选此任务", exact: true }).click();
    await waitFor(() =>
      expect(h.client.queryUsageScopes.mock.lastCall?.[0]).toMatchObject({
        scope: "task",
        projectId: "p",
        botId: "b",
        taskId: "t",
        taskType: "lark-command",
      }),
    );
    await page.getByRole("textbox", { name: "开始日期", exact: true }).fill("2026-02-30");
    await page.getByRole("button", { name: "应用自定义日期", exact: true }).click();
    await screen.findByText("日期不存在");
    await page.getByRole("textbox", { name: "开始日期", exact: true }).fill("2026-12-01");
    await page.getByRole("textbox", { name: "结束日期", exact: true }).fill("2026-12-03");
    await page.getByRole("button", { name: "应用自定义日期", exact: true }).click();
    await waitFor(() =>
      expect(h.client.queryUsageScopes.mock.lastCall?.[0]).toMatchObject({
        from: new Date(2026, 11, 1).getTime(),
        to: new Date(2026, 11, 4).getTime(),
        taskId: "t",
      }),
    );
    await page.getByRole("button", { name: "清除全部筛选", exact: true }).click();
    await waitFor(() =>
      expect(h.client.queryUsageScopes.mock.lastCall?.[0]?.taskId).toBeUndefined(),
    );
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
    await page
      .getByTestId("usage-scope-screen")
      .screenshot({ path: `/tmp/paseo-token-scopes-${width}.png` });
  },
);
test("host switching rejects old pending reports and allows reconnect", async () => {
  let resolve!: (value: { report: UsageScopeReport }) => void;
  const a = runtime.hosts.get("a")!;
  a.client.queryUsageScopes.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  host("b");
  const view = mount();
  await waitFor(() => expect(a.client.queryUsageScopes).toHaveBeenCalledOnce());
  view.switchHost("b");
  await screen.findByText("项目-b");
  await act(async () =>
    resolve({ report: report({ from: 0, to: 1, scope: "project" }, "迟到旧主机") }),
  );
  expect(screen.queryByText("迟到旧主机")).toBeNull();
  a.snapshot.connectionEpoch++;
  view.switchHost("a");
  await screen.findByText("项目-a");
});
test("unsupported and offline hosts do not query", () => {
  const a = runtime.hosts.get("a")!;
  a.supported = false;
  const view = mount();
  expect(screen.getByText(/请升级主机/)).toBeTruthy();
  a.supported = true;
  a.snapshot.connectionStatus = "offline";
  view.rerender(<UsageScopeScreen serverId="a" />);
  expect(screen.getByText(/主机未连接/)).toBeTruthy();
  expect(a.client.queryUsageScopes).not.toHaveBeenCalled();
});
test("dropdowns select compound task identity and chips remove one filter", async () => {
  await page.viewport(1200, 844);
  const h = runtime.hosts.get("a")!;
  mount();
  await screen.findByText("项目-a");
  await page.getByRole("button", { name: "Project 筛选 (全部)", exact: true }).click();
  await page.getByRole("button", { name: "项目-a", exact: true }).click();
  await page.getByRole("button", { name: "任务筛选 (全部)", exact: true }).click();
  await page.getByRole("button", { name: "执行一 · 飞书指令", exact: true }).click();
  await page.getByRole("button", { name: "Provider (全部)", exact: true }).click();
  await page.getByRole("button", { name: "claude", exact: true }).click();
  await page.getByRole("button", { name: "排序 (输入 Token)", exact: true }).click();
  await page.getByRole("button", { name: "调用次数", exact: true }).click();
  await waitFor(() =>
    expect(h.client.queryUsageScopes.mock.lastCall?.[0]).toMatchObject({
      projectId: "p",
      taskId: "t",
      taskType: "lark-command",
      provider: "claude",
      rankBy: "calls",
    }),
  );
  await page.getByRole("button", { name: "移除 Project：项目-a", exact: true }).click();
  await waitFor(() => {
    expect(h.client.queryUsageScopes.mock.lastCall?.[0]?.projectId).toBeUndefined();
    expect(h.client.queryUsageScopes.mock.lastCall?.[0]).toMatchObject({
      taskId: "t",
      taskType: "lark-command",
      provider: "claude",
    });
  });
});
