import { setImmediate as nextTurn } from "node:timers/promises";
import { expect, test, vi } from "vitest";
import { WebSocket } from "ws";
import { CLIENT_CAPS } from "@getpaseo/protocol/client-capabilities";
import { createNodeDeflateRawCodec } from "@getpaseo/protocol/node-frame-codec";
import { Session } from "../session.js";
import { VoiceAssistantWebSocketServer } from "../websocket-server.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestPaseoDaemon } from "../test-utils/paseo-daemon.js";
import { getUsageLedger } from "./usage-runtime.js";

async function launch() {
  const accepting = vi.spyOn(VoiceAssistantWebSocketServer.prototype, "beginAcceptingConnections");
  try {
    const daemon = await createTestPaseoDaemon({
      agentClients: {},
      mcpEnabled: false,
      relayEnabled: false,
      pluginsEnabled: false,
    });
    const host = accepting.mock.contexts[0]!;
    const ledger = getUsageLedger(host)!;
    return { daemon, host, ledger };
  } finally {
    accepting.mockRestore();
  }
}
function connect(port: number, clientId = "boundary") {
  return new DaemonClient({
    url: `ws://127.0.0.1:${port}/ws`,
    clientId,
    clientType: "cli",
    reconnect: { enabled: false },
  });
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

test.each([false, true])(
  "first authenticated readiness is plaintext and preserves the hello permission ceiling (compression=%s)",
  async (compressed) => {
    const { daemon } = await launch();
    const socket = new WebSocket(`ws://127.0.0.1:${daemon.port}/ws`);
    try {
      const firstFrame = new Promise<{ data: Buffer; binary: boolean }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("未收到首次握手确认")), 5000);
        socket.once("message", (data, binary) => {
          clearTimeout(timer);
          resolve({ data: Buffer.from(data as Buffer), binary });
        });
        socket.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
      });
      await new Promise<void>((resolve, reject) => {
        socket.once("open", resolve);
        socket.once("error", reject);
      });
      socket.send(
        JSON.stringify({
          type: "hello",
          clientId: `plaintext-readiness-${compressed}`,
          clientType: "cli",
          protocolVersion: 1,
          sessionPermissions: ["workspace.read"],
          capabilities: {
            [CLIENT_CAPS.ownedSubscriptions]: true,
            [CLIENT_CAPS.binaryChunkingV1]: true,
            ...(compressed ? { [CLIENT_CAPS.frameCodecs]: [createNodeDeflateRawCodec().id] } : {}),
          },
        }),
      );
      const { data, binary } = await firstFrame;
      expect(binary).toBe(false);
      const envelope = JSON.parse(data.toString());
      expect(envelope).toMatchObject({
        type: "session",
        message: {
          type: "status",
          payload: { status: "server_info", permissions: ["workspace.read"] },
        },
      });
      expect(envelope.message.payload.serverId).toBe(daemon.daemon.getServerId());
    } finally {
      socket.terminate();
      await daemon.close();
    }
  },
);

