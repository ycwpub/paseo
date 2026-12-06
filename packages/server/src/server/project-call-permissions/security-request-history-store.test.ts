import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SecurityRequestHistoryStore } from "./security-request-history-store.js";

function createStore(input?: { now?: string; maxEntries?: number }) {
  const directory = mkdtempSync(path.join(tmpdir(), "paseo-security-history-"));
  let nextId = 0;
  return {
    directory,
    store: new SecurityRequestHistoryStore({
      directory,
      now: () => new Date(input?.now ?? "2026-10-16T12:00:00.000Z"),
      idFactory: () => `history-${++nextId}`,
      maxEntries: input?.maxEntries,
    }),
  };
}

describe("SecurityRequestHistoryStore", () => {
  it("drops oldest content to the byte budget on append and read while retaining metadata and RPC rows", async () => {
    const { directory } = createStore();
    const content = {
      query: "page=1",
      body: "\u4e2d".repeat(20),
      contentType: "text/plain",
      bodyBytes: 60,
      bodyStatus: "captured" as const,
      truncated: false,
      redacted: false,
    };
    const maxContentBytes = Buffer.byteLength(JSON.stringify(content));
    let nextId = 0;
    const store = new SecurityRequestHistoryStore({
      directory,
      maxContentBytes,
      idFactory: () => `budget-${++nextId}`,
      now: () => new Date("2026-10-16T12:00:00.000Z"),
    });
    const file = path.join(directory, "project-call-audit.jsonl");
    const rpc = { kind: "rpc", target: "mcp:paseo/test", timestamp: "2026-10-16T12:00:00.000Z" };
    writeFileSync(file, JSON.stringify(rpc) + "\n");
    for (const requestPath of ["/oldest", "/newest"]) {
      await store.appendExternalProxy({
        projectId: "prj_1",
        projectName: "Project",
        source: "workflow",
        url: `http://example.com${requestPath}`,
        method: "PUT",
        httpRequestContent: content,
        allowed: true,
        reason: "all_layers_allowed",
        matchedRuleId: null,
        deniedLayer: null,
        durationMs: 1,
      });
    }
    const records = (await store.list({ scope: "global", kind: "external_proxy" })).records;
    expect(records).toHaveLength(2);
    expect(records[0]?.httpRequestContent).toEqual(content);
    expect(records[1]?.httpRequestContent).toBeUndefined();
    const reopened = new SecurityRequestHistoryStore({
      directory,
      maxContentBytes: 0,
      now: () => new Date("2026-10-16T12:00:00.000Z"),
    });
    expect((await reopened.list({ scope: "global", kind: "external_proxy" })).records).toEqual(
      records.map(({ httpRequestContent: _content, ...record }) => record),
    );
    expect(readFileSync(file, "utf8")).not.toContain("httpRequestContent");
    expect(readFileSync(file, "utf8")).toContain(JSON.stringify(rpc));
    expect(
      await reopened.delete({
        scope: "global",
        kind: "external_proxy",
        recordIds: [records[1]!.id],
      }),
    ).toEqual({ deletedCount: 1 });
    expect(
      (
        await new SecurityRequestHistoryStore({
          directory,
          now: () => new Date("2026-10-16T12:00:00.000Z"),
        }).list({ scope: "global", kind: "external_proxy" })
      ).records,
    ).toEqual([{ ...records[0], httpRequestContent: undefined }]);
    expect(readFileSync(file, "utf8")).toContain(JSON.stringify(rpc));
  });

  it("preserves optional HTTP content on reopen, cap pruning and scoped deletion without including it in types", async () => {
    const { directory, store } = createStore({ maxEntries: 2 });
    const httpRequestContent = {
      query: "page=1",
      body: '{"name":"item"}',
      contentType: "application/json",
      bodyBytes: 15,
      bodyStatus: "captured" as const,
      truncated: false,
      redacted: false,
    };
    for (const projectId of ["expired-by-cap", "prj_1", "prj_2"]) {
      await store.appendExternalProxy({
        projectId,
        projectName: projectId,
        source: "workflow",
        url: "http://example.com/items",
        method: "PUT",
        httpRequestContent,
        allowed: true,
        reason: "all_layers_allowed",
        matchedRuleId: null,
        deniedLayer: null,
        durationMs: 1,
      });
    }
    const reopened = new SecurityRequestHistoryStore({
      directory,
      now: () => new Date("2026-10-16T12:00:00.000Z"),
    });
    const page = await reopened.list({ scope: "global", kind: "external_proxy" });
    expect(page.records.map((record) => record.httpRequestContent)).toEqual([
      httpRequestContent,
      httpRequestContent,
    ]);
    expect(page.summaries).toHaveLength(1);
    expect(JSON.stringify(page.summaries)).not.toContain("httpRequestContent");
    expect(JSON.stringify(page.summaries)).not.toContain("page=1");
    expect(
      await reopened.delete({
        scope: "project",
        projectId: "prj_1",
        kind: "external_proxy",
        recordIds: page.records.map((record) => record.id),
      }),
    ).toEqual({ deletedCount: 1 });
    expect(
      (
        await new SecurityRequestHistoryStore({
          directory,
          now: () => new Date("2026-10-16T12:00:00.000Z"),
        }).list({ scope: "global", kind: "external_proxy" })
      ).records,
    ).toMatchObject([{ projectId: "prj_2", httpRequestContent }]);
  });

  it("ignores an invalid optional HTTP content field without dropping an otherwise valid old record", async () => {
    const { directory, store } = createStore();
    await store.appendExternalProxy({
      projectId: "prj_1",
      projectName: "Project",
      source: "workflow",
      url: "http://example.com/items",
      method: "GET",
      allowed: true,
      reason: "all_layers_allowed",
      matchedRuleId: null,
      deniedLayer: null,
      durationMs: 1,
    });
    const file = path.join(directory, "project-call-audit.jsonl");
    const record = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(
      file,
      JSON.stringify({ ...record, httpRequestContent: { body: "invalid-private" } }) + "\n",
    );
    expect((await store.list({ scope: "global", kind: "external_proxy" })).records).toEqual([
      record,
    ]);
    expect(readFileSync(file, "utf8")).not.toContain("invalid-private");
  });

  it("filters Project and Workspace before pagination and summaries, including persisted history", async () => {
    const { directory, store } = createStore();
    for (const [projectId, workspaceId] of [
      ["prj_1", "ws_1"],
      ["prj_2", "ws_2"],
      ["prj_1", "ws_3"],
      ["prj_1", "ws_1"],
      [null, undefined],
    ] as const) {
      await store.appendToolAudit({
        projectId,
        projectName: projectId,
        workspaceId,
        provider: "traecli",
        toolName: "Bash",
        parameters: "git status",
        allowed: true,
        reason: "all_layers_allowed",
        matchedRuleId: null,
        deniedLayer: null,
        durationMs: 1,
      });
    }
    const persisted = new SecurityRequestHistoryStore({
      directory,
      now: () => new Date("2026-10-16T12:00:00.000Z"),
    });
    expect((await persisted.list({ scope: "global", kind: "tool_audit" })).records).toHaveLength(5);
    expect(
      (
        await persisted.list({ scope: "global", kind: "tool_audit", projectId: "prj_1" })
      ).records.map((r) => r.id),
    ).toEqual(["history-4", "history-3", "history-1"]);
    expect(
      (
        await persisted.list({ scope: "global", kind: "tool_audit", workspaceId: "ws_2" })
      ).records.map((r) => r.id),
    ).toEqual(["history-2"]);
    const query = {
      scope: "global" as const,
      kind: "tool_audit" as const,
      projectId: "prj_1",
      workspaceId: "ws_1",
      query: "git status",
      fromTimestamp: "2026-10-16T00:00:00.000Z",
      toTimestamp: "2026-10-17T00:00:00.000Z",
      limit: 1,
    };
    const first = await persisted.list(query);
    expect(first.records.map((r) => r.id)).toEqual(["history-4"]);
    expect(first.summaries[0]?.count).toBe(2);
    expect(first.nextCursor).toBe("history-4");
    const second = await persisted.list({ ...query, cursor: first.nextCursor! });
    expect(second.records.map((r) => r.id)).toEqual(["history-1"]);
    expect(second.nextCursor).toBeNull();
    expect((await persisted.list({ ...query, view: "types" })).summaries[0]?.count).toBe(2);
    expect(
      (await persisted.list({ ...query, scope: "project", workspaceId: "ws_2" })).records,
    ).toEqual([]);
    expect((await persisted.list({ ...query, projectId: "deleted-project" })).records).toEqual([]);
    expect((await persisted.list({ ...query, workspaceId: "deleted-workspace" })).records).toEqual(
      [],
    );
  });

  it("normalizes HTTP requests without persisting credentials, query, or hash", async () => {
    const { directory, store } = createStore();
    await store.appendExternalProxy({
      projectId: "prj_1",
      projectName: "支付项目",
      workspaceId: "workspace-1",
      source: "workflow",
      url: "https://user:password@API.Example.com:443/v1/orders?token=secret#result",
      method: "post",
      allowed: false,
      reason: "matched_deny",
      matchedRuleId: "deny-orders",
      deniedLayer: "global_external_proxy",
      durationMs: 2.4,
    });

    expect((await store.list({ scope: "global", kind: "external_proxy" })).records).toEqual([
      {
        id: "history-1",
        timestamp: "2026-10-16T12:00:00.000Z",
        projectId: "prj_1",
        projectName: "支付项目",
        workspaceId: "workspace-1",
        kind: "external_proxy",
        requestType: {
          kind: "http",
          method: "POST",
          protocol: "https",
          host: "api.example.com",
          port: 443,
          path: "/v1/orders",
        },
        source: "workflow",
        allowed: false,
        reason: "matched_deny",
        matchedRuleId: "deny-orders",
        deniedLayer: "global_external_proxy",
        durationMs: 2,
      },
    ]);
    const persisted = readFileSync(path.join(directory, "project-call-audit.jsonl"), "utf8");
    expect(persisted).not.toContain("password");
    expect(persisted).not.toContain("secret");
    expect(persisted).not.toContain("user:");
  });

  it("records tool request types and aggregates summaries", async () => {
    const { store } = createStore();
    await store.appendToolAudit({
      projectId: null,
      projectName: null,
      agentId: "agent-1",
      provider: "codex",
      toolName: "exec_command",
      allowed: true,
      reason: "all_layers_allowed",
      matchedRuleId: null,
      deniedLayer: null,
      durationMs: 1,
    });
    await store.appendToolAudit({
      projectId: "prj_1",
      projectName: "支付项目",
      agentId: "agent-2",
      provider: "codex",
      toolName: "exec_command",
      allowed: false,
      reason: "matched_deny",
      matchedRuleId: "deny-shell",
      deniedLayer: "project_tool_audit",
      durationMs: 3,
    });

    const page = await store.list({ scope: "global", kind: "tool_audit" });
    expect(page.records).toHaveLength(2);
    expect(page.summaries).toEqual([
      {
        requestType: { kind: "tool", provider: "codex", toolName: "exec_command" },
        count: 2,
        latestTimestamp: "2026-10-16T12:00:00.000Z",
        latestProjectId: "prj_1",
        latestProjectName: "支付项目",
        latestAllowed: false,
      },
    ]);
  });

  it("purges records older than 30 days and enforces the hard cap", async () => {
    const { directory, store } = createStore({ maxEntries: 2 });
    writeFileSync(
      path.join(directory, "project-tool-audit.jsonl"),
      [
        JSON.stringify({
          timestamp: "2026-09-15T11:59:59.000Z",
          projectId: "old",
          agentId: "agent-old",
          provider: "codex",
          toolName: "old",
          allowed: true,
          reason: "policy_disabled",
          matchedRuleId: null,
          hookStatus: "not_run",
          durationMs: 1,
        }),
        JSON.stringify({
          timestamp: "2026-10-15T12:00:00.000Z",
          projectId: "prj_1",
          agentId: "agent-1",
          provider: "codex",
          toolName: "first",
          allowed: true,
          reason: "policy_disabled",
          matchedRuleId: null,
          hookStatus: "not_run",
          durationMs: 1,
        }),
      ].join("\n"),
    );

    await store.appendToolAudit({
      projectId: "prj_1",
      projectName: "支付项目",
      agentId: "agent-2",
      provider: "codex",
      toolName: "second",
      allowed: true,
      reason: "no_allow_rules",
      matchedRuleId: null,
      deniedLayer: null,
      durationMs: 1,
    });
    await store.appendToolAudit({
      projectId: "prj_1",
      projectName: "支付项目",
      agentId: "agent-3",
      provider: "codex",
      toolName: "third",
      allowed: true,
      reason: "no_allow_rules",
      matchedRuleId: null,
      deniedLayer: null,
      durationMs: 1,
    });

    expect(
      (await store.list({ scope: "global", kind: "tool_audit" })).records.map((record) =>
        record.requestType.kind === "tool" ? record.requestType.toolName : "",
      ),
    ).toEqual(["third", "second"]);
    expect(readFileSync(path.join(directory, "project-tool-audit.jsonl"), "utf8")).not.toContain(
      "agent-old",
    );
  });

  it("filters and paginates Project history newest first", async () => {
    const { store } = createStore();
    for (const [projectId, pathName] of [
      ["prj_1", "/one"],
      ["prj_2", "/two"],
      ["prj_1", "/three"],
    ] as const) {
      await store.appendExternalProxy({
        projectId,
        projectName: projectId,
        source: "test",
        url: `https://api.example.com${pathName}`,
        method: "GET",
        allowed: true,
        reason: "all_layers_allowed",
        matchedRuleId: null,
        deniedLayer: null,
        durationMs: 1,
      });
    }

    const first = await store.list({
      scope: "project",
      projectId: "prj_1",
      kind: "external_proxy",
      limit: 1,
    });
    expect(first.records[0]?.requestType).toMatchObject({ path: "/three" });
    expect(first.nextCursor).toBe("history-3");

    const second = await store.list({
      scope: "project",
      projectId: "prj_1",
      kind: "external_proxy",
      cursor: first.nextCursor ?? undefined,
      limit: 1,
    });
    expect(second.records[0]?.requestType).toMatchObject({ path: "/one" });
    expect(second.nextCursor).toBeNull();
  });

  it("filters the history view by time range and visible request type text", async () => {
    const { directory, store } = createStore();
    writeFileSync(
      path.join(directory, "project-tool-audit.jsonl"),
      [
        {
          id: "history-old",
          timestamp: "2026-10-10T12:00:00.000Z",
          projectId: "prj_1",
          projectName: "支付项目",
          kind: "tool_audit",
          requestType: {
            kind: "tool",
            provider: "traecli",
            toolName: "Bash",
            parameters: "git status",
          },
          allowed: true,
          reason: "all_layers_allowed",
          matchedRuleId: null,
          deniedLayer: null,
          durationMs: 1,
        },
        {
          id: "history-match",
          timestamp: "2026-10-16T10:00:00.000Z",
          projectId: "prj_1",
          projectName: "支付项目",
          kind: "tool_audit",
          requestType: {
            kind: "tool",
            provider: "traecli",
            toolName: "Bash",
            parameters: "git status --short",
          },
          allowed: true,
          reason: "all_layers_allowed",
          matchedRuleId: null,
          deniedLayer: null,
          durationMs: 1,
        },
        {
          id: "history-other",
          timestamp: "2026-10-16T11:00:00.000Z",
          projectId: "prj_1",
          projectName: "支付项目",
          kind: "tool_audit",
          requestType: {
            kind: "tool",
            provider: "claude",
            toolName: "Read",
          },
          allowed: true,
          reason: "all_layers_allowed",
          matchedRuleId: null,
          deniedLayer: null,
          durationMs: 1,
        },
      ]
        .map((record) => JSON.stringify(record))
        .join("\n"),
    );

    const page = await store.list({
      scope: "project",
      projectId: "prj_1",
      kind: "tool_audit",
      view: "history",
      query: "STATUS --SHORT",
      fromTimestamp: "2026-10-15T00:00:00.000Z",
      toTimestamp: "2026-10-17T00:00:00.000Z",
      limit: 10,
    });

    expect(page.records.map((record) => record.id)).toEqual(["history-match"]);
    expect(page.summaries).toEqual([]);
    expect(page.nextCursor).toBeNull();
  });

  it("filters and paginates request-type summaries independently from history", async () => {
    const { directory, store } = createStore();
    writeFileSync(
      path.join(directory, "project-tool-audit.jsonl"),
      [
        {
          id: "history-status-old",
          timestamp: "2026-10-15T09:00:00.000Z",
          projectId: "prj_1",
          projectName: "支付项目",
          kind: "tool_audit",
          requestType: {
            kind: "tool",
            provider: "traecli",
            toolName: "Bash",
            parameters: "git status",
          },
          allowed: true,
          reason: "all_layers_allowed",
          matchedRuleId: null,
          deniedLayer: null,
          durationMs: 1,
        },
        {
          id: "history-status-new",
          timestamp: "2026-10-16T10:00:00.000Z",
          projectId: "prj_1",
          projectName: "支付项目",
          kind: "tool_audit",
          requestType: {
            kind: "tool",
            provider: "traecli",
            toolName: "Bash",
            parameters: "git status",
          },
          allowed: false,
          reason: "matched_deny",
          matchedRuleId: "deny-git-status",
          deniedLayer: "project_tool_audit",
          durationMs: 1,
        },
        {
          id: "history-log",
          timestamp: "2026-10-16T11:00:00.000Z",
          projectId: "prj_1",
          projectName: "支付项目",
          kind: "tool_audit",
          requestType: {
            kind: "tool",
            provider: "traecli",
            toolName: "Bash",
            parameters: "git log -1",
          },
          allowed: true,
          reason: "all_layers_allowed",
          matchedRuleId: null,
          deniedLayer: null,
          durationMs: 1,
        },
        {
          id: "history-read",
          timestamp: "2026-10-16T12:00:00.000Z",
          projectId: "prj_1",
          projectName: "支付项目",
          kind: "tool_audit",
          requestType: {
            kind: "tool",
            provider: "claude",
            toolName: "Read",
          },
          allowed: true,
          reason: "all_layers_allowed",
          matchedRuleId: null,
          deniedLayer: null,
          durationMs: 1,
        },
      ]
        .map((record) => JSON.stringify(record))
        .join("\n"),
    );

    const first = await store.list({
      scope: "project",
      projectId: "prj_1",
      kind: "tool_audit",
      view: "types",
      query: "git",
      limit: 1,
    });
    expect(first.records).toEqual([]);
    expect(first.summaries).toEqual([
      {
        requestType: {
          kind: "tool",
          provider: "traecli",
          toolName: "Bash",
          parameters: "git log -1",
        },
        count: 1,
        latestTimestamp: "2026-10-16T11:00:00.000Z",
        latestProjectId: "prj_1",
        latestProjectName: "支付项目",
        latestAllowed: true,
      },
    ]);
    expect(first.nextCursor).not.toBeNull();

    const second = await store.list({
      scope: "project",
      projectId: "prj_1",
      kind: "tool_audit",
      view: "types",
      query: "git",
      cursor: first.nextCursor ?? undefined,
      limit: 1,
    });
    expect(second.records).toEqual([]);
    expect(second.summaries[0]).toMatchObject({
      requestType: { parameters: "git status" },
      count: 2,
      latestAllowed: false,
    });
    expect(second.nextCursor).toBeNull();
  });

  it("batch deletion cannot cross the requested Project scope", async () => {
    const { store } = createStore();
    for (const projectId of ["prj_1", "prj_2"] as const) {
      await store.appendToolAudit({
        projectId,
        projectName: projectId,
        agentId: projectId,
        provider: "codex",
        toolName: projectId,
        allowed: true,
        reason: "no_allow_rules",
        matchedRuleId: null,
        deniedLayer: null,
        durationMs: 1,
      });
    }

    expect(
      await store.delete({
        scope: "project",
        projectId: "prj_1",
        kind: "tool_audit",
        recordIds: ["history-1", "history-2"],
      }),
    ).toEqual({ deletedCount: 1 });
    expect(
      (await store.list({ scope: "global", kind: "tool_audit" })).records.map(
        (record) => record.projectId,
      ),
    ).toEqual(["prj_2"]);
  });

  it("drops malformed external-proxy rows while preserving legacy RPC audit rows", async () => {
    const { directory, store } = createStore();
    const filePath = path.join(directory, "project-call-audit.jsonl");
    writeFileSync(
      filePath,
      [
        JSON.stringify({ kind: "external_proxy", malformed: "drop-me" }),
        JSON.stringify({
          timestamp: "2026-10-16T10:00:00.000Z",
          projectId: "prj_1",
          source: "agent_mcp",
          kind: "rpc",
          target: "mcp:paseo/list_agents",
          allowed: true,
          reason: "matched_allow",
          matchedRuleId: "allow-list",
          enforcement: "managed",
          durationMs: 1,
        }),
      ].join("\n"),
    );

    expect((await store.list({ scope: "global", kind: "external_proxy" })).records).toEqual([]);
    const persisted = readFileSync(filePath, "utf8");
    expect(persisted).not.toContain("drop-me");
    expect(persisted).toContain("mcp:paseo/list_agents");
  });
});
