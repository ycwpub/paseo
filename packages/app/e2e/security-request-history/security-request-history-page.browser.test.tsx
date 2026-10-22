import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  SecurityRequestHistoryRecord,
  SecurityRequestHistoryListRequest,
} from "@getpaseo/protocol/messages";
import { SecurityRequestHistoryPage } from "@/screens/settings/security/security-request-history-page";

const fixture = vi.hoisted(() => ({
  contextSupported: true,
  list: vi.fn(),
  deleteRecords: vi.fn(),
  projects: [
    {
      hosts: [
        {
          serverId: "host",
          projectId: "prj_1",
          projectName: "支付",
          projectCustomName: "结算",
          workspaces: [{ id: "ws_1", name: "master", title: "主工作区" }],
        },
      ],
    },
    {
      hosts: [
        {
          serverId: "host",
          projectId: "prj_2",
          projectName: "账单",
          projectCustomName: null,
          workspaces: [{ id: "ws_2", name: "billing" }],
        },
      ],
    },
  ],
}));

// Only external Host directory and transport are adapters. Page, query hook,
// cache, pickers, pagination and selection run in Chromium.
vi.mock("@/hooks/use-projects", () => ({ useProjects: () => ({ projects: fixture.projects }) }));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) =>
    feature !== "securityRequestHistoryContextFilters" || fixture.contextSupported,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => ({
    listSecurityRequestHistory: fixture.list,
    deleteSecurityRequestHistory: fixture.deleteRecords,
  }),
  useHostRuntimeIsConnected: () => true,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("expo-router", () => ({ router: {}, useRouter: () => ({}) }));
vi.mock("react-native-unistyles", async () => {
  const { lightTheme } = await import("@/styles/theme");
  return {
    StyleSheet: {
      create: (styles: unknown) => (typeof styles === "function" ? styles(lightTheme) : styles),
    },
    useUnistyles: () => ({ theme: lightTheme, rt: { breakpoint: "md" } }),
    withUnistyles: (component: unknown) => component,
    UnistylesRuntime: { themeName: "light", setTheme: () => {} },
  };
});

const records: SecurityRequestHistoryRecord[] = Array.from({ length: 13 }, (_, index) => ({
  id: `record-${index}`,
  timestamp: "2026-10-22T10:00:00.000Z",
  projectId: index < 11 ? "prj_1" : "prj_2",
  projectName: null,
  workspaceId: [...Array<string>(11).fill("ws_1"), "ws_2", "removed-ws"][index],
  kind: "tool_audit",
  requestType: {
    kind: "tool",
    provider: "traecli",
    toolName: "Bash",
    parameters: `git status ${index}`,
  },
  allowed: true,
  reason: "all_layers_allowed",
  matchedRuleId: null,
  deniedLayer: null,
  durationMs: 1,
}));
const queryClients: QueryClient[] = [];

