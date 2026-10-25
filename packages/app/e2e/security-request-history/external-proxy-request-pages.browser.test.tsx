import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  SecurityRequestHistoryListRequest,
  SecurityRequestHistoryRecord,
  SecurityRequestTypeSummary,
} from "@getpaseo/protocol/messages";
import { ExternalProxyRequestTypesPage } from "@/screens/settings/security/external-proxy-request-types-page";
import { SecurityRequestHistoryPage } from "@/screens/settings/security/security-request-history-page";
import { useSecurityRequestTypes } from "@/screens/settings/security/use-security-request-types";
import { SecurityRequestTypesPage } from "@/screens/settings/security/security-request-types-page";

const fixture = vi.hoisted(() => ({
  contentSupported: true,
  list: vi.fn(),
  deleteRecords: vi.fn(),
  addRule: vi.fn(),
  download: vi.fn(),
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => localStorage.getItem(key),
    setItem: async (key: string, value: string) => localStorage.setItem(key, value),
  },
}));
vi.mock("@/hooks/use-projects", () => ({ useProjects: () => ({ projects: [] }) }));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) =>
    feature !== "securityRequestHistoryContent" || fixture.contentSupported,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => ({
    listSecurityRequestHistory: fixture.list,
    deleteSecurityRequestHistory: fixture.deleteRecords,
  }),
  useHostRuntimeIsConnected: () => true,
}));
vi.mock("@/utils/download-text-file", () => ({ downloadTextFile: fixture.download }));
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
const summaries: SecurityRequestTypeSummary[] = Array.from({ length: 13 }, (_, index) => ({
  requestType: {
    kind: "http",
    protocol: "http",
    host: `api-${String(index).padStart(2, "0")}.example.com`,
    port: 8080,
    method: "GET",
    path: `/v1/orders/${index}`,
  },
  count: index + 1,
  latestTimestamp: "2026-10-25T10:00:00.000Z",
  latestProjectId: "prj_1",
  latestProjectName: "结算",
  latestAllowed: true,
}));
const clients: QueryClient[] = [];
function onBack() {}
function mount(children: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  return render(<QueryClientProvider client={client}>{children}</QueryClientProvider>);
}
function types() {
  return (
    <ExternalProxyRequestTypesPage
      serverId="host"
      scope="project"
      projectId="prj_1"
      onBack={onBack}
      onAddRule={fixture.addRule}
    />
  );
}
beforeEach(() => {
  vi.stubGlobal("React", React);
  fixture.contentSupported = true;
  fixture.list.mockReset();
  fixture.addRule.mockReset();
  fixture.download.mockReset();
  fixture.deleteRecords.mockReset().mockResolvedValue({ deletedCount: 10, error: null });
  fixture.list.mockImplementation(async (input: SecurityRequestHistoryListRequest) => {
    const filtered = summaries.filter(
      (entry) =>
        !input.query ||
        (entry.requestType.kind === "http" && entry.requestType.path.includes(input.query)),
    );
    const start = input.cursor ? Number(input.cursor) : 0;
    const entries = filtered.slice(
      start,
      start + (input.view === "types" ? 7 : (input.limit ?? 10)),
    );
    return {
      summaries: input.view === "types" ? entries : [],
      records:
        input.view === "history"
          ? entries.map((entry, index) => ({
              id: `record-${start + index}`,
              timestamp: entry.latestTimestamp,
              projectId: "prj_1",
              projectName: "结算",
              workspaceId: "ws_1",
              kind: "external_proxy",
              requestType: entry.requestType,
              allowed: true,
              reason: "observation_only",
              matchedRuleId: null,
              deniedLayer: null,
              durationMs: 1,
            }))
          : [],
      retentionDays: 30,
      error: null,
      nextCursor: start + entries.length < filtered.length ? String(start + entries.length) : null,
    };
  });
});
afterEach(() => {
  cleanup();
  clients.forEach((client) => client.clear());
  clients.length = 0;
  vi.unstubAllGlobals();
});

