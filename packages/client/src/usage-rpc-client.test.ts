import { afterEach, expect, it, vi } from "vitest";
import { DaemonClient, type DaemonTransport } from "./daemon-client.js";
import { UsageRpcClient } from "./usage-rpc-client.js";
import type { FeatureRpcRequest } from "./daemon-resource-rpc-client.js";

const clients: DaemonClient[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  vi.useRealTimers();
});

async function connect(features?: Record<string, boolean>) {
  const sent: Array<Record<string, unknown>> = [];
  let receive: (data: unknown) => void = () => {};
  let open: () => void = () => {};
  const transport: DaemonTransport = {
    send(data) {
      if (typeof data !== "string") return;
      const frame = JSON.parse(data);
      if (frame.type === "ping") receive(JSON.stringify({ type: "pong" }));
      if (frame.type === "session") sent.push(frame.message);
    },
    close: () => {},
    onMessage(handler) {
      receive = handler;
      return () => {};
    },
    onOpen(handler) {
      open = handler;
      return () => {};
    },
    onClose: () => () => {},
    onError: () => () => {},
  };
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "usage-test",
    reconnect: { enabled: false },
    transportFactory: () => transport,
  });
  clients.push(client);
  const ready = client.connect();
  open();
  receive(
    JSON.stringify({
      type: "session",
      message: {
        type: "status",
        payload: {
          status: "server_info",
          serverId: "usage-server",
          hostname: null,
          version: null,
          ...(features ? { features } : {}),
        },
      },
    }),
  );
  await ready;
  sent.length = 0;
  return {
    client,
    sent,
    respond(message: unknown) {
      receive(JSON.stringify({ type: "session", message }));
    },
  };
}

it.each([undefined, { usageAnalytics: false }])(
  "rejects unsupported capability %j without wire fallback",
  async (features) => {
    const { client, sent } = await connect(features);
    await expect(client.getUsageBudget()).rejects.toThrow("usageAnalytics");
    expect(sent).toEqual([]);
  },
);

it("preserves exact request ID, typed alert results and transport errors", async () => {
  const { client, sent, respond } = await connect({ usageAnalytics: true });
  expect(client.getLastServerInfoMessage()?.features?.usageAnalytics).toBe(true);
  const result = client.listUsageBudgetAlerts({ requestId: "alerts", timeout: 2345 });
  expect(sent).toEqual([{ type: "usage.alerts.list.request", requestId: "alerts" }]);
  respond({ type: "usage.alerts.list.response", payload: { requestId: "other", alerts: [] } });
  respond({ type: "usage.alerts.list.response", payload: { requestId: "alerts", alerts: [] } });
  await expect(result).resolves.toEqual({ requestId: "alerts", alerts: [] });
  const failure = client.queryUsage({ from: 0, to: 1 }, { requestId: "bad" });
  respond({
    type: "rpc_error",
    payload: {
      requestId: "bad",
      requestType: "usage.analytics.query.request",
      code: "handler_error",
      error: "ledger failed",
    },
  });
  await expect(failure).rejects.toThrow("ledger failed");
});

it("uses the requested timeout rather than a feature default", async () => {
  vi.useFakeTimers();
  const { client } = await connect({ usageAnalytics: true });
  const result = client.getUsageBudget({ requestId: "timeout", timeout: 37 });
  const rejected = expect(result).rejects.toThrow(/timed out|timeout/i);
  await vi.advanceTimersByTimeAsync(38);
  await rejected;
});

it("validates bounded queries locally and rejects malformed typed response payloads", async () => {
  const { client, sent, respond } = await connect({ usageAnalytics: true });
  await expect(client.queryUsage({ from: 2, to: 1 })).rejects.toThrow();
  expect(sent).toEqual([]);
  const result = client.listUsageBudgetAlerts({ requestId: "invalid", timeout: 20 });
  respond({ type: "usage.alerts.list.response", payload: { requestId: "invalid", alerts: "bad" } });
  await expect(result).rejects.toThrow();
});

