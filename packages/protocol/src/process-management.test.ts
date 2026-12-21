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
      { type: "system-disk-scan" },
      { type: "system-disk-scan", refresh: true },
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
    expect(
      ServerInfoStatusPayloadSchema.parse({
        ...status,
        features: { systemProcesses: true, systemResources: true },
      }).features?.systemResources,
    ).toBe(true);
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
                {
                  pid: 42,
                  application: "node",
                  protocol: "TCP",
                  address: "127.0.0.1",
                  port: 8791,
                  system: false,
                },
              ],
              checkedAt: "2026-12-15T00:00:00Z",
              portError: null,
              processError: "信号已发送，但刷新失败",
              killResult: { pid: 42, signal: "SIGTERM" },
              host: { hostname: "dev", platform: "darwin", arch: "arm64" },
              cpu: {
                usagePercent: 12.5,
                coreCount: 2,
                cores: [
                  { index: 0, usagePercent: 10 },
                  { index: 1, usagePercent: 15 },
                ],
                loadAverage: [0.5, 0.4, 0.3],
                memoryTotalBytes: 1024,
                memoryAvailableBytes: 512,
                uptimeSeconds: 3600,
              },
              disk: {
                volumes: [
                  {
                    filesystem: "/dev/disk1s1",
                    mountPoint: "/",
                    totalBytes: 2048,
                    usedBytes: 1024,
                    availableBytes: 1024,
                    usagePercent: 50,
                  },
                ],
              },
              diskError: null,
            },
            diskScan: {
              scannedAt: "2026-12-15T00:00:00Z",
              scanError: null,
              suggestions: [
                {
                  id: "paseo-cache",
                  category: "paseo-cache",
                  path: "/home/tester/.paseo/cache",
                  sizeBytes: 2048,
                  risk: "safe",
                },
              ],
            },
          },
        },
      },
    };
    expect(validateWSOutboundMessage(envelope)).toMatchObject({ success: true, data: envelope });
  });
});
