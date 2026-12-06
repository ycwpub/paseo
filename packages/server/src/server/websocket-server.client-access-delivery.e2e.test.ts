import { afterEach, expect, test } from "vitest";
import { DaemonClient } from "../../../client/src/daemon-client.js";
import { createTestPaseoDaemon, type TestPaseoDaemon } from "./test-utils/paseo-daemon.js";

let daemon: TestPaseoDaemon | undefined;
const clients: DaemonClient[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  await daemon?.close();
});

test("client-access replies reach only the requesting modern source", async () => {
  daemon = await createTestPaseoDaemon({ agentClients: {} });
  const options = {
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    clientId: "client-access-owner",
    appVersion: "0.19.2",
    reconnect: { enabled: false },
  };
  const requester = new DaemonClient(options);
  const sibling = new DaemonClient(options);
  clients.push(requester, sibling);
  await requester.connect();
  await requester.fetchAgents({ subscribe: {} });
  await sibling.connect();
  await sibling.fetchAgents({ subscribe: {} });
  const siblingReplies: string[] = [];
  sibling.subscribeRawMessages((message) => {
    if (message.type.startsWith("daemon.client_access.")) siblingReplies.push(message.type);
  });

  const result = await requester.sendCorrelatedSessionRequest({
    requestId: "access-list-source",
    message: { type: "daemon.client_access.list.request" },
    responseType: "daemon.client_access.list.response",
    timeout: 2000,
  });
  expect(result.clients).toContainEqual(
    expect.objectContaining({ clientId: options.clientId, connected: true }),
  );
  expect(result.historyRetentionDays).toBe(30);
  const mutations = [
    {
      message: { type: "daemon.client_access.approve.request", clientId: "missing-client" },
      responseType: "daemon.client_access.approve.response",
    },
    {
      message: {
        type: "daemon.client_access.set_paused.request",
        clientId: "missing-client",
        paused: true,
      },
      responseType: "daemon.client_access.set_paused.response",
    },
    {
      message: { type: "daemon.client_access.delete.request", clientId: "missing-client" },
      responseType: "daemon.client_access.delete.response",
    },
    {
      message: {
        type: "daemon.client_access.history.delete.request",
        historyId: "missing-history",
      },
      responseType: "daemon.client_access.history.delete.response",
    },
  ] as const;
  for (const [index, mutation] of mutations.entries()) {
    const reply = await requester.sendCorrelatedSessionRequest({
      requestId: `access-mutation-source-${index}`,
      ...mutation,
      timeout: 2000,
    });
    expect(reply.success).toBe(false);
    expect(reply.error).toEqual(expect.any(String));
  }
  expect(siblingReplies).toEqual([]);
}, 30_000);
