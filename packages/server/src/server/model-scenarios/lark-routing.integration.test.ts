import { mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import pino from "pino";
import { expect, test } from "vitest";
import { AgentManager, type AgentManagerEvent } from "../agent/agent-manager.js";
import { AgentStorage } from "../agent/agent-storage.js";
import type { AgentPromptInput } from "../agent/agent-sdk-types.js";
import { ForegroundPromptStart } from "../agent/agent-run-state.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import {
  LarkModelRouting,
  MODEL_ROUTING_LABEL,
  MODEL_FAILOVER_CONTINUATION_PROMPT,
} from "./lark-routing.js";

test.each(["run", "stream"] as const)(
  "real AgentManager %s falls back to another model under the same provider on the same ID, then switches back after recovery",
  async (kind) => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "lark-model-routing-"));
    const logger = pino({ level: "silent" });
    const storage = new AgentStorage(path.join(cwd, "agents"), logger);
    await storage.initialize();
    let primaryDown = true;
    const prompts: unknown[] = [];
    const raw = new AgentManager({
      logger,
      registry: storage,
      clients: {
        claude: createTestAgentClient("claude", {
          onStartTurn: (prompt, config) => {
            prompts.push(prompt);
            // Only the high-priority model is down; the same-provider fallback model keeps working.
            if (primaryDown && config.model === "sonnet") {
              throw new Error("503 service unavailable");
            }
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
        { provider: "claude", model: "sonnet", priority: 10 },
        { provider: "claude", model: "haiku", priority: 100 },
      ],
    };
    const routing = new LarkModelRouting(raw, () => [], {
      probeIntervalMs: 30,
      probe: async () => {
        if (primaryDown) throw new Error("503 unavailable");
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
      expect(raw.getAgent(agent.id)?.provider).toBe("claude");
      expect(raw.getAgent(agent.id)?.config.model).toBe("haiku");
      expect(raw.getAgent(agent.id)?.id).toBe(agent.id);
      expect(prompts).toEqual(["hello", MODEL_FAILOVER_CONTINUATION_PROMPT]);
      expect(
        events.some((event) => event.type === "agent_state" && event.agent.lifecycle === "error"),
      ).toBe(false);
      primaryDown = false;
      await new Promise((resolve) => setTimeout(resolve, 120));
      await routing.manager.runAgent(agent.id, "another request");
      expect(prompts).toEqual(["hello", MODEL_FAILOVER_CONTINUATION_PROMPT, "another request"]);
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

test.each(["run", "stream"] as const)(
  "real AgentManager %s switches models with the original prompt when the primary model's task lock wait times out",
  async (kind) => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "lark-model-lock-failover-"));
    const logger = pino({ level: "silent" });
    const storage = new AgentStorage(path.join(cwd, "agents"), logger);
    await storage.initialize();
    const prompts: unknown[] = [];
    const lockWaitCaps: Array<number | undefined> = [];
    const raw = new AgentManager({
      logger,
      registry: storage,
      clients: {
        claude: createTestAgentClient("claude", {
          onStartTurn: (prompt) => {
            prompts.push(prompt);
          },
        }),
      },
      acquireModelConcurrencyLease: async ({ model, waitTimeoutMs }) => {
        lockWaitCaps.push(waitTimeoutMs);
        if (model === "sonnet") {
          throw new Error('Timed out waiting for model concurrency lock "model:ark:sonnet"');
        }
        return null;
      },
    });
    const route = {
      provider: "claude",
      model: "sonnet",
      cwd,
      models: [
        { provider: "claude", model: "sonnet", priority: 10 },
        { provider: "claude", model: "haiku", priority: 100 },
      ],
    };
    const routing = new LarkModelRouting(raw, () => [], {
      probe: async () => {},
      modelConcurrencyLockWaitMs: 25,
    });
    const agent = await raw.createAgent({ provider: "claude", model: "sonnet", cwd }, undefined, {
      workspaceId: undefined,
      labels: { [MODEL_ROUTING_LABEL]: JSON.stringify(route) },
    });
    try {
      if (kind === "run") {
        const result = await routing.manager.runAgent(agent.id, "hello");
        expect(result.finalText).toBeTruthy();
      } else {
        for await (const _event of routing.manager.streamAgent(agent.id, "hello")) {
          /* consume */
        }
      }
      expect(raw.getAgent(agent.id)?.config.model).toBe("haiku");
      expect(prompts).toEqual(["hello"]);
      expect(lockWaitCaps).toEqual([25, 25]);
    } finally {
      routing.stop();
      await raw.closeAgent(agent.id);
      await raw.flush();
      await rm(cwd, { recursive: true, force: true });
    }
  },
);

test.each(["run", "stream"] as const)(
  "real AgentManager %s retains the session and a completed file write when a model fails",
  async (kind) => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "lark-model-continuation-"));
    const logger = pino({ level: "silent" });
    const storage = new AgentStorage(path.join(cwd, "agents"), logger);
    await storage.initialize();
    const prompts: AgentPromptInput[] = [];
    const client = createTestAgentClient("claude", {
      onStartTurn: (prompt) => {
        prompts.push(prompt);
      },
    });
    const createSession = client.createSession.bind(client);
    let sessionsCreated = 0;
    client.createSession = async (config) => {
      sessionsCreated++;
      const session = await createSession(config);
      const subscribe = session.subscribe.bind(session);
      let model = config.model;
      const setModel = session.setModel!.bind(session);
      session.setModel = async (next) => {
        model = next ?? undefined;
        return setModel(next);
      };
      session.subscribe = (callback) =>
        subscribe((event) => {
          // Inject an overload only after the real fake-session tool has written to disk.
          callback(
            model === "sonnet" && event.type === "turn_completed"
              ? {
                  type: "turn_failed",
                  provider: "claude",
                  error: "503 service unavailable",
                  turnId: event.turnId,
                }
              : event,
          );
        });
      return session;
    };
    const raw = new AgentManager({ logger, registry: storage, clients: { claude: client } });
    const route = {
      provider: "claude",
      model: "sonnet",
      cwd,
      models: [
        { provider: "claude", model: "sonnet", priority: 10 },
        { provider: "claude", model: "haiku", priority: 100 },
      ],
    };
    const routing = new LarkModelRouting(raw, () => [], { probe: async () => {} });
    const agent = await raw.createAgent(
      { provider: "claude", model: "sonnet", modeId: "bypassPermissions", cwd },
      undefined,
      { workspaceId: undefined, labels: { [MODEL_ROUTING_LABEL]: JSON.stringify(route) } },
    );
    const sessionId = agent.persistence?.sessionId;
    const events: AgentManagerEvent[] = [];
    const unsubscribe = routing.manager.subscribe((event) => events.push(event), {
      agentId: agent.id,
      replayState: false,
    });
    const prompt = 'Create a file named "payment.txt" with the content "saved once"';
    try {
      if (kind === "run") await routing.manager.runAgent(agent.id, prompt);
      else
        for await (const _event of routing.manager.streamAgent(agent.id, prompt)) {
          /* consume */
        }
      expect(await readFile(path.join(cwd, "payment.txt"), "utf8")).toBe("saved once");
      expect(prompts).toEqual([prompt, MODEL_FAILOVER_CONTINUATION_PROMPT]);
      expect(sessionsCreated).toBe(1);
      expect(raw.getAgent(agent.id)?.persistence?.sessionId).toBe(sessionId);
      expect(raw.getAgent(agent.id)?.config.model).toBe("haiku");
      expect(
        events.filter(
          (event) =>
            event.type === "agent_stream" &&
            event.event.type === "timeline" &&
            event.event.item.type === "tool_call" &&
            event.event.item.status === "completed",
        ),
      ).toHaveLength(1);
      expect(
        events.some((event) => event.type === "agent_stream" && event.event.type === "turn_failed"),
      ).toBe(false);
    } finally {
      unsubscribe();
      routing.stop();
      await raw.closeAgent(agent.id);
      await raw.flush();
      await rm(cwd, { recursive: true, force: true });
    }
  },
);
