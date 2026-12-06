import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { ProjectCallAuditStore } from "./project-call-audit-store.js";
import { SecurityRequestHistoryStore } from "./security-request-history-store.js";

describe("ProjectCallAuditStore", () => {
  it("persists bounded metadata without query secrets, headers, or bodies", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "paseo-project-audit-"));
    const store = new ProjectCallAuditStore({ directory, maxEntries: 2 });

    await store.append({
      projectId: "project-a",
      workspaceId: "workspace-a",
      source: "workflow",
      request: {
        kind: "http",
        url: "https://api.example.com/jobs?token=secret&request_id=123",
        method: "POST",
      },
      decision: {
        allowed: false,
        reason: "default_deny",
        matchedRuleId: null,
        enforcement: "managed",
      },
      durationMs: 3,
    });
    await store.append({
      projectId: "project-a",
      workspaceId: "workspace-a",
      source: "agent_mcp",
      request: { kind: "rpc", target: "mcp:paseo/read_agent" },
      decision: {
        allowed: true,
        reason: "matched_allow",
        matchedRuleId: "allow-read",
        enforcement: "managed",
      },
      durationMs: 1,
    });
    await store.append({
      projectId: "project-a",
      workspaceId: "workspace-a",
      source: "agent_mcp",
      request: { kind: "rpc", target: "mcp:paseo/list_agents" },
      decision: {
        allowed: true,
        reason: "matched_allow",
        matchedRuleId: "allow-list",
        enforcement: "managed",
      },
      durationMs: 1,
    });

    const records = await store.list({ projectId: "project-a" });
    expect(records).toHaveLength(2);
    expect(records.map((record) => record.target)).toEqual([
      "mcp:paseo/read_agent",
      "mcp:paseo/list_agents",
    ]);
    expect(readFileSync(store.filePath, "utf8")).not.toContain("secret");
  });

  it("makes HTTP decisions available through normalized security history", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "paseo-project-audit-history-"));
    const store = new ProjectCallAuditStore({ directory });

    await store.append({
      projectId: "project-a",
      projectName: "支付项目",
      source: "workflow",
      request: {
        kind: "http",
        url: "https://api.example.com/v1/orders?token=secret",
        method: "GET",
      },
      decision: {
        allowed: true,
        reason: "all_layers_allowed",
        matchedRuleId: null,
        deniedLayer: null,
        enforcement: "managed",
      },
      durationMs: 2,
    });

    const history = await new SecurityRequestHistoryStore({ directory }).list({
      scope: "project",
      projectId: "project-a",
      kind: "external_proxy",
    });
    expect(history.records[0]).toMatchObject({
      projectName: "支付项目",
      requestType: {
        kind: "http",
        host: "api.example.com",
        path: "/v1/orders",
      },
    });
  });
});
