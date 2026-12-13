import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { expect, test } from "vitest";
import { SessionInboundMessageSchema, type Assistant } from "@getpaseo/protocol/messages";
import { AgentManager } from "../agent/agent-manager.js";
import { AgentStorage } from "../agent/agent-storage.js";
import { AssistantStore } from "../assistants/assistant-store.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { openDaemonDatabase } from "../database/index.js";
import { createPersonaAgentExecution, controlPersonaAgent } from "./agent-execution.js";
import { PersonaParityRuntime, personaParitySchemas } from "./runtime.js";

test("real AgentManager preserves persisted task ID, original permissions, evidence and replay", async () => {
  const root = mkdtempSync(join(tmpdir(), "persona-agent-"));
  const logger = pino({ level: "silent" });
  const database = openDaemonDatabase({
    path: join(root, "daemon.db"),
    modules: personaParitySchemas,
    logger,
  });
  const storage = new AgentStorage(join(root, "agents"), logger);
  await storage.initialize();
  const configs: unknown[] = [];
  const prompts: unknown[] = [];
  const makeManager = () =>
    new AgentManager({
      clients: {
        codex: createTestAgentClient("codex", {
          beforeCreateSession: async (config) => {
            configs.push(config);
          },
          onStartTurn: (prompt) => {
            prompts.push(prompt);
          },
        }),
      },
      registry: storage,
      logger,
      paseoHome: root,
    });
  let manager = makeManager();
  const assistants = await AssistantStore.open({ paseoHome: root, logger });
  const assistant = await assistants.create({
    name: "Existing",
    prompt: "Use original authority",
  });
  let runtime!: PersonaParityRuntime;
  // Trusted server-side selection; the client Todo assistantId is never honored.
  let resolveAssistant: () => Assistant | null = () => assistant;
  const options = () => ({
    manager,
    storage,
    assistants,
    tasks: runtime.tasks,
    root,
    serverId: "daemon-1",
    resolveAssistant,
    resolveConfig: async () => ({
      provider: "codex",
      cwd: root,
      systemPrompt: assistant.prompt,
      modeId: "ask",
    }),
  });
  runtime = new PersonaParityRuntime({
    database,
    root,
    execution: (authority) => createPersonaAgentExecution(options(), authority),
    controlAgent: (authority, agentId) => controlPersonaAgent(options(), authority, agentId),
  });
  const authority = { principalId: "owner", allows: () => true };
  const call = async (operation: string, input: Record<string, unknown>, auth = authority) => {
    const request = SessionInboundMessageSchema.parse(
      JSON.parse(
        JSON.stringify({
          type: "persona.mutate.request",
          payload: {
            requestId: "launch-1",
            module: "personal-tasks",
            operation,
            input,
          },
        }),
      ),
    );
    if (request.type !== "persona.mutate.request") throw new Error("Wrong envelope");
    return runtime.dispatch(request, auth);
  };
  try {
    const todo = runtime.tasks.createTodo({
      ownerId: "owner",
      title: "Hello",
      assistantId: assistant.id,
    });
    const ready = runtime.tasks.transitionTodo({
      ownerId: "owner",
      todoId: todo.id,
      expectedRevision: todo.revision,
      state: "ready",
    });
    const launchInput = {
      todoId: ready.id,
      expectedRevision: ready.revision,
      idempotencyKey: "real-agent-run",
    };
    const launch = await call("launch", launchInput);
    expect(launch.payload.error).toBeUndefined();
    const run = runtime.tasks.listRuns({ ownerId: "owner" })[0];
    expect(launch.payload.result).toMatchObject({
      id: run.id,
      agentId: run.agentId,
    });
    await expect
      .poll(() => runtime.tasks.getRun({ ownerId: "owner", runId: run.id }).status)
      .toBe("succeeded");
    expect(configs).toHaveLength(1);
    expect(configs[0]).toMatchObject({
      provider: "codex",
      systemPrompt: assistant.prompt,
    });
    expect(configs[0]).not.toHaveProperty("modeId", "bypassPermissions");
    const record = await storage.get(run.agentId);
    expect(record).toMatchObject({
      id: run.agentId,
      labels: {
        personaRunId: run.id,
        personaServerId: "daemon-1",
        personaOwnerId: "owner",
      },
    });
    expect(record?.owner).toBeUndefined();
    expect(runtime.tasks.getRun({ ownerId: "owner", runId: run.id }).evidence).toContainEqual(
      expect.objectContaining({ uri: `paseo://agent/${run.agentId}` }),
    );
    expect(await manager.getTimeline(run.agentId)).toContainEqual(
      expect.objectContaining({ type: "assistant_message" }),
    );
    expect((await call("launch", launchInput)).payload.result).toMatchObject({
      id: run.id,
    });
    expect(configs).toHaveLength(1);
    await expect(
      controlPersonaAgent(options(), { principalId: "other", allows: () => true }, run.agentId),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const missing = runtime.tasks.createTodo({
      ownerId: "owner",
      title: "No Assistant",
    });
    const missingReady = runtime.tasks.transitionTodo({
      ownerId: "owner",
      todoId: missing.id,
      expectedRevision: missing.revision,
      state: "ready",
    });
    resolveAssistant = () => null;
    expect(
      await call("launch", {
        todoId: missing.id,
        expectedRevision: missingReady.revision,
        idempotencyKey: "missing-assistant",
      }),
    ).toMatchObject({ payload: { error: { code: "UNAVAILABLE" } } });
    expect(runtime.tasks.listRuns({ ownerId: "owner", todoId: missing.id })).toEqual([]);
    resolveAssistant = () => assistant;
    expect(assistants.list()).toHaveLength(1);

    const pending = runtime.tasks.createTodo({
      ownerId: "owner",
      title: 'Create a file named "permission.txt" with the content "protected"',
      assistantId: assistant.id,
    });
    const pendingReady = runtime.tasks.transitionTodo({
      ownerId: "owner",
      todoId: pending.id,
      expectedRevision: pending.revision,
      state: "ready",
    });
    const pendingLaunch = await call("launch", {
      todoId: pending.id,
      expectedRevision: pendingReady.revision,
      idempotencyKey: "permission-run",
    });
    expect(pendingLaunch.payload.error).toBeUndefined();
    const pendingRun = runtime.tasks.listRuns({
      ownerId: "owner",
      todoId: pending.id,
    })[0];
    expect(configs[1]).toMatchObject({ provider: "codex", modeId: "ask" });
    await expect.poll(() => manager.getPendingPermissions(pendingRun.agentId).length).toBe(1);
    expect(runtime.tasks.getRun({ ownerId: "owner", runId: pendingRun.id }).status).toBe("running");
    const currentTodo = runtime.tasks.getTodo({
      ownerId: "owner",
      todoId: pending.id,
    });
    expect(
      await call("cancel", {
        todoId: pending.id,
        expectedRevision: currentTodo.revision - 1,
        reason: "User stop",
      }),
    ).toMatchObject({ payload: { error: { code: "CONFLICT" } } });
    expect(manager.getPendingPermissions(pendingRun.agentId)).toHaveLength(1);
    expect(
      (
        await call("cancel", {
          todoId: pending.id,
          expectedRevision: currentTodo.revision,
          reason: "User stop",
        })
      ).payload.error,
    ).toBeUndefined();
    expect(manager.getPendingPermissions(pendingRun.agentId)).toHaveLength(0);
    expect(runtime.tasks.getTodo({ ownerId: "owner", todoId: pending.id }).state).toBe("canceled");
  } finally {
    await runtime.close();
    for (const agent of manager.listAgents()) await manager.closeAgent(agent.id);
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});
