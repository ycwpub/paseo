import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { expect, test } from "vitest";
import type { PersonaModule } from "@getpaseo/protocol/persona-rpc";
import { AgentManager } from "../agent/agent-manager.js";
import { AgentStorage } from "../agent/agent-storage.js";
import { AssistantStore } from "../assistants/assistant-store.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { openDaemonDatabase } from "../database/index.js";
import { PersonaParityRuntime, personaParitySchemas } from "./runtime.js";
import { existingAssistantEffects } from "./assistant-effects.js";
import { existingAgentMesh } from "./mesh-effects.js";

test("existing Assistant send and approval retain original permission, file effects, queue replay and mesh leases", async () => {
  const root = mkdtempSync(join(tmpdir(), "persona-original-assistant-"));
  const logger = pino({ level: "silent" });
  const database = openDaemonDatabase({
    path: join(root, "daemon.db"),
    modules: personaParitySchemas,
    logger,
  });
  const storage = new AgentStorage(join(root, "agents"), logger);
  await storage.initialize();
  let processEffects = 0;
  const manager = new AgentManager({
    clients: {
      codex: createTestAgentClient("codex", {
        onStartTurn: (prompt) => {
          if (typeof prompt === "string" && prompt.includes("deterministic process")) {
            execFileSync(process.execPath, [
              "-e",
              "require('node:fs').writeFileSync(process.argv[1], 'actual process')",
              join(root, "process.txt"),
            ]);
            processEffects++;
          }
        },
      }),
    },
    registry: storage,
    logger,
    paseoHome: root,
  });
  const assistants = await AssistantStore.open({ paseoHome: root, logger });
  const assistant = await assistants.create({
    name: "Original",
    prompt: "Original permissions",
  });
  const agent = await manager.createAgent(
    {
      provider: "codex",
      cwd: root,
      modeId: "ask",
      systemPrompt: assistant.prompt,
    },
    undefined,
    { approveProjectResources: false, labels: { assistantId: assistant.id } },
  );
  const original = { manager, storage, assistants };
  const runtime = new PersonaParityRuntime({
    database,
    root,
    assistant: existingAssistantEffects(original),
    meshRuntime: (authority) => ({
      adapters: { paseo: existingAgentMesh(original, authority) },
      nodes: { paseo: "local-1" },
    }),
  });
  let allowed = true;
  const auth = { principalId: "owner", allows: () => allowed };
  const call = (
    module: PersonaModule,
    operation: string,
    input: Record<string, unknown>,
    query = false,
    principalId = "owner",
  ) =>
    runtime.dispatch(
      {
        type: query ? "persona.query.request" : "persona.mutate.request",
        payload: { requestId: "original-effects", module, operation, input },
      },
      { ...auth, principalId },
    );
  const ids = { assistantId: assistant.id, conversationId: agent.id };
  try {
    const prompt = {
      ...ids,
      inputId: "write-1",
      text: 'Create a file named "permission.txt" with the content "protected"',
    };
    expect((await call("personal-experience", "send", prompt)).payload.error).toBeUndefined();
    await expect.poll(() => manager.getPendingPermissions(agent.id).length).toBe(1);
    expect(existsSync(join(root, "permission.txt"))).toBe(false);
    expect((await call("personal-experience", "send", prompt)).payload.error).toBeUndefined();
    expect(await manager.listQueuedInputs(agent.id)).toHaveLength(1);
    const permission = manager.getPendingPermissions(agent.id)[0];
    expect(
      (await call("personal-experience", "pendingPermissions", ids, true)).payload.result,
    ).toEqual([expect.objectContaining({ id: permission.id })]);
    expect(
      (
        await call("personal-experience", "respondToPermission", {
          ...ids,
          requestId: permission.id,
          response: { behavior: "allow", selectedActionId: "forged" },
        })
      ).payload.error?.code,
    ).toBe("FORBIDDEN");
    expect(
      (
        await call(
          "personal-experience",
          "respondToPermission",
          { ...ids, requestId: permission.id, response: { behavior: "allow" } },
          false,
          "other",
        )
      ).payload.error?.code,
    ).toBe("FORBIDDEN");
    expect(existsSync(join(root, "permission.txt"))).toBe(false);
    expect(
      (
        await call("personal-experience", "respondToPermission", {
          ...ids,
          requestId: permission.id,
          response: { behavior: "allow" },
        })
      ).payload.error,
    ).toBeUndefined();
    await expect.poll(() => existsSync(join(root, "permission.txt"))).toBe(true);
    expect(readFileSync(join(root, "permission.txt"), "utf8")).toBe("protected");
    await expect.poll(() => manager.hasInFlightRun(agent.id)).toBe(false);
    expect(assistants.list()).toHaveLength(1);
    expect(manager.listAgents()).toHaveLength(1);
    expect(
      (await call("personal-experience", "send", { ...prompt, inputId: "denied-send" }, true))
        .payload.error?.code,
    ).toBe("INVALID_OPERATION");
    const node = {
      id: "local-1",
      pin: `sha256:${"a".repeat(64)}`,
      pool: "local",
      platform: "darwin",
      arch: "arm64",
      capacity: 1,
      quota: 10,
      version: "1",
      capabilities: ["paseo"],
      heartbeatAt: Date.now(),
      revoked: false,
    };
    expect((await call("execution-mesh", "registerNode", node)).payload.error).toBeUndefined();
    const reservation = await call("execution-mesh", "reserve", {
      taskId: agent.id,
      pool: "local",
      capabilities: ["paseo"],
      cost: 1,
      ttlMs: 60000,
    });
    expect(reservation.payload.error).toBeUndefined();
    const lease = reservation.payload.result as { id: string; fence: number };
    const command = {
      id: "mesh-process",
      adapter: "paseo",
      sessionId: agent.id,
      method: "prompt",
      expectedRevision: manager.getAgent(agent.id)!.updatedAt.getTime(),
      params: { text: "Run deterministic process" },
    };
    const meshInput = { leaseId: lease.id, fence: lease.fence, command };
    const executed = await call("execution-mesh", "mutate", meshInput);
    expect(executed.payload.error).toBeUndefined();
    expect(executed.payload.result).toMatchObject({ state: "completed" });
    await expect.poll(() => processEffects).toBe(1);
    expect(readFileSync(join(root, "process.txt"), "utf8")).toBe("actual process");
    expect((await call("execution-mesh", "mutate", meshInput)).payload.result).toEqual(
      executed.payload.result,
    );
    expect(processEffects).toBe(1);
    await expect.poll(() => manager.hasInFlightRun(agent.id)).toBe(false);
    expect(
      (
        await call(
          "execution-mesh",
          "history",
          {
            leaseId: lease.id,
            fence: lease.fence,
            adapter: "paseo",
            sessionId: agent.id,
            query: { until: Date.now() },
          },
          true,
        )
      ).payload.error,
    ).toBeUndefined();
    expect(
      (
        await call("execution-mesh", "release", {
          id: lease.id,
          fence: lease.fence,
        })
      ).payload.error,
    ).toBeUndefined();
    expect(
      (
        await call("execution-mesh", "mutate", {
          ...meshInput,
          command: { ...command, id: "expired" },
        })
      ).payload.error,
    ).toBeDefined();
    allowed = false;
    expect(
      (
        await call("personal-experience", "send", {
          ...prompt,
          inputId: "revoked",
        })
      ).payload.error?.code,
    ).toBe("FORBIDDEN");
  } finally {
    await runtime.close();
    manager.prepareForShutdown();
    for (const a of manager.listAgents()) await manager.closeAgent(a.id);
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});