beforeEach(() => {
  vi.stubGlobal("React", React);
  fixture.contextSupported = true;
  fixture.list.mockReset();
  fixture.list.mockImplementation(async (input: SecurityRequestHistoryListRequest) => {
    const filtered = records.filter(
      (record) =>
        (!input.projectId || input.projectId === record.projectId) &&
        (!input.workspaceId || input.workspaceId === record.workspaceId) &&
        (!input.query ||
          (record.requestType.kind === "tool" &&
            record.requestType.parameters?.includes(input.query))),
    );
    const start = input.cursor ? filtered.findIndex((record) => record.id === input.cursor) + 1 : 0;
    const result = filtered.slice(start, start + (input.limit ?? 10));
    return {
      records: result,
      summaries: [],
      retentionDays: 30,
      error: null,
      nextCursor: start + result.length < filtered.length ? result.at(-1)!.id : null,
    };
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  queryClients.forEach((client) => client.clear());
  queryClients.length = 0;
});

function onBack() {}

function mount(scope: "global" | "project" = "global") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClients.push(client);
  render(
    <QueryClientProvider client={client}>
      <SecurityRequestHistoryPage
        serverId="host"
        scope={scope}
        projectId={scope === "project" ? "prj_1" : undefined}
        onBack={onBack}
      />
    </QueryClientProvider>,
  );
}

async function select(label: "Project" | "Workspace", value: string) {
  await page.getByRole("button", { name: `筛选 ${label}`, exact: true }).click();
  await page.getByRole("button", { name: value, exact: true }).click();
}

describe("security history context queries", () => {
  it("keeps legacy history available and asks older Hosts to upgrade for context filtering", async () => {
    fixture.contextSupported = false;
    mount();
    expect(screen.queryByRole("button", { name: "筛选 Project" })).toBeNull();
    expect(screen.queryByRole("button", { name: "筛选 Workspace" })).toBeNull();
    expect(screen.getByText("当前 Host 不支持 Project / Workspace 筛选")).toBeTruthy();
    await expect.poll(() => fixture.list.mock.calls.length).toBe(1);
  });

  it("submits combined filters and preserves them across paging, refresh and page-size changes", async () => {
    mount();
    await expect.poll(() => fixture.list.mock.calls.length).toBe(1);
    await select("Project", "结算");
    await select("Workspace", "主工作区");
    await select("Project", "结算");
    expect(screen.getByRole("button", { name: "筛选 Workspace" }).textContent).toContain(
      "主工作区",
    );
    expect(fixture.list.mock.calls).toHaveLength(1);
    await page.getByRole("button", { name: "查询", exact: true }).click();
    await expect
      .poll(() => fixture.list.mock.lastCall?.[0])
      .toMatchObject({ projectId: "prj_1", workspaceId: "ws_1", limit: 10 });
    await page.getByRole("checkbox", { name: "全选当前页" }).click();
    await page.getByRole("button", { name: "下一页", exact: true }).click();
    await expect
      .poll(() => fixture.list.mock.lastCall?.[0])
      .toMatchObject({ projectId: "prj_1", workspaceId: "ws_1", cursor: "record-9" });
    expect(screen.getByRole("button", { name: "删除已选（0）" })).toBeTruthy();
    expect(screen.getByText(/Workspace：主工作区/)).toBeTruthy();
    await select("Project", "账单");
    expect(screen.getByRole("button", { name: "筛选 Workspace" }).textContent).toContain(
      "全部 Workspace",
    );
    await page.getByRole("button", { name: "刷新", exact: true }).click();
    await expect.poll(() => fixture.list.mock.calls.length).toBe(4);
    expect(fixture.list.mock.lastCall?.[0]).toMatchObject({
      projectId: "prj_1",
      workspaceId: "ws_1",
      cursor: "record-9",
    });
    await page.getByRole("button", { name: "20", exact: true }).click();
    await expect
      .poll(() => fixture.list.mock.lastCall?.[0])
      .toMatchObject({ projectId: "prj_1", workspaceId: "ws_1", limit: 20 });
    expect(fixture.list.mock.lastCall?.[0].cursor).toBeUndefined();
    await page.getByRole("checkbox", { name: "全选当前页" }).click();
    await page.getByRole("button", { name: "50", exact: true }).click();
    await expect
      .poll(() => screen.getByRole("button", { name: "删除已选（0）" }) !== null)
      .toBe(true);
    await page.getByRole("checkbox", { name: "全选当前页" }).click();
    await page.getByRole("button", { name: "查询", exact: true }).click();
    await expect.poll(() => fixture.list.mock.lastCall?.[0].projectId).toBe("prj_2");
    expect(fixture.list.mock.lastCall?.[0].workspaceId).toBeUndefined();
    expect(screen.getByText("第 1 页")).toBeTruthy();
    expect(screen.getByRole("button", { name: "删除已选（0）" })).toBeTruthy();
    await page.getByRole("checkbox", { name: "全选当前页" }).click();
    await page.getByRole("button", { name: "查询", exact: true }).click();
    expect(screen.getByRole("button", { name: "删除已选（0）" })).toBeTruthy();
  });

  it("queries Workspace alone, accepts removed IDs and clears context conditions", async () => {
    mount();
    await select("Workspace", "billing");
    await page.getByRole("button", { name: "查询", exact: true }).click();
    await expect.poll(() => fixture.list.mock.lastCall?.[0].workspaceId).toBe("ws_2");
    expect(fixture.list.mock.lastCall?.[0].projectId).toBeUndefined();
    await page.getByRole("button", { name: "筛选 Workspace", exact: true }).click();
    await page.getByPlaceholder("Workspace 名称或 ID").fill("removed-ws");
    await page.getByRole("button", { name: '使用 ID "removed-ws"', exact: true }).click();
    await page.getByRole("button", { name: "查询", exact: true }).click();
    await expect.poll(() => fixture.list.mock.lastCall?.[0].workspaceId).toBe("removed-ws");
    await expect.poll(() => screen.queryByText(/Workspace：removed-ws/) !== null).toBe(true);
    await select("Workspace", "全部 Workspace");
    await page.getByRole("button", { name: "查询", exact: true }).click();
    await expect.poll(() => screen.queryByText("git status 0") !== null).toBe(true);
    await page.getByRole("button", { name: "刷新", exact: true }).click();
    await expect.poll(() => fixture.list.mock.lastCall?.[0].workspaceId).toBeUndefined();
  });

  it("fixes Project scope and exposes only its Workspaces", async () => {
    mount("project");
    expect(screen.queryByRole("button", { name: "筛选 Project" })).toBeNull();
    await page.getByRole("button", { name: "筛选 Workspace", exact: true }).click();
    expect(screen.queryByRole("button", { name: /^billing$/ })).toBeNull();
    await page.getByRole("button", { name: "主工作区", exact: true }).click();
    await page.getByRole("button", { name: "查询", exact: true }).click();
    await expect
      .poll(() => fixture.list.mock.lastCall?.[0])
      .toMatchObject({ scope: "project", projectId: "prj_1", workspaceId: "ws_1" });
  });

  it("wraps the filters on a narrow screen without horizontal overflow", async () => {
    await page.viewport(390, 844);
    mount();
    await expect.poll(() => fixture.list.mock.calls.length).toBe(1);
    for (const label of ["Project", "Workspace"]) {
      const bounds = screen.getByRole("button", { name: `筛选 ${label}` }).getBoundingClientRect();
      expect(bounds.right).toBeLessThanOrEqual(390);
      expect(bounds.width).toBeGreaterThanOrEqual(190);
    }
    await page.screenshot({ path: "/tmp/paseo-security-history-filters-narrow.png" });
    await page.viewport(1280, 900);
    await page.screenshot({ path: "/tmp/paseo-security-history-filters-desktop.png" });
  });
});
