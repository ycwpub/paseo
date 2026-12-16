import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import pino from "pino";
import { expect, test } from "vitest";
import { AgentManager, type AgentManagerEvent } from "../agent/agent-manager.js";
import { AgentStorage } from "../agent/agent-storage.js";
import { ForegroundPromptStart } from "../agent/agent-run-state.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { LarkModelRouting, MODEL_ROUTING_LABEL } from "./lark-routing.js";

test.each(["run", "stream"] as const)(
  "real AgentManager %s falls back on the same ID, then switches back after recovery",
  async (kind) => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "lark-model-routing-"));
    const logger = pino({ level: "silent" });
    const storage = new AgentStorage(path.join(cwd, "agents"), logger);
    await storage.initialize();
    let healthy = false;
    const raw = new AgentManager({
      logger,
      registry: storage,
      clients: {
        claude: createTestAgentClient("claude", {
          onStartTurn: () => {
            if (!healthy) throw new Error("503 service unavailable");
          },
        }),
        codex: createTestAgentClient("codex"),
      },
    });
    const route = {
      provider: "claude",
      model: "sonnet",
      cwd,
      models: [
        { provider: "claude", model: "sonnet", priority: 100 },
        { provider: "codex", model: "gpt-5.4", priority: 10 },
      ],
    };
    const routing = new LarkModelRouting(raw, () => [], {
      probeIntervalMs: 30,
      probe: async () => {
        if (!healthy) throw new Error("503 unavailable");
      },
    });
    const agent = await raw.createAgent({ provider: "claude", model: "sonnet", cwd }, undefined, {
      workspaceId: undefined,
      labels: { [MODEL_ROUTING_LABEL]: JSON.stringify(route) },
    });
    const events: AgentManagerEvent[] = [];
    const unsubscribe = routing.manager.subscribe((event) => events.push(event), {
      agentId: agent.id,
      replayState: false,
    });
    try {
      if (kind === "run") {
        const result = await routing.manager.runAgent(agent.id, "hello");
        expect(result.finalText).toBeTruthy();
      } else {
        const start = new ForegroundPromptStart(agent.id);
        const collected = [];
        for await (const event of routing.manager.streamAgent(agent.id, "hello", undefined, start))
          collected.push(event);
        start.end();
        await expect(start.started).resolves.toBeUndefined();
        expect(collected.some((event) => event.type === "turn_completed")).toBe(true);
        expect(collected.some((event) => event.type === "turn_failed")).toBe(false);
      }
      expect(raw.getAgent(agent.id)?.provider).toBe("codex");
      expect(
        events.some((event) => event.type === "agent_state" && event.agent.lifecycle === "error"),
      ).toBe(false);
      healthy = true;
      await new Promise((resolve) => setTimeout(resolve, 100));
      await routing.manager.runAgent(agent.id, "another request");
      expect(raw.getAgent(agent.id)?.provider).toBe("claude");
      expect(raw.getAgent(agent.id)?.id).toBe(agent.id);
      expect(raw.getAgent(agent.id)?.config.model).toBe("sonnet");
    } finally {
      unsubscribe();
      routing.stop();
      await raw.closeAgent(agent.id);
      await raw.flush();
      await rm(cwd, { recursive: true, force: true });
    }
  },
);