it("uses canonical payload validation for every budget and notification RPC with exact options", async () => {
  const budget = {
    config: null,
    period: "2026-12",
    actualCostUsd: 0,
    monthlyAggregates: [],
    coverage: {
      trackingStartedAt: 0,
      retainedFrom: null,
      historicalCoverageComplete: false,
      pricedRows: 0,
      unpricedRows: 0,
      unknownRows: 0,
      costCoverageComplete: false,
    },
  };
  const alertId = "123e4567-e89b-42d3-a456-426614174000";
  const send: FeatureRpcRequest = vi.fn(async ({ requestId, message }) => {
    if (message.type.startsWith("usage.budget.")) return { requestId, budget };
    if (message.type === "usage.alerts.claim.request") return { requestId, alert: null };
    if (message.type === "usage.alerts.complete.request") return { requestId, completed: true };
    return { requestId, alerts: [] };
  });
  const client = new UsageRpcClient(send, () => true);
  const options = { requestId: "exact", timeout: 4321 };
  await expect(client.getUsageBudget(options)).resolves.toEqual({ requestId: "exact", budget });
  await client.setUsageBudget({ amountUsd: 1, thresholds: [100] }, options);
  await client.clearUsageBudget(options);
  await client.listUsageBudgetAlerts(options);
  await client.claimUsageBudgetAlert(alertId, options);
  await client.completeUsageBudgetAlert(alertId, "unknown", options);
  expect(vi.mocked(send).mock.calls.map(([request]) => request)).toEqual([
    {
      requestId: "exact",
      timeout: 4321,
      message: { type: "usage.budget.get.request", requestId: "exact" },
      responseType: "usage.budget.get.response",
    },
    {
      requestId: "exact",
      timeout: 4321,
      message: {
        type: "usage.budget.set.request",
        requestId: "exact",
        budget: { amountUsd: 1, thresholds: [100] },
      },
      responseType: "usage.budget.set.response",
    },
    {
      requestId: "exact",
      timeout: 4321,
      message: { type: "usage.budget.clear.request", requestId: "exact" },
      responseType: "usage.budget.clear.response",
    },
    {
      requestId: "exact",
      timeout: 4321,
      message: { type: "usage.alerts.list.request", requestId: "exact" },
      responseType: "usage.alerts.list.response",
    },
    {
      requestId: "exact",
      timeout: 4321,
      message: { type: "usage.alerts.claim.request", requestId: "exact", alertId },
      responseType: "usage.alerts.claim.response",
    },
    {
      requestId: "exact",
      timeout: 4321,
      message: {
        type: "usage.alerts.complete.request",
        requestId: "exact",
        alertId,
        outcome: "unknown",
      },
      responseType: "usage.alerts.complete.response",
    },
  ]);
  const wrong = new UsageRpcClient(
    async () => ({ requestId: "foreign", alerts: [] }),
    () => true,
  );
  await expect(wrong.listUsageBudgetAlerts(options)).rejects.toThrow("requestId mismatch");
  const malformed = new UsageRpcClient(
    async () => ({
      requestId: "exact",
      budget: {
        ...budget,
        monthlyAggregates: [
          {
            period: "2026-12",
            actualCostUsd: 0,
            historicalCoverageComplete: false,
            actualCostUsdExact: { coefficient: "0", exponent: -324 },
          },
        ],
      },
    }),
    () => true,
  );
  await expect(malformed.getUsageBudget(options)).rejects.toThrow();
});

it("an old usageAnalytics host is history-readable but cannot poll or claim live alerts", async () => {
  const { client, sent, respond } = await connect({ usageAnalytics: true });
  expect(client.supportsUsageLiveAlerts()).toBe(false);
  await expect(client.listUsageLiveBudgetAlerts()).rejects.toThrow("usageLiveAlerts");
  await expect(
    client.claimUsageLiveBudgetAlert("123e4567-e89b-42d3-a456-426614174000"),
  ).rejects.toThrow("usageLiveAlerts");
  expect(sent).toEqual([]);
  const history = client.listUsageBudgetAlerts({ requestId: "history" });
  respond({ type: "usage.alerts.list.response", payload: { requestId: "history", alerts: [] } });
  await expect(history).resolves.toEqual({ requestId: "history", alerts: [] });
});

it("live client APIs require typed host attestation and send bounded exact live flags", async () => {
  const { client, sent, respond } = await connect({ usageAnalytics: true, usageLiveAlerts: true });
  expect(client.supportsUsageLiveAlerts()).toBe(true);
  const result = client.listUsageLiveBudgetAlerts({ requestId: "live", timeout: 1234 });
  expect(sent).toEqual([{ type: "usage.alerts.list.request", requestId: "live", live: true }]);
  respond({
    type: "usage.alerts.list.response",
    payload: { requestId: "live", alerts: [], live: true },
  });
  await expect(result).resolves.toEqual({ requestId: "live", alerts: [], live: true });
  const id = "123e4567-e89b-42d3-a456-426614174000";
  const claim = client.claimUsageLiveBudgetAlert(id, { requestId: "claim" });
  expect(sent.at(-1)).toEqual({
    type: "usage.alerts.claim.request",
    requestId: "claim",
    alertId: id,
    live: true,
  });
  respond({ type: "usage.alerts.claim.response", payload: { requestId: "claim", alert: null } });
  await expect(claim).resolves.toEqual({ requestId: "claim", alert: null });
});

it("advertised live support without a host live boundary fails closed", async () => {
  const { client, respond } = await connect({ usageAnalytics: true, usageLiveAlerts: true });
  const result = client.listUsageLiveBudgetAlerts({ requestId: "absent" });
  respond({ type: "usage.alerts.list.response", payload: { requestId: "absent", alerts: [] } });
  await expect(result).rejects.toThrow("live alert boundary");
  await client.close();
  expect(client.supportsUsageLiveAlerts()).toBe(false);
  await expect(client.listUsageLiveBudgetAlerts()).rejects.toThrow("usageLiveAlerts");
});