describe("external proxy request pages", () => {
  it("keeps history available on older Hosts without requesting content", async () => {
    fixture.contentSupported = false;
    mount(
      <SecurityRequestHistoryPage
        serverId="host"
        scope="global"
        kind="external_proxy"
        onBack={onBack}
      />,
    );
    await expect.poll(() => fixture.list.mock.calls.length).toBe(1);
    expect(fixture.list.mock.lastCall?.[0]).not.toHaveProperty("includeHttpRequestContent");
  });

  it("shows collected request contents only when expanded and distinguishes older or uncaptured records", async () => {
    const body = '{"order":"订单-123","token":"[REDACTED]","text":"<img src=x onerror=alert(1)>"}';
    const records: SecurityRequestHistoryRecord[] = Array.from({ length: 4 }, (_, index) => ({
      id: `content-${index}`,
      timestamp: "2026-10-26T00:00:00.000Z",
      projectId: "prj_1",
      projectName: "结算",
      workspaceId: "ws_1",
      kind: "external_proxy",
      requestType: {
        kind: "http",
        protocol: "http",
        host: "example.com",
        port: 80,
        method: "PUT",
        path: "/orders",
      },
      allowed: true,
      reason: "policy_disabled",
      matchedRuleId: null,
      deniedLayer: null,
      durationMs: 1,
      ...(index === 3
        ? {}
        : {
            httpRequestContent: {
              query: index === 0 ? "order=123&token=%5BREDACTED%5D" : "",
              body: index === 0 ? body : null,
              contentType: index === 0 ? "application/json" : null,
              bodyBytes: index === 0 ? 20000 : null,
              bodyStatus: (["captured", "binary", "encrypted"] as const)[index]!,
              truncated: index === 0,
              redacted: index === 0,
            },
          }),
    }));
    fixture.list.mockResolvedValue({
      records,
      summaries: [],
      error: null,
      nextCursor: null,
      retentionDays: 30,
    });
    mount(
      <SecurityRequestHistoryPage
        serverId="host"
        scope="project"
        projectId="prj_1"
        kind="external_proxy"
        onBack={onBack}
      />,
    );
    await expect
      .poll(() => screen.queryByRole("button", { name: "查看请求内容 content-0" }) !== null)
      .toBe(true);
    expect(fixture.list.mock.lastCall?.[0].includeHttpRequestContent).toBe(true);
    expect(screen.queryByText(body)).toBeNull();
    await page.getByRole("button", { name: "查看请求内容 content-0", exact: true }).click();
    expect(screen.getByText(body).textContent).toBe(body);
    expect(screen.getByText("order=123&token=%5BREDACTED%5D")).toBeTruthy();
    expect(screen.getByText("敏感字段已脱敏")).toBeTruthy();
    expect(screen.getByText("内容过长，仅展示已采集的片段")).toBeTruthy();
    expect(document.querySelector("img")).toBeNull();
    await page.getByRole("button", { name: "收起请求内容 content-0", exact: true }).click();
    expect(screen.queryByText(body)).toBeNull();
    await page.getByRole("button", { name: "查看请求内容 content-1", exact: true }).click();
    expect(screen.getByText("二进制或文件内容未采集")).toBeTruthy();
    await page.getByRole("button", { name: "查看请求内容 content-2", exact: true }).click();
    expect(screen.getByText("HTTPS CONNECT 内容已加密，无法采集方法、路径或正文")).toBeTruthy();
    await page.getByRole("button", { name: "查看请求内容 content-3", exact: true }).click();
    expect(screen.getByText("此历史记录未采集请求内容")).toBeTruthy();
    await page.viewport(390, 844);
    expect(
      screen.getByText("此历史记录未采集请求内容").getBoundingClientRect().right,
    ).toBeLessThanOrEqual(390);
    await page.viewport(1280, 900);
  });

  it.each(["http", "tool"] as const)(
    "defaults %s types to roots only and retains expand/collapse choices across refresh and paging",
    async (kind) => {
      const entries: SecurityRequestTypeSummary[] = Array.from({ length: 11 }, (_, index) => ({
        ...summaries[0]!,
        requestType:
          kind === "http"
            ? {
                kind: "http",
                protocol: "http",
                host: `host-${String(index).padStart(2, "0")}.example.com`,
                port: 80,
                method: "PUT",
                path: "/v1/orders",
              }
            : {
                kind: "tool",
                provider: `provider-${String(index).padStart(2, "0")}`,
                toolName: "update_plan",
                parameters: `payload-${index}`,
              },
      }));
      fixture.list.mockResolvedValue({
        records: [],
        summaries: entries,
        retentionDays: 30,
        error: null,
        nextCursor: null,
      });
      const content =
        kind === "http" ? (
          types()
        ) : (
          <SecurityRequestTypesPage
            serverId="host"
            scope="project"
            projectId="prj_1"
            onBack={onBack}
            onAddRule={fixture.addRule}
          />
        );
      const mounted = mount(content);
      const root = kind === "http" ? "http://host-00.example.com:80" : "provider-00";
      const child = kind === "http" ? "/v1" : "provider-00 update_plan";
      const leaf = kind === "http" ? "PUT" : /provider-00 \/ update_plan\s+参数：payload-0$/;
      await expect.poll(() => screen.queryByText(root) !== null).toBe(true);
      expect(screen.queryByText(child)).toBeNull();
      expect(screen.queryAllByText(leaf)).toHaveLength(0);
      await page.getByRole("button", { name: `展开 ${root}`, exact: true }).click();
      expect(screen.getByText(child)).toBeTruthy();
      expect(screen.queryAllByText(leaf)).toHaveLength(0);
      await page.getByRole("button", { name: "全部展开", exact: true }).click();
      expect(screen.queryAllByText(leaf).length).toBeGreaterThan(0);
      await page.getByRole("button", { name: "下一页", exact: true }).click();
      expect(screen.getByText(kind === "http" ? "PUT" : /参数：payload-10/)).toBeTruthy();
      await page.getByRole("button", { name: "全部折叠", exact: true }).click();
      expect(screen.queryByText(kind === "http" ? "PUT" : /参数：payload-10/)).toBeNull();
      await page.getByRole("button", { name: "上一页", exact: true }).click();
      expect(screen.queryByText(child)).toBeNull();
      await page.getByRole("button", { name: "刷新", exact: true }).click();
      await expect.poll(() => fixture.list.mock.calls.length).toBe(2);
      expect(screen.queryByText(child)).toBeNull();
      await page.getByRole("button", { name: "全部展开", exact: true }).click();
      await page.getByRole("button", { name: "刷新", exact: true }).click();
      await expect.poll(() => fixture.list.mock.calls.length).toBe(3);
      expect(screen.queryAllByText(leaf).length).toBeGreaterThan(0);
      mounted.unmount();
      mount(content);
      await expect.poll(() => screen.queryByText(root) !== null).toBe(true);
      expect(screen.queryByText(child)).toBeNull();
      await page.viewport(390, 844);
      for (const name of ["全部展开", "全部折叠", "刷新", "下载"]) {
        const bounds = screen.getByRole("button", { name }).getBoundingClientRect();
        expect(bounds.left).toBeGreaterThanOrEqual(0);
        expect(bounds.right).toBeLessThanOrEqual(390);
      }
      await page.viewport(1280, 900);
    },
  );

  it("expands paths with method leaves, selects matching rule scopes and persists ignored children", async () => {
    localStorage.clear();
    const entries: SecurityRequestTypeSummary[] = [
      {
        ...summaries[0]!,
        count: 2,
        requestType: {
          kind: "http",
          protocol: "http",
          host: "api.example.com",
          port: 80,
          path: "/v1/traces/ingest",
          method: "POST",
        },
      },
      {
        ...summaries[0]!,
        count: 3,
        requestType: {
          kind: "http",
          protocol: "http",
          host: "api.example.com",
          port: 80,
          path: "/v1/traces/ingest",
          method: "GET",
        },
      },
      {
        ...summaries[0]!,
        count: 7,
        requestType: {
          kind: "http",
          protocol: "https",
          host: "api.example.com",
          port: 443,
          path: "/",
          method: "CONNECT",
        },
      },
    ];
    fixture.list.mockResolvedValue({
      records: [],
      summaries: entries,
      retentionDays: 30,
      error: null,
      nextCursor: null,
    });
    const mounted = mount(types());
    await page.getByRole("button", { name: "全部展开", exact: true }).click();
    await expect.poll(() => screen.queryByText("POST") !== null).toBe(true);
    expect(screen.getByText("/v1/traces/ingest").getBoundingClientRect().left).toBeGreaterThan(
      screen.getByText("/v1/traces").getBoundingClientRect().left,
    );
    expect(screen.getByText("POST").getBoundingClientRect().left).toBeGreaterThan(
      screen.getByText("/v1/traces/ingest").getBoundingClientRect().left,
    );
    expect(screen.getByText("CONNECT").getBoundingClientRect().left).toBeGreaterThan(
      screen.getByText("https://api.example.com:443").getBoundingClientRect().left,
    );
    await page.getByRole("button", { name: "折叠 /v1/traces", exact: true }).click();
    expect(screen.queryByText("POST")).toBeNull();
    expect(screen.getByText("CONNECT")).toBeTruthy();
    await page.getByRole("button", { name: "展开 /v1/traces", exact: true }).click();
    await page
      .getByRole("button", { name: "将 http://api.example.com:80/v1 加入白名单", exact: true })
      .click();
    await page.getByRole("button", { name: "路径前缀", exact: true }).click();
    expect(screen.getByRole("textbox", { name: "请求路径" }).getAttribute("value")).toBe("/v1");
    expect(screen.getByRole("textbox", { name: "HTTP 方法" }).getAttribute("value")).toBe("");
    await page.getByRole("button", { name: "加入白名单", exact: true }).click();
    await expect.poll(() => fixture.addRule.mock.calls.length).toBe(1);
    expect(fixture.addRule.mock.lastCall![0].path).toEqual({ type: "prefix", value: "/v1" });
    expect(fixture.addRule.mock.lastCall![0].methods).toBeUndefined();
    await page
      .getByRole("button", {
        name: "将 POST http://api.example.com:80/v1/traces/ingest 加入黑名单",
        exact: true,
      })
      .click();
    expect(screen.getByRole("textbox", { name: "HTTP 方法" }).getAttribute("value")).toBe("POST");
    await page.getByRole("button", { name: "加入黑名单", exact: true }).click();
    await expect.poll(() => fixture.addRule.mock.calls.length).toBe(2);
    expect(fixture.addRule.mock.lastCall![0].path).toEqual({
      type: "exact",
      value: "/v1/traces/ingest",
    });
    await page
      .getByRole("button", {
        name: "将 CONNECT https://api.example.com:443/ 加入白名单",
        exact: true,
      })
      .click();
    expect(screen.queryByRole("textbox", { name: "请求路径" })).toBeNull();
    expect(
      screen.getByText("HTTPS CONNECT 仅能看到主机和端口，无法匹配加密后的方法和路径。"),
    ).toBeTruthy();
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await page.getByRole("button", { name: "删除并忽略子节点", exact: true }).first().click();
    expect(screen.getByText("原始请求（最近一次）")).toBeTruthy();
    expect(screen.queryByText("POST")).toBeNull();
    mounted.unmount();
    mount(types());
    await expect
      .poll(() => screen.queryByRole("button", { name: "恢复子节点" }) !== null)
      .toBe(true);
    expect(screen.queryByText("POST")).toBeNull();
    await page.getByRole("button", { name: "恢复子节点", exact: true }).click();
    await page.getByRole("button", { name: "全部展开", exact: true }).click();
    expect(screen.getByText("POST")).toBeTruthy();
    await page.screenshot({ path: "/tmp/paseo-proxy-path-tree.png" });
    localStorage.clear();
  });

  it("collects all type pages, paginates locally, exports all matches and filters by HTTP path", async () => {
    mount(types());
    await expect.poll(() => fixture.list.mock.calls.length).toBe(2);
    await page.getByRole("button", { name: "全部展开", exact: true }).click();
    expect(fixture.list.mock.calls[0][0]).toMatchObject({
      scope: "project",
      projectId: "prj_1",
      kind: "external_proxy",
      view: "types",
    });
    expect(screen.getAllByRole("button", { name: /将 GET .*加入白名单$/ })).toHaveLength(10);
    await page.getByRole("button", { name: "下一页", exact: true }).click();
    expect(screen.getAllByRole("button", { name: /将 GET .*加入白名单$/ })).toHaveLength(3);
    await page.getByRole("button", { name: "下载", exact: true }).click();
    await expect.poll(() => fixture.download.mock.calls.length).toBe(1);
    expect(JSON.parse(fixture.download.mock.lastCall![0].content).requestTypes).toHaveLength(13);
    expect(fixture.download.mock.lastCall![0].fileName).toContain("external-proxy");
    await page.getByRole("button", { name: "20", exact: true }).click();
    expect(screen.getByText("第 1 页")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /将 GET .*加入白名单$/ })).toHaveLength(13);
    await page.getByPlaceholder("HTTP 方法、主机或路径").fill("/v1/orders/12");
    await page.getByRole("button", { name: "查询", exact: true }).click();
    await expect.poll(() => fixture.list.mock.lastCall?.[0].query).toBe("/v1/orders/12");
    await expect
      .poll(() => screen.getAllByRole("button", { name: /将 GET .*加入白名单$/ }).length)
      .toBe(1);
    await page.getByRole("button", { name: "刷新", exact: true }).click();
    await expect.poll(() => fixture.list.mock.calls.length).toBe(4);
  });

  it("edits and validates a rule, preserves errors for retry and confirms only after editing", async () => {
    mount(types());
    await page.getByRole("button", { name: "全部展开", exact: true }).click();
    await page.getByRole("button", { name: /将 GET .*orders\/0 加入白名单/ }).click();
    expect(fixture.addRule).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "路径前缀", exact: true }).click();
    await page.getByRole("textbox", { name: "请求路径" }).fill("/v2/");
    await page.getByRole("textbox", { name: "端口" }).fill("0");
    await page.getByRole("button", { name: "加入白名单", exact: true }).click();
    expect(screen.getByText("端口必须是 1 到 65535 的整数")).toBeTruthy();
    expect(fixture.addRule).not.toHaveBeenCalled();
    await page.getByRole("textbox", { name: "端口" }).fill("8080");
    fixture.addRule.mockRejectedValueOnce(new Error("该请求类型已在白名单中"));
    await page.getByRole("button", { name: "加入白名单", exact: true }).click();
    await expect.poll(() => screen.queryAllByText("该请求类型已在白名单中").length > 0).toBe(true);
    expect(screen.getByRole("dialog")).toBeTruthy();
    await page.getByRole("button", { name: "整个主机", exact: true }).click();
    await page.getByRole("button", { name: "加入白名单", exact: true }).click();
    await expect.poll(() => screen.queryByRole("dialog")).toBeNull();
    expect(fixture.addRule.mock.lastCall![0]).toMatchObject({
      ports: [8080],
      protocols: ["http"],
      action: "allow",
    });
    expect(fixture.addRule.mock.lastCall![0].path).toBeUndefined();
    expect(fixture.addRule.mock.lastCall![0].methods).toBeUndefined();
  });

  it("requires host scope when the edited method becomes CONNECT", async () => {
    mount(types());
    await page.getByRole("button", { name: "全部展开", exact: true }).click();
    await page.getByRole("button", { name: /将 GET .*orders\/0 加入黑名单/ }).click();
    await page.getByRole("button", { name: "HTTPS", exact: true }).click();
    await page.getByRole("textbox", { name: "HTTP 方法" }).fill("CONNECT");
    expect(
      screen.getByText("HTTPS CONNECT 仅能看到主机和端口，无法匹配加密后的方法和路径。"),
    ).toBeTruthy();
    await page.getByRole("button", { name: "加入黑名单", exact: true }).click();
    expect(screen.getByText("CONNECT 仅支持整个主机范围")).toBeTruthy();
    expect(fixture.addRule).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "整个主机", exact: true }).click();
    await page.getByRole("button", { name: "加入黑名单", exact: true }).click();
    await expect.poll(() => fixture.addRule.mock.calls.length).toBe(1);
    expect(fixture.addRule.mock.lastCall![0].path).toBeUndefined();
    expect(fixture.addRule.mock.lastCall![0].methods).toBeUndefined();
  });

  it("queries HTTP history with context/time filters and uses paging and batch deletion", async () => {
    mount(
      <SecurityRequestHistoryPage
        serverId="host"
        scope="project"
        projectId="prj_1"
        kind="external_proxy"
        onBack={onBack}
      />,
    );
    await expect.poll(() => fixture.list.mock.calls.length).toBe(1);
    expect(screen.getByTestId("settings-detail-header-title").textContent).toBe("外部代理请求历史");
    expect(fixture.list.mock.lastCall![0]).toMatchObject({
      kind: "external_proxy",
      view: "history",
      projectId: "prj_1",
      limit: 10,
    });
    await page.getByRole("checkbox", { name: "全选当前页" }).click();
    await page.getByRole("button", { name: "下一页", exact: true }).click();
    await expect.poll(() => fixture.list.mock.lastCall?.[0].cursor).toBe("10");
    expect(screen.getByRole("button", { name: "删除已选（0）" })).toBeTruthy();
    await page.getByRole("button", { name: "上一页", exact: true }).click();
    await page.getByRole("checkbox", { name: "全选当前页" }).click();
    await page.getByRole("button", { name: "删除已选（10）" }).click();
    await expect.poll(() => fixture.deleteRecords.mock.calls.length).toBe(1);
    expect(fixture.deleteRecords.mock.lastCall![0]).toMatchObject({
      scope: "project",
      projectId: "prj_1",
      kind: "external_proxy",
      recordIds: Array.from({ length: 10 }, (_, index) => `record-${index}`),
    });
    await page.getByRole("textbox", { name: "开始时间" }).fill("2026-10-01T00:00:00.000Z");
    await page.getByRole("textbox", { name: "结束时间" }).fill("2026-10-26T00:00:00.000Z");
    await page.getByPlaceholder("HTTP 方法、主机或路径").fill("/v1/orders/12");
    await page.getByRole("button", { name: "查询", exact: true }).click();
    await expect
      .poll(() => fixture.list.mock.lastCall?.[0])
      .toMatchObject({
        kind: "external_proxy",
        query: "/v1/orders/12",
        fromTimestamp: "2026-10-01T00:00:00.000Z",
        toTimestamp: "2026-10-26T00:00:00.000Z",
      });
  });

  it("isolates tool and proxy type queries in the same cache", async () => {
    function CacheHarness() {
      const tool = useSecurityRequestTypes({ serverId: "host", scope: "global", enabled: true });
      const proxy = useSecurityRequestTypes({
        serverId: "host",
        scope: "global",
        kind: "external_proxy",
        enabled: true,
      });
      return <span>{tool.summaries.length + proxy.summaries.length}</span>;
    }
    mount(<CacheHarness />);
    await expect.poll(() => fixture.list.mock.calls.length).toBe(4);
    expect(new Set(fixture.list.mock.calls.map(([input]) => input.kind))).toEqual(
      new Set(["tool_audit", "external_proxy"]),
    );
  });
});
