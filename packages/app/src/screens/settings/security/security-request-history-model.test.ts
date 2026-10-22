import { describe, expect, it } from "vitest";
import type { SecurityRequestHistoryRecord } from "@getpaseo/protocol/messages";
import {
  createHttpRuleFromHistory,
  createToolRuleFromHistory,
  hasEquivalentHttpHistoryRule,
  hasEquivalentToolRule,
  hasEquivalentToolHistoryRule,
  parseSecurityHistoryTimeRange,
  securityRequestProjectLabel,
  securityRequestHistoryPageQueryKey,
  securityRequestTypeLabel,
} from "./security-request-history-model";

describe("security request history model", () => {
  it("formats normalized request types without hidden request content", () => {
    expect(
      securityRequestTypeLabel({
        kind: "http",
        method: "GET",
        protocol: "https",
        host: "api.example.com",
        port: 443,
        path: "/v1/orders",
      }),
    ).toBe("GET https://api.example.com:443/v1/orders");
    expect(
      securityRequestTypeLabel({
        kind: "tool",
        provider: "codex",
        toolName: "exec_command",
        parameters: "git status",
      }),
    ).toBe("codex / exec_command\n参数：git status");
  });

  it("uses Trae Bash parameters as the real command label", () => {
    expect(
      securityRequestTypeLabel({
        kind: "tool",
        provider: "traecli",
        toolName: "Bash",
        parameters: "git status --short",
      }),
    ).toBe("git status --short");
    expect(
      securityRequestTypeLabel({
        kind: "tool",
        provider: "TRAECLI",
        toolName: "bash",
      }),
    ).toBe("TRAECLI / bash");
  });

  it("separates independent pages by filters, cursor, and page size", () => {
    expect(
      securityRequestHistoryPageQueryKey({
        serverId: "server-1",
        scope: "project",
        projectId: "project-1",
        workspaceId: "workspace-1",
        kind: "tool_audit",
        view: "history",
        query: "git status",
        fromTimestamp: "2026-10-01T00:00:00.000Z",
        toTimestamp: "2026-10-22T23:59:59.999Z",
        cursor: "history-20",
        limit: 20,
      }),
    ).toEqual([
      "security-request-history-page",
      "server-1",
      "project",
      "project-1",
      "workspace-1",
      "tool_audit",
      "history",
      "git status",
      "2026-10-01T00:00:00.000Z",
      "2026-10-22T23:59:59.999Z",
      "history-20",
      20,
    ]);
  });

  it("isolates cache entries for Project and Workspace combinations", () => {
    const query = {
      serverId: "host",
      scope: "global" as const,
      kind: "tool_audit" as const,
      view: "history" as const,
      limit: 10,
    };
    const keys = [
      query,
      { ...query, projectId: "prj_1" },
      { ...query, projectId: "prj_2" },
      { ...query, workspaceId: "ws_1" },
      { ...query, workspaceId: "ws_2" },
      { ...query, projectId: "prj_1", workspaceId: "ws_1" },
    ].map((input) => JSON.stringify(securityRequestHistoryPageQueryKey(input)));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("normalizes an optional history time range and rejects invalid order", () => {
    expect(
      parseSecurityHistoryTimeRange({
        from: "2026-10-01T00:00:00.000Z",
        to: "2026-10-22T23:59:59.999Z",
      }),
    ).toEqual({
      fromTimestamp: "2026-10-01T00:00:00.000Z",
      toTimestamp: "2026-10-22T23:59:59.999Z",
    });
    expect(parseSecurityHistoryTimeRange({ from: "", to: "" })).toEqual({});
    expect(() =>
      parseSecurityHistoryTimeRange({
        from: "2026-10-23T00:00:00.000Z",
        to: "2026-10-22T00:00:00.000Z",
      }),
    ).toThrow("结束时间必须晚于开始时间");
  });

  it("creates exact HTTP allow and deny rules", () => {
    const requestType = {
      kind: "http" as const,
      method: "POST",
      protocol: "https" as const,
      host: "api.example.com",
      port: 8443,
      path: "/v1/orders",
    };
    const rule = createHttpRuleFromHistory(requestType, "deny", "history-http-1");
    expect(rule).toEqual({
      rowId: "history-http-1",
      id: "history-http-1",
      action: "deny",
      protocols: ["https"],
      hosts: [{ type: "exact", value: "api.example.com" }],
      ports: [8443],
      methods: ["POST"],
      path: { type: "exact", value: "/v1/orders" },
      enabled: true,
    });
    expect(hasEquivalentHttpHistoryRule([rule], requestType, "deny")).toBe(true);
    expect(hasEquivalentHttpHistoryRule([rule], requestType, "allow")).toBe(false);
  });

  it("creates exact Provider and tool rules", () => {
    const requestType = {
      kind: "tool" as const,
      provider: "claude",
      toolName: "Read",
    };
    const rule = createToolRuleFromHistory(requestType, "allow", "history-tool-1");
    expect(rule).toEqual({
      rowId: "history-tool-1",
      id: "history-tool-1",
      action: "allow",
      providersText: "",
      tool: { type: "exact", value: "Read" },
      enabled: true,
    });
    expect(hasEquivalentToolHistoryRule([rule], requestType, "allow")).toBe(true);
    expect(hasEquivalentToolHistoryRule([rule], requestType, "deny")).toBe(false);
  });

  it("creates parameter-scoped tool rules from history", () => {
    const requestType = {
      kind: "tool" as const,
      provider: "codex",
      toolName: "exec_command",
      parameters: "git status",
    };
    const rule = createToolRuleFromHistory(requestType, "allow", "history-tool-parameters");
    expect(rule.parameters).toEqual({ type: "exact", value: "git status" });
    expect(rule.commandMatchMode).toBe("strict");
    expect(hasEquivalentToolHistoryRule([rule], requestType, "allow")).toBe(true);
  });

  it("treats strict and loose command rules as different list entries", () => {
    const strictRule = createToolRuleFromHistory(
      {
        kind: "tool",
        provider: "traecli",
        toolName: "Bash",
        parameters: "bytedcli api-test",
      },
      "allow",
      "strict-rule",
    );
    const looseRule = {
      ...strictRule,
      rowId: "loose-rule",
      id: "loose-rule",
      commandMatchMode: "loose" as const,
    };

    expect(hasEquivalentToolRule([strictRule], strictRule)).toBe(true);
    expect(hasEquivalentToolRule([strictRule], looseRule)).toBe(false);
  });

  it("prefers the current Project name and falls back to the snapshot then id", () => {
    const record = {
      projectId: "prj_1",
      projectName: "历史名称",
    } as SecurityRequestHistoryRecord;
    expect(securityRequestProjectLabel(record, new Map([["prj_1", "当前名称"]]))).toBe("当前名称");
    expect(securityRequestProjectLabel(record, new Map())).toBe("历史名称");
    expect(securityRequestProjectLabel({ ...record, projectName: null }, new Map())).toBe("prj_1");
    expect(
      securityRequestProjectLabel({ ...record, projectId: null, projectName: null }, new Map()),
    ).toBe("未关联 Project");
  });
});
