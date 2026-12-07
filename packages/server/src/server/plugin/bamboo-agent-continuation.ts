import type { AgentManager, OriginalAgentRunBinding } from "../agent/agent-manager.js";
import type { EnsureAgentLoadedDeps } from "../agent/agent-loading.js";
import { OriginalAgentRecoveryError } from "../agent/agent-resume-environment.js";
import type { AgentPersistenceHandle, AgentRunOptions } from "../agent/agent-sdk-types.js";
import type { StoredAgentRecord } from "../agent/agent-storage.js";
import { toAgentPersistenceHandle } from "../persistence-hooks.js";
import { AlertTroubleshooterPendingError } from "./alert-troubleshooter-failure-policy.js";

interface BambooAgentContinuationDeps extends EnsureAgentLoadedDeps {
  agentManager: EnsureAgentLoadedDeps["agentManager"] &
    Pick<
      AgentManager,
      | "runAgent"
      | "unarchiveSnapshot"
      | "closeAgent"
      | "waitForAgentClose"
      | "reloadAgentSession"
      | "assertOriginalAgentSession"
      | "loadOriginalAgentSession"
      | "assertOriginalAgentRuntimeAvailable"
    >;
}

interface OriginalParentState {
  record: StoredAgentRecord | null;
  persistence: AgentPersistenceHandle | null;
}

async function inspectOriginalParent(
  agentId: string,
  env: Record<string, string> | undefined,
  deps: BambooAgentContinuationDeps,
): Promise<OriginalParentState> {
  const manager = deps.agentManager;
  manager.assertOriginalAgentRuntimeAvailable(agentId);
  await manager.waitForAgentClose(agentId);
  const live = manager.getAgent(agentId);
  const record = await deps.agentStorage.get(agentId);
  const needsPersistence = !live || Boolean(env) || Boolean(record?.archivedAt);
  if (!needsPersistence) return { record, persistence: null };
  if (!record) throw new Error("Stored original parent not found");
  const providers = deps.validProviders ?? manager.getRegisteredProviderIds();
  const persistence = toAgentPersistenceHandle(providers, record.persistence);
  if (record.id !== agentId || !persistence || persistence.provider !== record.provider) {
    throw new Error("Stored original parent has no trustworthy provider persistence session");
  }
  return { record, persistence };
}

async function restoreArchivedOriginal(
  agentId: string,
  state: OriginalParentState,
  env: Record<string, string> | undefined,
  deps: BambooAgentContinuationDeps,
): Promise<void> {
  if (!state.record?.archivedAt) return;
  const persistence = state.persistence;
  if (!persistence) {
    throw new Error("Stored original parent has no trustworthy provider persistence session");
  }
  await deps.agentManager.unarchiveSnapshot(agentId, undefined, {
    ...(env ? { env } : {}),
    expectedPersistence: persistence,
  });
  const restored = await deps.agentStorage.get(agentId);
  if (!restored || restored.archivedAt) {
    throw new Error("Stored original parent is missing or still archived after restore");
  }
}

async function loadOrRefreshOriginal(
  agentId: string,
  state: OriginalParentState,
  env: Record<string, string> | undefined,
  deps: BambooAgentContinuationDeps,
): Promise<OriginalAgentRunBinding | undefined> {
  const manager = deps.agentManager;
  if (!state.persistence) return undefined;
  return manager.loadOriginalAgentSession(agentId, state.persistence, env);
}

export function createBambooAgentContinuation(deps: BambooAgentContinuationDeps) {
  return async (
    agentId: string,
    prompt: string,
    outputSchema?: AgentRunOptions["outputSchema"],
    env?: Record<string, string>,
  ) => {
    const manager = deps.agentManager;
    let originalSession: OriginalAgentRunBinding | undefined;
    const blocked = (cause: unknown) => {
      const detail = cause instanceof Error ? cause.message : String(cause);
      return new AlertTroubleshooterPendingError(
        `Bamboo original parent ${agentId} recovery blocked: ${detail}. Restore the original ` +
          "Agent record/provider session and retry this task; do not create a replacement parent.",
        "original_parent_recovery_blocked",
        { cause },
      );
    };
    try {
      const state = await inspectOriginalParent(agentId, env, deps);
      await restoreArchivedOriginal(agentId, state, env, deps);
      originalSession = await loadOrRefreshOriginal(agentId, state, env, deps);
    } catch (cause) {
      throw blocked(cause);
    }

    try {
      const result = await manager.runAgent(agentId, prompt, {
        outputSchema,
        ...(originalSession ? { originalSession } : {}),
      });
      return { lastMessage: result.finalText || null };
    } catch (cause) {
      if (cause instanceof OriginalAgentRecoveryError) throw blocked(cause);
      try {
        manager.assertOriginalAgentRuntimeAvailable(agentId);
      } catch (closing) {
        throw blocked(closing);
      }
      throw cause;
    }
  };
}
