import { describe, expect, it } from "vitest";
import { ServerInfoStatusPayloadSchema, SessionInboundMessageSchema } from "../messages.js";
import { validateWSOutboundMessage } from "../validation/ws-outbound.js";
import {
  SecurityRequestHistoryDeleteRequestSchema,
  SecurityRequestHistoryListRequestSchema,
  SecurityRequestHistoryListResponseSchema,
} from "./request-history-rpc-schemas.js";

describe("security request history RPC schemas", () => {
  it("preserves the optional HTTP content opt-in in list requests", () => {
    const request = {
      type: "security.request_history.list.request",
      requestId: "content-opt-in",
      scope: "global",
      kind: "external_proxy",
      includeHttpRequestContent: true,
    };
    expect(SecurityRequestHistoryListRequestSchema.parse(request)).toMatchObject({
      includeHttpRequestContent: true,
    });
    expect(SessionInboundMessageSchema.parse(request)).toMatchObject({
      includeHttpRequestContent: true,
    });
    expect(
      SecurityRequestHistoryListRequestSchema.safeParse({
        ...request,
        includeHttpRequestContent: "true",
      }).success,
    ).toBe(false);
  });

  it("preserves optional HTTP content through wire and AOT validation with bounded previews", () => {
    const record = {
      id: "content-1",
      timestamp: "2026-10-26T12:00:00.000Z",
      projectId: null,
      projectName: null,
      kind: "external_proxy",
      requestType: {
        kind: "http",
        method: "PUT",
        protocol: "http",
        host: "example.com",
        port: 80,
        path: "/items",
      },
      allowed: true,
      reason: "all_layers_allowed",
      matchedRuleId: null,
      deniedLayer: null,
      durationMs: 0,
    };
    const content = {
      query: "page=1",
      body: '{"name":"item"}',
      contentType: "application/json",
      bodyBytes: 15,
      bodyStatus: "captured",
      truncated: false,
      redacted: false,
    };
    function response(httpRequestContent?: unknown) {
      return {
        type: "security.request_history.list.response",
        payload: {
          requestId: "content",
          records: [
            {
              ...record,
              ...(httpRequestContent === undefined ? {} : { httpRequestContent }),
            },
          ],
          summaries: [],
          nextCursor: null,
          retentionDays: 30,
          error: null,
        },
      };
    }
    expect(SecurityRequestHistoryListResponseSchema.safeParse(response()).success).toBe(true);
    expect(
      SecurityRequestHistoryListResponseSchema.parse(response(content)).payload.records[0],
    ).toMatchObject({ httpRequestContent: content });
    expect(
      validateWSOutboundMessage({ type: "session", message: response(content) }),
    ).toMatchObject({
      success: true,
      data: { message: { payload: { records: [{ httpRequestContent: content }] } } },
    });
    for (const [field, maximum] of [
      ["query", 16_384],
      ["body", 16_384],
      ["contentType", 256],
    ] as const) {
      expect(
        SecurityRequestHistoryListResponseSchema.safeParse(
          response({ ...content, [field]: "x".repeat(maximum + 1) }),
        ).success,
      ).toBe(false);
      expect(
        validateWSOutboundMessage({
          type: "session",
          message: response({ ...content, [field]: "x".repeat(maximum + 1) }),
        }).success,
      ).toBe(false);
    }
    for (const bodyStatus of ["empty", "binary", "encoded", "unavailable", "encrypted"]) {
      expect(
        SecurityRequestHistoryListResponseSchema.safeParse(
          response({ ...content, bodyStatus, body: null, bodyBytes: null }),
        ).success,
      ).toBe(true);
    }
  });

  it("preserves Project and Workspace filters through the session schema", () => {
    const request = {
      type: "security.request_history.list.request",
      requestId: "context-query",
      scope: "global",
      projectId: "prj_1",
      workspaceId: " ws_1 ",
      kind: "tool_audit",
    };
    expect(SessionInboundMessageSchema.parse(request)).toMatchObject({
      projectId: "prj_1",
      workspaceId: "ws_1",
    });
    expect(
      SecurityRequestHistoryListRequestSchema.safeParse({ ...request, workspaceId: " " }).success,
    ).toBe(false);
  });

  it("accepts global and Project-scoped list requests", () => {
    expect(
      SecurityRequestHistoryListRequestSchema.parse({
        type: "security.request_history.list.request",
        requestId: "req-global",
        scope: "global",
        kind: "external_proxy",
        limit: 50,
      }),
    ).toMatchObject({
      scope: "global",
      kind: "external_proxy",
      limit: 50,
    });

    expect(
      SecurityRequestHistoryListRequestSchema.parse({
        type: "security.request_history.list.request",
        requestId: "req-project",
        scope: "project",
        projectId: "prj_1",
        kind: "tool_audit",
      }),
    ).toMatchObject({
      scope: "project",
      projectId: "prj_1",
      kind: "tool_audit",
    });
  });

  it("accepts independent history and request-type page filters", () => {
    expect(
      SecurityRequestHistoryListRequestSchema.parse({
        type: "security.request_history.list.request",
        requestId: "req-history-filtered",
        scope: "global",
        kind: "tool_audit",
        view: "history",
        query: "git status",
        fromTimestamp: "2026-10-01T00:00:00.000Z",
        toTimestamp: "2026-10-22T23:59:59.999Z",
        limit: 20,
      }),
    ).toMatchObject({
      view: "history",
      query: "git status",
      fromTimestamp: "2026-10-01T00:00:00.000Z",
      toTimestamp: "2026-10-22T23:59:59.999Z",
      limit: 20,
    });

    expect(
      SecurityRequestHistoryListRequestSchema.parse({
        type: "security.request_history.list.request",
        requestId: "req-types-filtered",
        scope: "project",
        projectId: "prj_1",
        kind: "tool_audit",
        view: "types",
        query: "Read",
        limit: 10,
      }),
    ).toMatchObject({
      view: "types",
      query: "Read",
      limit: 10,
    });
  });

  it("keeps Project id optional on the pure wire schema for compatibility", () => {
    expect(
      SecurityRequestHistoryListRequestSchema.safeParse({
        type: "security.request_history.list.request",
        requestId: "req-project",
        scope: "project",
        kind: "tool_audit",
      }).success,
    ).toBe(true);
    expect(
      SecurityRequestHistoryListRequestSchema.safeParse({
        type: "security.request_history.list.request",
        requestId: "req-global",
        scope: "global",
        projectId: "prj_1",
        kind: "tool_audit",
      }).success,
    ).toBe(true);
  });

  it("accepts batch deletion with explicit literal request type", () => {
    const request = {
      type: "security.request_history.delete.request" as const,
      requestId: "req-delete",
      scope: "project" as const,
      projectId: "prj_1",
      kind: "external_proxy" as const,
      recordIds: ["history-1", "history-2"],
    };
    expect(SecurityRequestHistoryDeleteRequestSchema.parse(request)).toMatchObject({
      recordIds: ["history-1", "history-2"],
    });
    expect(SessionInboundMessageSchema.parse(request)).toMatchObject({
      type: "security.request_history.delete.request",
      recordIds: ["history-1", "history-2"],
    });
  });

  it("keeps the capability optional for older daemon payloads", () => {
    const contentHost = {
      status: "server_info",
      serverId: "content-host",
      features: { securityRequestHistoryContent: true },
    };
    expect(
      ServerInfoStatusPayloadSchema.parse(contentHost).features?.securityRequestHistoryContent,
    ).toBe(true);
    expect(
      validateWSOutboundMessage({
        type: "session",
        message: { type: "status", payload: contentHost },
      }),
    ).toMatchObject({
      success: true,
      data: { message: { payload: { features: { securityRequestHistoryContent: true } } } },
    });
    const oldHost = ServerInfoStatusPayloadSchema.parse({
      status: "server_info",
      serverId: "server-old",
      features: { securityRequestHistory: true },
    });
    expect(oldHost.features?.securityRequestHistoryContextFilters).toBeUndefined();
    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "server-new",
        features: { securityRequestHistory: true, securityRequestHistoryContextFilters: true },
      }).features?.securityRequestHistoryContextFilters,
    ).toBe(true);
    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "server-old",
        features: {},
      }).features?.securityRequestHistory,
    ).toBeUndefined();
    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "server-new",
        features: { securityRequestHistory: true, toolCommandMatchModes: true },
      }).features?.securityRequestHistory,
    ).toBe(true);
    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "server-new",
        features: { securityRequestHistory: true, toolCommandMatchModes: true },
      }).features?.toolCommandMatchModes,
    ).toBe(true);
  });

  it("parses normalized HTTP and tool records and summaries", () => {
    const response = SecurityRequestHistoryListResponseSchema.parse({
      type: "security.request_history.list.response",
      payload: {
        requestId: "req-list",
        records: [
          {
            id: "http-1",
            timestamp: "2026-10-16T10:00:00.000Z",
            projectId: "prj_1",
            projectName: "支付项目",
            kind: "external_proxy",
            requestType: {
              kind: "http",
              method: "GET",
              protocol: "https",
              host: "api.example.com",
              port: 443,
              path: "/v1/orders",
            },
            allowed: true,
            reason: "all_layers_allowed",
            matchedRuleId: null,
            deniedLayer: null,
            durationMs: 4,
          },
          {
            id: "tool-1",
            timestamp: "2026-10-16T09:00:00.000Z",
            projectId: null,
            projectName: null,
            agentId: "agent-1",
            kind: "tool_audit",
            requestType: {
              kind: "tool",
              provider: "codex",
              toolName: "exec_command",
            },
            allowed: false,
            reason: "matched_deny",
            matchedRuleId: "deny-shell",
            deniedLayer: "global_tool_audit",
            durationMs: 2,
          },
        ],
        summaries: [
          {
            requestType: {
              kind: "http",
              method: "GET",
              protocol: "https",
              host: "api.example.com",
              port: 443,
              path: "/v1/orders",
            },
            count: 3,
            latestTimestamp: "2026-10-16T10:00:00.000Z",
            latestProjectId: "prj_1",
            latestProjectName: "支付项目",
            latestAllowed: true,
          },
        ],
        nextCursor: null,
        retentionDays: 30,
        error: null,
      },
    });

    expect(response.payload.records).toHaveLength(2);
    expect(response.payload.summaries[0]?.count).toBe(3);
  });
});
