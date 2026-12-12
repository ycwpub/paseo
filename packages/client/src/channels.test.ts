import { expect, test, vi } from "vitest";
import type { DaemonClient } from "./daemon-client.js";
import { createChannelActions } from "./channels.js";

test("native channels unwrap RPC status, scope diagnostics, and surface configure failures", async () => {
  const status = {
    activeBotId: "one",
    bots: [],
    agentDockDiagnostics: {
      capabilities: { incoming: true },
      records: [{ data: { botId: "one" } }, { data: { binding: { botId: "two" } } }],
    },
  };
  const client = {
    getLarkChannelStatus: vi.fn(async () => ({ status, error: null })),
    configureLarkChannel: vi.fn(async () => ({ error: "missing bot" })),
  } as unknown as DaemonClient;
  const channels = createChannelActions(client);
  expect(await channels.lark.status()).toEqual(status);
  expect(await channels.lark.diagnostics({ botId: "one" })).toEqual({
    capabilities: { incoming: true },
    records: [{ data: { botId: "one" } }],
  });
  await expect(channels.lark.configure({ botId: "missing" })).rejects.toThrow("missing bot");
});