test("physical authenticated readiness waits for activation; equal-time commits after it stay live", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 11, 2, 12));
  const { daemon, host, ledger } = await launch();
  const client = connect(daemon.port);
  const captured = deferred();
  const release = deferred();
  const original = ledger.getBudgetAlerts.bind(ledger);
  const activation = vi.spyOn(ledger, "getBudgetAlerts").mockImplementationOnce(async () => {
    const snapshot = await original();
    captured.resolve();
    await release.promise;
    return snapshot;
  });
  try {
    await ledger.setBudget({ amountUsd: 1, thresholds: [10, 20] });
    await ledger.begin({ invocationId: "old", agentId: "a", provider: "p" });
    await ledger.finish("old", "completed", { totalCostUsd: 0.1 });
    let ready = false;
    const pending = client.connect().then(() => {
      ready = true;
      return undefined;
    });
    await captured.promise;
    await nextTurn();
    expect(ready).toBe(false);
    expect(client.supportsUsageLiveAlerts()).toBe(false);
    expect(host.listTrustedSessions()).toHaveLength(1);
    await ledger.begin({ invocationId: "new", agentId: "a", provider: "p" });
    await ledger.finish("new", "completed", { totalCostUsd: 0.1 });
    release.resolve();
    await pending;
    expect(client.supportsUsageLiveAlerts()).toBe(true);
    const history = await client.listUsageBudgetAlerts();
    const live = await client.listUsageLiveBudgetAlerts();
    expect(history.alerts).toHaveLength(2);
    expect(live.live).toBe(true);
    expect(live.alerts).toHaveLength(1);
    const old = history.alerts.find((alert) => alert.id !== live.alerts[0]!.id)!;
    expect(old.createdAt).toBe(live.alerts[0]!.createdAt);
    expect(await client.claimUsageLiveBudgetAlert(old.id)).toMatchObject({ alert: null });
    const claimed = await client.claimUsageLiveBudgetAlert(live.alerts[0]!.id);
    expect(claimed.alert?.status).toBe("unknown");
    expect(
      (await ledger.getBudgetAlerts()).find((alert) => alert.id === claimed.alert!.id)?.status,
    ).toBe("unknown");
    await client.completeUsageBudgetAlert(claimed.alert!.id, "presented");
  } finally {
    release.resolve();
    await client.close();
    activation.mockRestore();
    clock.mockRestore();
    await daemon.close();
  }
});

test("physical reconnect renews a retained Session boundary and cannot complete old-source permission", async () => {
  const { daemon, host, ledger } = await launch();
  const first = connect(daemon.port);
  const replacement = connect(daemon.port);
  const detached = vi.spyOn(Session.prototype, "detachUsageSource");
  try {
    await ledger.setBudget({ amountUsd: 1, thresholds: [10, 20] });
    await first.connect();
    const [session] = host.listTrustedSessions();
    await ledger.begin({ invocationId: "live", agentId: "a", provider: "p" });
    await ledger.finish("live", "completed", { totalCostUsd: 0.1 });
    const [live] = (await first.listUsageLiveBudgetAlerts()).alerts;
    await first.claimUsageLiveBudgetAlert(live!.id);
    await first.close();
    await vi.waitFor(() => expect(detached).toHaveBeenCalled());
    await ledger.begin({ invocationId: "offline", agentId: "a", provider: "p" });
    await ledger.finish("offline", "completed", { totalCostUsd: 0.1 });
    await replacement.connect();
    expect(host.listTrustedSessions()).toEqual([session]);
    expect((await replacement.listUsageBudgetAlerts()).alerts).toHaveLength(2);
    expect((await replacement.listUsageLiveBudgetAlerts()).alerts).toEqual([]);
    await expect(replacement.completeUsageBudgetAlert(live!.id, "presented")).rejects.toThrow(
      "live claim",
    );
    expect((await ledger.getBudgetAlerts()).find((alert) => alert.id === live!.id)?.status).toBe(
      "unknown",
    );
  } finally {
    await first.close();
    await replacement.close();
    detached.mockRestore();
    await daemon.close();
  }
});

test("a failed physical activation closes without readiness; reconnect excludes its offline gap", async () => {
  const { daemon, ledger } = await launch();
  const first = connect(daemon.port);
  const replacement = connect(daemon.port);
  const activation = vi
    .spyOn(ledger, "getBudgetAlerts")
    .mockRejectedValueOnce(new Error("read failed"));
  try {
    await expect(first.connect()).rejects.toThrow();
    expect(first.supportsUsageLiveAlerts()).toBe(false);
    expect(first.getLastServerInfoMessage()).toBeNull();
    await ledger.setBudget({ amountUsd: 1, thresholds: [10] });
    await ledger.begin({ invocationId: "offline", agentId: "a", provider: "p" });
    await ledger.finish("offline", "completed", { totalCostUsd: 0.1 });
    await replacement.connect();
    expect(replacement.supportsUsageLiveAlerts()).toBe(true);
    expect((await replacement.listUsageBudgetAlerts()).alerts).toHaveLength(1);
    expect((await replacement.listUsageLiveBudgetAlerts()).alerts).toEqual([]);
  } finally {
    await first.close();
    await replacement.close();
    activation.mockRestore();
    await daemon.close();
  }
});
