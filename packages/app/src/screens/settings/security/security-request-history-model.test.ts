import { describe, expect, it } from "vitest";
import type { SecurityRequestHistoryRecord } from "@getpaseo/protocol/messages";
import {
  createHttpRuleFromHistory,
  createToolRuleFromHistory,
  hasEquivalentHttpHistoryRule,
  hasEquivalentToolHistoryRule,
  securityRequestProjectLabel,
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
      providers: ["claude"],
      providersText: "claude",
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
    expect(hasEquivalentToolHistoryRule([rule], requestType, "allow")).toBe(true);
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
