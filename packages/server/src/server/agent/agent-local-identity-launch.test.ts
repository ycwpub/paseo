import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AgentManager } from "./agent-manager.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { validateAgentLocalIdentityCredential } from "./agent-local-identity.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "agent-local-identity-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

test("universal launch context replaces user-supplied identity with a host-issued credential", async () => {
  const clients = createTestAgentClients();
  const create = vi.spyOn(clients.codex, "createSession");
  const resume = vi.spyOn(clients.codex, "resumeSession");
  const manager = new AgentManager({
    paseoHome: home,
    clients,
    logger: createTestLogger(),
    projectToolAuditLaunchContextFactory: async () => ({
      env: { PASEO_AGENT_ID: "audit-forged", PASEO_AGENT_IDENTITY: "audit-forged" },
    }),
  });
  const agent = await manager.createAgent(
    { provider: "codex", cwd: home, modeId: "full-access" },
    undefined,
    { env: { PASEO_AGENT_ID: "forged", PASEO_AGENT_IDENTITY: "forged" } },
  );
  try {
    const env = create.mock.calls[0]?.[1]?.env;
    expect(env?.PASEO_AGENT_ID).toBe(agent.id);
    expect(env?.PASEO_AGENT_IDENTITY).toMatch(/^agent_v1\./u);
    expect(JSON.stringify(manager.getAgent(agent.id))).not.toContain(env?.PASEO_AGENT_IDENTITY);
    await expect(
      validateAgentLocalIdentityCredential({
        paseoHome: home,
        agentId: agent.id,
        agentIdentityCredential: env?.PASEO_AGENT_IDENTITY,
      }),
    ).resolves.toBeUndefined();
    await manager.reloadAgentSession(agent.id);
    const reloaded = resume.mock.calls.at(-1)?.[2]?.env;
    expect(reloaded?.PASEO_AGENT_ID).toBe(agent.id);
    await expect(
      validateAgentLocalIdentityCredential({
        paseoHome: home,
        agentId: agent.id,
        agentIdentityCredential: reloaded?.PASEO_AGENT_IDENTITY,
      }),
    ).resolves.toBeUndefined();
    expect(reloaded?.PASEO_AGENT_IDENTITY).not.toBe(env?.PASEO_AGENT_IDENTITY);
  } finally {
    await manager.closeAgent(agent.id);
  }
});

test("an unconfigured manager cannot forward a user-supplied identity credential", async () => {
  const clients = createTestAgentClients();
  const create = vi.spyOn(clients.codex, "createSession");
  const manager = new AgentManager({ clients, logger: createTestLogger() });
  const agent = await manager.createAgent(
    { provider: "codex", cwd: home, modeId: "full-access" },
    undefined,
    { env: { PASEO_AGENT_IDENTITY: "forged" } },
  );
  try {
    expect(create.mock.calls[0]?.[1]?.env?.PASEO_AGENT_IDENTITY).toBeUndefined();
  } finally {
    await manager.closeAgent(agent.id);
  }
});
