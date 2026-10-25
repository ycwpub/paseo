import { afterEach, expect, test } from "vitest";
import { z } from "zod";
import { DaemonClient, type DaemonTransport } from "./daemon-client";

function createTransportFixture() {
  const sent: Array<string | Uint8Array | ArrayBuffer> = [];
  let onMessage: (data: unknown) => void = () => {};
  let onOpen: () => void = () => {};
  const transport: DaemonTransport = {
    send: (data) => {
      sent.push(data);
      if (typeof data === "string" && JSON.parse(data).type === "ping") {
        onMessage(JSON.stringify({ type: "pong" }));
      }
    },
    close: () => {},
    onMessage: (handler) => {
      onMessage = handler;
      return () => {};
    },
    onOpen: (handler) => {
      onOpen = handler;
      return () => {};
    },
    onClose: () => () => {},
    onError: () => () => {},
  };
  return {
    sent,
    transport,
    open: () => {
      onOpen();
      onMessage(
        JSON.stringify({
          type: "session",
          message: {
            type: "status",
            payload: {
              status: "server_info",
              serverId: "server-security-history",
              hostname: null,
              version: null,
            },
          },
        }),
      );
      sent.length = 0;
    },
    respond: (message: unknown) =>
      onMessage(
        JSON.stringify({
          type: "session",
          message,
        }),
      ),
  };
}

function parseSentMessage(data: string | Uint8Array | ArrayBuffer | undefined) {
  if (typeof data !== "string") throw new Error("Expected string frame");
  return z
    .object({
      type: z.literal("session"),
      message: z.record(z.string(), z.unknown()),
    })
    .parse(JSON.parse(data)).message;
}

const clients: DaemonClient[] = [];

afterEach(async () => {
  await Promise.all(clients.map((client) => client.close()));
  clients.length = 0;
});

test.each([false, true])(
  "sends history filters with HTTP content opt-in %s",
  async (includeHttpRequestContent) => {
    const fixture = createTransportFixture();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_security_history_filter_test",
      reconnect: { enabled: false },
      transportFactory: () => fixture.transport,
    });
    clients.push(client);
    const connectPromise = client.connect();
    fixture.open();
    await connectPromise;

    const listPromise = client.listSecurityRequestHistory({
      requestId: "req-security-history",
      scope: "global",
      projectId: "prj_1",
      workspaceId: "ws_1",
      kind: "tool_audit",
      view: "history",
      query: "git status",
      fromTimestamp: "2026-10-01T00:00:00.000Z",
      toTimestamp: "2026-10-22T23:59:59.999Z",
      limit: 20,
      ...(includeHttpRequestContent ? { includeHttpRequestContent } : {}),
    });
    expect(parseSentMessage(fixture.sent[0])).toEqual({
      type: "security.request_history.list.request",
      requestId: "req-security-history",
      scope: "global",
      projectId: "prj_1",
      workspaceId: "ws_1",
      kind: "tool_audit",
      view: "history",
      query: "git status",
      fromTimestamp: "2026-10-01T00:00:00.000Z",
      toTimestamp: "2026-10-22T23:59:59.999Z",
      limit: 20,
      ...(includeHttpRequestContent ? { includeHttpRequestContent } : {}),
    });

    const records = includeHttpRequestContent
      ? [
          {
            id: "content",
            timestamp: "2026-10-26T00:00:00.000Z",
            projectId: "prj_1",
            projectName: "Project",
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
            httpRequestContent: {
              query: "",
              body: '{"order":"123"}',
              bodyStatus: "captured",
              bodyBytes: 15,
              contentType: "application/json",
              truncated: false,
              redacted: false,
            },
          },
        ]
      : [];
    fixture.respond({
      type: "security.request_history.list.response",
      payload: {
        requestId: "req-security-history",
        records,
        summaries: [],
        nextCursor: null,
        retentionDays: 30,
        error: null,
      },
    });
    await expect(listPromise).resolves.toMatchObject({
      requestId: "req-security-history",
      records,
    });
  },
);
