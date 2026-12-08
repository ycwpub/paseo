import { afterEach, expect, it } from "vitest";
import { DaemonClient, type DaemonTransport } from "./daemon-client.js";

const clients: DaemonClient[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
});
async function connect(supported = true) {
  const sent: unknown[] = [];
  let receive!: (data: unknown) => void;
  let open!: () => void;
  const transport: DaemonTransport = {
    send: (data) => {
      if (typeof data !== "string") return;
      const frame = JSON.parse(data);
      if (frame.type === "ping") receive(JSON.stringify({ type: "pong" }));
      if (frame.type === "session") sent.push(frame.message);
    },
    close: () => {},
    onMessage: (fn) => {
      receive = fn;
      return () => {};
    },
    onOpen: (fn) => {
      open = fn;
      return () => {};
    },
    onClose: () => () => {},
    onError: () => () => {},
  };
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "r1",
    reconnect: { enabled: false },
    transportFactory: () => transport,
  });
  clients.push(client);
  const ready = client.connect();
  open();
  const respond = (message: unknown) => receive(JSON.stringify({ type: "session", message }));
  respond({
    type: "status",
    payload: {
      status: "server_info",
      serverId: "host",
      hostname: null,
      version: null,
      features: supported ? { runLiveness: true } : {},
    },
  });
  await ready;
  sent.length = 0;
  return { client, sent, respond };
}
it("R1 actual client gates config, validates thresholds, and preserves typed request identity", async () => {
  const old = await connect(false);
  await expect(old.client.getRunLivenessConfig()).rejects.toThrow("runLiveness");
  expect(old.sent).toEqual([]);
  const f = await connect();
  const config = { enabled: true, inactivityMs: 4321, checkIntervalMs: 100 };
  await expect(f.client.configureRunLiveness({ ...config, inactivityMs: -1 })).rejects.toThrow();
  expect(f.sent).toEqual([]);
  const result = f.client.configureRunLiveness(config, { requestId: "exact", timeout: 1000 });
  expect(f.sent).toEqual([{ type: "run_liveness.config.set.request", requestId: "exact", config }]);
  f.respond({ type: "run_liveness.config.set.response", payload: { requestId: "wrong", config } });
  f.respond({ type: "run_liveness.config.set.response", payload: { requestId: "exact", config } });
  await expect(result).resolves.toEqual({ requestId: "exact", config });
  const bad = f.client.getRunLivenessConfig({ requestId: "bad" });
  f.respond({
    type: "rpc_error",
    payload: {
      requestId: "bad",
      requestType: "run_liveness.config.get.request",
      code: "handler_error",
      error: "stopped",
    },
  });
  await expect(bad).rejects.toThrow("stopped");
});
it("R1 actual client live reminder listener does not convert snapshots or reconnect history to events", async () => {
  const f = await connect();
  const received: unknown[] = [];
  const stop = f.client.onRunLivenessReminder((reminder) => received.push(reminder));
  const payload = {
    id: "run-stalled:1:r",
    agentId: "a",
    liveness: {
      runId: "r",
      runtimeGeneration: 1,
      lastProgressAt: new Date(1000).toISOString(),
      stalled: true,
    },
  };
  f.respond({ type: "run_liveness.reminder", payload });
  expect(received).toEqual([payload]);
  stop();
  f.respond({ type: "run_liveness.reminder", payload: { ...payload, id: "new" } });
  expect(received).toHaveLength(1);
  await f.client.close();
  expect(f.client.supportsRunLiveness()).toBe(false);
});
