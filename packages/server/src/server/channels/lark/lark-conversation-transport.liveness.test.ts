import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { expect, it, vi } from "vitest";
import { LarkConversationTransport } from "./lark-conversation-transport.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import { asAgentManager } from "../../test-utils/session-stubs.js";

it("R1 Lark sends one current-run reminder via sendText, rejects foreign or closed lanes", async () => {
  const directory = mkdtempSync(join(tmpdir(), "r1-lark-"));
  const config = {
    appId: "app",
    domain: "feishu",
    appSecret: "fake",
    enabled: true,
  } as StoredLarkChannelConfig;
  const liveness = {
    runId: "r",
    runtimeGeneration: 1,
    turnId: "t",
    lastProgressAt: new Date(1000).toISOString(),
    stalled: true,
  };
  const agent = { runLiveness: liveness };
  let enabled = true;
  let permissions: Array<{ kind: string }> = [];
  const sendMessage = vi.fn(async () => ({ messageId: "sent", threadId: null }));
  const binding = {
    botId: "bot",
    appId: "app",
    agentId: "a",
    chatId: "chat",
    userOpenId: "u",
    sourceMessageId: "root",
    config,
  };
  const transport = await LarkConversationTransport.open({
    agentManager: asAgentManager({
      subscribe: () => () => {},
      getRunLivenessConfig: () => ({ enabled, inactivityMs: 1000, checkIntervalMs: 100 }),
      getPendingPermissions: () => permissions,
      getAgent: () => agent,
    }),
    adapter: { startEvents: async () => ({ close: () => {} }), sendMessage },
    logger: pino({ level: "silent" }),
    receiptsPath: join(directory, "receipts.json"),
    resolveBindings: (id) => (id === "a" ? [binding] : []),
  });
  const reminder = {
    id: "run-stalled:1:r",
    agentId: "a",
    liveness,
    wait: { subtype: "capacity" as const, code: "serverOverloaded" },
  };
  try {
    await transport.handleAgentEvent({
      type: "run_liveness_reminder",
      reminder: { ...reminder, liveness: { ...liveness, turnId: "foreign" } },
    });
    expect(sendMessage).not.toHaveBeenCalled();
    agent.runLiveness = { ...liveness, lastProgressAt: new Date(2000).toISOString() };
    await transport.handleAgentEvent({ type: "run_liveness_reminder", reminder });
    expect(sendMessage).not.toHaveBeenCalled();
    agent.runLiveness = liveness;
    permissions = [{ kind: "question" }];
    await transport.handleAgentEvent({ type: "run_liveness_reminder", reminder });
    expect(sendMessage).not.toHaveBeenCalled();
    permissions = [];
    enabled = false;
    await transport.handleAgentEvent({ type: "run_liveness_reminder", reminder });
    expect(sendMessage).not.toHaveBeenCalled();
    enabled = true;
    await Promise.all(
      [1, 2].map(() => transport.handleAgentEvent({ type: "run_liveness_reminder", reminder })),
    );
    expect(sendMessage).toHaveBeenCalledOnce();
    expect(sendMessage.mock.calls[0]).toMatchObject([
      config,
      {
        chatId: "chat",
        msgType: "text",
        content: expect.stringContaining("capacity"),
      },
    ]);
    agent.runLiveness = { ...liveness, runId: "new" };
    await transport.handleAgentEvent({ type: "run_liveness_reminder", reminder });
    await transport.close();
    await transport.handleAgentEvent({ type: "run_liveness_reminder", reminder });
    expect(sendMessage).toHaveBeenCalledOnce();
  } finally {
    await transport.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
