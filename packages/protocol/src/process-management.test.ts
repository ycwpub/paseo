import { describe, expect, it } from "vitest";
import { validateWSOutboundMessage } from "./validation/ws-outbound.js";
import {
  ProcessManagementRequestSchema,
  ProcessManagementResponseSchema,
  ProcessConfigSchema,
} from "./process-management.js";
import {
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
  ServerInfoStatusPayloadSchema,
} from "./messages.js";

describe("process management contract", () => {
  it("accepts all actions through session envelopes without injecting defaults", () => {
    const config = {
      name: "HTTP",
      command: "node server.js",
      cwd: "/tmp",
      port: 18991,
      autoStart: false,
      autoRestart: false,
      kind: "command",
      startupTimeoutMs: 1000,
      stopTimeoutMs: 1000,
    };
    expect(ProcessConfigSchema.parse(config)).toEqual(config);
    for (const action of [
      { type: "list" },
      { type: "system-list" },
      { type: "system-kill", pid: 42, identityToken: "a".repeat(64), signal: "SIGTERM" },
      { type: "save", config },
      ...["remove", "start", "stop", "restart", "takeover"].map((type) => ({ type, id: "http" })),
      { type: "logs", id: "http", cursor: "0", limit: 10 },
    ]) {
      const request = { type: "process_management.manage.request", requestId: "r1", action };
      expect(ProcessManagementRequestSchema.parse(request)).toEqual(request);
      expect(SessionInboundMessageSchema.parse(request)).toEqual(request);
    }
    const response = {
      type: "process_management.manage.response",
      payload: {
        requestId: "r1",
        result: { processes: [], capabilities: { autoStart: true, platform: "darwin" } },
        error: null,
      },
    };
    expect(ProcessManagementResponseSchema.parse(response)).toEqual(response);
    expect(SessionOutboundMessageSchema.parse(response)).toEqual(response);
    expect(
      ServerInfoStatusPayloadSchema.parse({ status: "server_info", serverId: "s", features: {} })
        .features?.processManagement,
    ).toBeUndefined();
    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "s",
        features: { processManagement: true },
      }).features?.processManagement,
    ).toBe(true);
  });
  it("rejects invalid ports, paths and limits", () => {
    expect(
      ProcessManagementRequestSchema.safeParse({
        type: "process_management.manage.request",
        requestId: "r",
        action: { type: "logs", id: "../bad", limit: 0 },
      }).success,
    ).toBe(false);
  });
  it("negotiates system inspection independently from configured service management", () => {
    const status = {
      status: "server_info",
      serverId: "s",
      features: { processManagement: true, systemProcesses: true },
    };
    expect(ServerInfoStatusPayloadSchema.parse(status).features).toMatchObject({
      systemProcesses: true,
    });
    expect(
      ServerInfoStatusPayloadSchema.parse({ ...status, features: { processManagement: true } })
        .features,
    ).not.toHaveProperty("systemProcesses");
  });
  it("rejects dangerous system targets, unsupported signals and missing identity", () => {
    for (const action of [
      { type: "system-kill", pid: 1, identityToken: "a".repeat(64), signal: "SIGKILL" },
      { type: "system-kill", pid: 42, signal: "SIGKILL" },
      { type: "system-kill", pid: 42, identityToken: "a".repeat(64), signal: "SIGSTOP" },
    ])
      expect(
        ProcessManagementRequestSchema.safeParse({
          type: "process_management.manage.request",
          requestId: "bad",
          action,
        }).success,
      ).toBe(false);
  });
  it("retains system inspection in compiled outbound validation", () => {
    const envelope = {
      type: "session",
      message: {
        type: "process_management.manage.response",
        payload: {
          requestId: "system",
          error: null,
          result: {
            processes: [],
            capabilities: { autoStart: true, platform: "darwin", systemProcesses: true },
            system: {
              processes: [],
              ports: [
                { pid: 42, application: "node", protocol: "TCP", address: "127.0.0.1", port: 8791 },
              ],
              checkedAt: "2026-12-15T00:00:00Z",
              portError: null,
              processError: "信号已发送，但刷新失败",
              killResult: { pid: 42, signal: "SIGTERM" },
            },
          },
        },
      },
    };
    expect(validateWSOutboundMessage(envelope)).toMatchObject({ success: true, data: envelope });
  });
});
