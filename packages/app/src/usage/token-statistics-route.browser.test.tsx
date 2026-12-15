import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { page } from "vitest/browser";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TokenStatisticsAction } from "./token-statistics-action";
import { TokenStatisticsRoute } from "./token-statistics-route";
import { AgentTokenAction } from "./agent-token-action";

function shortcutScope(filters: { taskId?: string; botId?: string }) {
  if ("taskId" in filters) return "task";
  if ("botId" in filters) return "bot";
  return "project";
}

const navigation = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  canGoBack: true,
  screen: vi.fn(),
}));
vi.mock("expo-router", () => ({
  useLocalSearchParams: () => navigation.params,
  useRouter: () => ({
    push: navigation.push,
    replace: navigation.replace,
    back: navigation.back,
    canGoBack: () => navigation.canGoBack,
  }),
}));
vi.mock("@/components/host-route-bootstrap-boundary", () => ({
  HostRouteBootstrapBoundary: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("./usage-scope-screen", () => ({
  UsageScopeScreen: (props: unknown) => {
    navigation.screen(props);
    return null;
  },
}));
beforeEach(() => {
  vi.stubGlobal("React", React);
  navigation.canGoBack = true;
  navigation.params = {};
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
test("ordinary task shortcut is available on interactive details only", async () => {
  const view = render(<AgentTokenAction serverId="host" agentId="ordinary" refreshable={false} />);
  expect(screen.queryByRole("button", { name: "Token 统计" })).toBeNull();
  view.rerender(<AgentTokenAction serverId="host" agentId="ordinary" refreshable />);
  await page.getByRole("button", { name: "Token 统计", exact: true }).click();
  expect(navigation.push).toHaveBeenCalledWith({
    pathname: "/settings/hosts/[serverId]/token-statistics",
    params: expect.objectContaining({ taskId: "ordinary", taskType: "agent", scope: "task" }),
  });
});
test.each([
  { projectId: "p" },
  { botId: "b" },
  { taskId: "task/id", taskType: "agent" as const },
  { taskId: "task/id", taskType: "lark-command" as const },
  { taskId: "task/id", taskType: "personal-agent" as const },
  { taskId: "task/id", taskType: "group-handler" as const },
])("shortcut opens one scoped page for %j", async (filters) => {
  render(<TokenStatisticsAction serverId="host" {...filters} />);
  await page.getByRole("button", { name: "Token 统计", exact: true }).click();
  expect(navigation.push).toHaveBeenCalledWith({
    pathname: "/settings/hosts/[serverId]/token-statistics",
    params: {
      serverId: "host",
      ...filters,
      scope: shortcutScope(filters),
    },
  });
});
test("task params reach statistics and return uses existing navigation history", async () => {
  navigation.params = {
    serverId: "host",
    taskId: "business",
    taskType: "lark-command",
    scope: "task",
  };
  render(<TokenStatisticsRoute />);
  expect(navigation.screen).toHaveBeenCalledWith(
    expect.objectContaining({
      serverId: "host",
      initialScope: "task",
      initialFilters: { taskId: "business", taskType: "lark-command" },
    }),
  );
  await page.getByRole("button", { name: "返回", exact: true }).click();
  expect(navigation.back).toHaveBeenCalledOnce();
  expect(navigation.replace).not.toHaveBeenCalled();
});
test("cold route returns to host usage and malformed task identity is not queried", async () => {
  navigation.params = { serverId: "host", taskId: "business", taskType: "invalid" };
  navigation.canGoBack = false;
  render(<TokenStatisticsRoute />);
  expect(navigation.screen).toHaveBeenCalledWith(expect.objectContaining({ initialFilters: {} }));
  await page.getByRole("button", { name: "返回", exact: true }).click();
  expect(navigation.replace).toHaveBeenCalledWith({
    pathname: "/settings/hosts/[serverId]/usage",
    params: { serverId: "host" },
  });
});
