import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { SecurityRequestHistorySession } from "./security-request-history-session.js";
import { SecurityRequestHistoryStore } from "./security-request-history-store.js";

async function createFixture() {
  const directory = mkdtempSync(path.join(tmpdir(), "paseo-security-history-session-"));
  let nextId = 0;
  const historyStore = new SecurityRequestHistoryStore({
    directory,
    now: () => new Date("2026-10-16T12:00:00.000Z"),
    idFactory: () => `history-${++nextId}`,
  });
  await historyStore.appendToolAudit({
    projectId: "prj_1",
    projectName: "项目一",
    workspaceId: "ws_1",
    agentId: "agent-1",
    provider: "codex",
    toolName: "exec_command",
    allowed: false,
    reason: "matched_deny",
    matchedRuleId: "deny-shell",
    deniedLayer: "project_tool_audit",
    durationMs: 2,
  });
  await historyStore.appendToolAudit({
    projectId: "prj_2",
    projectName: "项目二",
    workspaceId: "ws_2",
    agentId: "agent-2",
    provider: "claude",
    toolName: "Read",
    allowed: true,
    reason: "all_layers_allowed",
    matchedRuleId: null,
    deniedLayer: null,
    durationMs: 1,
  });
  const messages: SessionOutboundMessage[] = [];
  const session = new SecurityRequestHistorySession({
    historyStore,
    projectRegistry: {
      get: async (projectId: string) =>
        projectId === "prj_1" || projectId === "prj_2" ? { projectId, archivedAt: null } : null,
    },
    emit: (message) => messages.push(message),
  });
  return { historyStore, messages, session };
}

describe("SecurityRequestHistorySession", () => {
  it("returns HTTP content only to clients that explicitly request it", async () => {
    const { historyStore, session, messages } = await createFixture();
    await historyStore.appendExternalProxy({
      projectId: "prj_1",
      projectName: "项目一",
      source: "agent_process",
      url: "http://example.com/orders",
      method: "PUT",
      allowed: true,
      reason: "policy_disabled",
      matchedRuleId: null,
      deniedLayer: null,
      durationMs: 1,
      httpRequestContent: {
        query: "",
        body: '{"order":"123"}',
        contentType: "application/json",
        bodyBytes: 15,
        bodyStatus: "captured",
        truncated: false,
        redacted: false,
      },
    });
    for (const includeHttpRequestContent of [undefined, true]) {
      await session.handleList({
        type: "security.request_history.list.request",
        requestId: "content",
        scope: "project",
        projectId: "prj_1",
        kind: "external_proxy",
        view: "history",
        ...(includeHttpRequestContent ? { includeHttpRequestContent } : {}),
      });
    }
    const responses = messages.map((message) =>
      message.type === "security.request_history.list.response" ? message.payload.records : [],
    );
    expect(responses[0]?.[0]).not.toHaveProperty("httpRequestContent");
    expect(responses[1]?.[0]?.httpRequestContent?.body).toBe('{"order":"123"}');
  });

  it.each([
    { scope: "global", projectId: "prj_1" },
    { scope: "global", workspaceId: "ws_1" },
    { scope: "global", projectId: "prj_1", workspaceId: "ws_1" },
    { scope: "project", projectId: "prj_1", workspaceId: "ws_1" },
  ] as const)("honors context filters %j", async (filters) => {
    const { messages, session } = await createFixture();
    await session.handleList({
      type: "security.request_history.list.request",
      requestId: "list-context",
      kind: "tool_audit",
      view: "history",
      ...filters,
    });
    expect(messages[0]).toMatchObject({
      payload: { records: [{ projectId: "prj_1", workspaceId: "ws_1" }], error: null },
    });
  });

  it("permits global queries for removed Projects but keeps Project scope validation", async () => {
    const { historyStore, messages, session } = await createFixture();
    await historyStore.appendToolAudit({
      projectId: "removed",
      projectName: "历史项目",
      workspaceId: "ws_1",
      provider: "traecli",
      toolName: "Bash",
      allowed: true,
      reason: "all_layers_allowed",
      matchedRuleId: null,
      deniedLayer: null,
      durationMs: 1,
    });
    for (const scope of ["global", "project"] as const) {
      await session.handleList({
        type: "security.request_history.list.request",
        requestId: scope,
        scope,
        projectId: "removed",
        workspaceId: "ws_1",
        kind: "tool_audit",
      });
    }
    expect(messages[0]).toMatchObject({
      payload: { records: [{ projectId: "removed", workspaceId: "ws_1" }], error: null },
    });
    expect(messages[1]).toMatchObject({
      payload: { records: [], error: "Project removed 不存在" },
    });
    await session.handleList({
      type: "security.request_history.list.request",
      requestId: "cross-project",
      scope: "project",
      projectId: "prj_1",
      workspaceId: "ws_2",
      kind: "tool_audit",
    });
    expect(messages[2]).toMatchObject({ payload: { records: [], error: null } });
  });

  it("lists only the requested Project and returns retention metadata", async () => {
    const { messages, session } = await createFixture();
    await session.handleList({
      type: "security.request_history.list.request",
      requestId: "list-1",
      scope: "project",
      projectId: "prj_1",
      kind: "tool_audit",
    });

    expect(messages).toEqual([
      {
        type: "security.request_history.list.response",
        payload: {
          requestId: "list-1",
          records: [expect.objectContaining({ projectId: "prj_1" })],
          summaries: [expect.objectContaining({ count: 1 })],
          nextCursor: null,
          retentionDays: 30,
          error: null,
        },
      },
    ]);
  });

  it("rejects a Project-scoped request without a valid Project", async () => {
    const { messages, session } = await createFixture();
    await session.handleList({
      type: "security.request_history.list.request",
      requestId: "list-missing",
      scope: "project",
      projectId: "prj_missing",
      kind: "tool_audit",
    });

    expect(messages[0]).toMatchObject({
      type: "security.request_history.list.response",
      payload: {
        requestId: "list-missing",
        records: [],
        summaries: [],
        error: "Project prj_missing 不存在",
      },
    });
  });

  it("forwards independent-page filters to the history store", async () => {
    const { messages, session } = await createFixture();
    await session.handleList({
      type: "security.request_history.list.request",
      requestId: "list-filtered",
      scope: "global",
      kind: "tool_audit",
      view: "history",
      query: "Read",
      fromTimestamp: "2026-10-16T00:00:00.000Z",
      toTimestamp: "2026-10-16T23:59:59.999Z",
      limit: 10,
    });

    expect(messages[0]).toMatchObject({
      type: "security.request_history.list.response",
      payload: {
        requestId: "list-filtered",
        records: [
          {
            requestType: {
              provider: "claude",
              toolName: "Read",
            },
          },
        ],
        summaries: [],
        nextCursor: null,
        error: null,
      },
    });
  });

  it("batch deletion remains constrained to the requested Project", async () => {
    const { historyStore, messages, session } = await createFixture();
    await session.handleDelete({
      type: "security.request_history.delete.request",
      requestId: "delete-1",
      scope: "project",
      projectId: "prj_1",
      kind: "tool_audit",
      recordIds: ["history-1", "history-2"],
    });

    expect(messages[0]).toEqual({
      type: "security.request_history.delete.response",
      payload: {
        requestId: "delete-1",
        deletedCount: 1,
        error: null,
      },
    });
    expect(
      (await historyStore.list({ scope: "global", kind: "tool_audit" })).records.map(
        (record) => record.projectId,
      ),
    ).toEqual(["prj_2"]);
  });
});
