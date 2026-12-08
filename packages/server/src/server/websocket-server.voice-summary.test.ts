import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { WebSocket } from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  WSOutboundMessageSchema,
  ServerInfoStatusPayloadSchema,
  type WSOutboundMessage,
  type SessionOutboundMessage,
} from "@getpaseo/protocol/messages";
import type { AgentManager } from "./agent/agent-manager.js";
import type { AgentStorage } from "./agent/agent-storage.js";
import type { DownloadTokenStore } from "./file-download/token-store.js";
import type { DaemonConfigStore } from "./daemon-config-store.js";
import type { WorkspaceAutoName } from "./workspace-auto-name.js";
import type { CheckoutDiffManager } from "./checkout-diff-manager.js";
import type { ScheduleService } from "./schedule/service.js";
import type { LarkChannelService } from "./channels/lark/lark-channel-service.js";
import { createStub } from "./test-utils/class-mocks.js";
import { createProviderSnapshotManagerStub } from "./test-utils/session-stubs.js";
import { VoiceAssistantWebSocketServer } from "./websocket-server.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).toReversed()) await close();
});

async function harness(service: LarkChannelService | null) {
  const home = await mkdtemp(path.join(tmpdir(), "b14-voice-ws-"));
  cleanup.push(() => rm(home, { recursive: true, force: true }));
  const http = createServer();
  const server = new VoiceAssistantWebSocketServer(
    http,
    pino({ level: "silent" }),
    "host-b14",
    createStub<AgentManager>({
      setAgentAttentionCallback() {},
      subscribe: () => () => {},
      getMetricsSnapshot: () => ({
        total: 0,
        byLifecycle: {},
        withActiveForegroundTurn: 0,
        timelineStats: { totalItems: 0, maxItemsPerAgent: 0 },
      }),
    }),
    createStub<AgentStorage>({}),
    createStub<DownloadTokenStore>({}),
    home,
    createStub<DaemonConfigStore>({ onApply: () => () => {}, onChange: () => () => {} }),
    null,
    { allowedOrigins: new Set(["*"]) },
    createStub<WorkspaceAutoName>({ scheduleForWorktree() {}, scheduleForDirectory() {} }),
    undefined,
    undefined,
    undefined,
    undefined,
    "b14-test",
    undefined,
    undefined,
    undefined,
    createStub<ScheduleService>({}),
    createStub<CheckoutDiffManager>({
      subscribe: () => {},
      scheduleRefreshForCwd: () => {},
      getMetrics: () => ({
        checkoutDiffTargetCount: 0,
        checkoutDiffSubscriptionCount: 0,
        checkoutDiffWatcherCount: 0,
        checkoutDiffFallbackRefreshTargetCount: 0,
      }),
      dispose: () => {},
    }),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    createProviderSnapshotManagerStub().manager,
    undefined,
    undefined,
    undefined,
    undefined,
    service,
  );
  cleanup.push(async () => {
    await server.close();
    if (http.listening)
      await new Promise<void>((resolve, reject) =>
        http.close((error) => {
          if (error) reject(error);
          else resolve();
        }),
      );
    expect(http.listening).toBe(false);
  });
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(0, "127.0.0.1", () => {
      http.off("error", reject);
      resolve();
    });
  });
  const address = http.address();
  if (!address || typeof address === "string") throw new Error("No isolated port");
  const socket = new WebSocket(`ws://127.0.0.1:${address.port}/ws`);
  const closed = new Promise<number>((resolve) => socket.once("close", (code) => resolve(code)));
  cleanup.push(async () => {
    if (socket.readyState === WebSocket.CLOSED) return;
    socket.close();
    await closed;
    expect(socket.readyState).toBe(WebSocket.CLOSED);
  });
  type HostMessage = Exclude<WSOutboundMessage, { type: "session" }> | SessionOutboundMessage;
  const received: HostMessage[] = [];
  socket.on("message", (data) => {
    const envelope = WSOutboundMessageSchema.parse(JSON.parse(data.toString()));
    received.push(envelope.type === "session" ? envelope.message : envelope);
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  const send = (message: unknown) => socket.send(JSON.stringify(message));
  const next = async <T extends HostMessage["type"]>(type: T) => {
    await vi.waitFor(() => expect(received.some((m) => m.type === type)).toBe(true), {
      timeout: 1000,
    });
    const index = received.findIndex((m) => m.type === type);
    return received.splice(index, 1)[0] as Extract<HostMessage, { type: T }>;
  };
  const hello = async () => {
    send({ type: "hello", clientId: "clid_b14_test", clientType: "cli", protocolVersion: 1 });
    const payload = ServerInfoStatusPayloadSchema.parse((await next("status")).payload);
    if (!payload.features) throw new Error("Host features missing from hello");
    return { ...payload, features: payload.features };
  };
  return { send, next, hello, closed };
}

describe("Formal Host voice summary registration", () => {
  it("announces owned capability at real hello and routes the registered RPCs", async () => {
    const list = vi.fn(() => []);
    const get = vi.fn(() => null);
    const cancel = vi.fn(() => null);
    const h = await harness(
      createStub<LarkChannelService>({
        supportsVoiceSummaries: () => true,
        listVoiceSummaries: list,
        getVoiceSummary: get,
        cancelVoiceSummary: cancel,
      }),
    );
    expect((await h.hello()).features.larkVoiceSummaries).toBe(true);
    for (const operation of ["list", "get", "cancel"] as const) {
      h.send({
        type: "session",
        message: {
          type: `channel.lark.voice_summary.${operation}.request`,
          requestId: operation,
          ...(operation === "list" ? { limit: 5 } : { actionId: "fixed" }),
        },
      });
      expect(
        (await h.next(`channel.lark.voice_summary.${operation}.response`)).payload,
      ).toMatchObject({ requestId: operation, error: null });
    }
    expect(list).toHaveBeenCalledWith(5);
    expect(get).toHaveBeenCalledWith("fixed");
    expect(cancel).toHaveBeenCalledWith("fixed");
  });

  it("does not advertise a missing service and returns a correlated unavailable error", async () => {
    const h = await harness(null);
    expect((await h.hello()).features.larkVoiceSummaries).toBe(false);
    h.send({
      type: "session",
      message: {
        type: "channel.lark.voice_summary.get.request",
        requestId: "missing",
        actionId: "fixed",
      },
    });
    expect((await h.next("channel.lark.voice_summary.get.response")).payload).toMatchObject({
      requestId: "missing",
      job: null,
      error: "capability_unavailable",
    });
  });

  it("does not advertise an unsupported service", async () => {
    const h = await harness(
      createStub<LarkChannelService>({
        supportsVoiceSummaries: () => false,
      }),
    );
    expect((await h.hello()).features.larkVoiceSummaries).toBe(false);
  });

  it("does not route a request before hello", async () => {
    const get = vi.fn();
    const h = await harness(
      createStub<LarkChannelService>({
        supportsVoiceSummaries: () => false,
        getVoiceSummary: get,
      }),
    );
    h.send({
      type: "session",
      message: {
        type: "channel.lark.voice_summary.get.request",
        requestId: "untrusted",
        actionId: "fixed",
      },
    });
    expect(await h.closed).toBe(4002);
    expect(get).not.toHaveBeenCalled();
  });
});
