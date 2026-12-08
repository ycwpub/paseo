import { expect, test } from "vitest";
import { WebSocket } from "ws";
import { DaemonClient, type WebSocketLike } from "@getpaseo/client";
import { createTestPaseoDaemon } from "../test-utils/paseo-daemon.js";

test("provider reports and disabled model API status remain readable through the real daemon", async () => {
  const daemon = await createTestPaseoDaemon({
    agentClients: {},
    mcpEnabled: false,
    relayEnabled: false,
  });
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    clientId: "usage-status",
    clientType: "cli",
    reconnect: { enabled: false },
    webSocketFactory: (url) => new WebSocket(url) as unknown as WebSocketLike,
  });
  try {
    await client.connect();
    expect(client.getLastServerInfoMessage()?.features?.usageSources).toBe(true);
    expect(await client.listUsageReports()).toMatchObject({ reports: [] });
    expect(client.getLastServerInfoMessage()?.features?.modelApi).toBe(true);
    expect(await client.getModelApiStatus()).toMatchObject({ enabled: false, view: null });
    expect(await client.listModelApiInvocations()).toMatchObject({ invocations: [] });
  } finally {
    await client.close();
    await daemon.close();
  }
}, 30_000);
