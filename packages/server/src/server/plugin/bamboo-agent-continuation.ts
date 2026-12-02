import type { AgentManager } from "../agent/agent-manager.js";
import { ensureUnarchivedAgentLoaded, type EnsureAgentLoadedDeps } from "../agent/agent-loading.js";
import type { AgentRunOptions } from "../agent/agent-sdk-types.js";
import { toAgentPersistenceHandle } from "../persistence-hooks.js";
import { AlertTroubleshooterPendingError } from "./alert-troubleshooter-failure-policy.js";

interface BambooAgentContinuationDeps extends EnsureAgentLoadedDeps {
  agentManager: EnsureAgentLoadedDeps["agentManager"] &
    Pick<AgentManager, "runAgent" | "unarchiveSnapshot" | "closeAgent" | "waitForAgentClose">;
}

export function createBambooAgentContinuation(deps: BambooAgentContinuationDeps) {
  return async (
    agentId: string,
    prompt: string,
    outputSchema?: AgentRunOptions["outputSchema"],
    env?: Record<string, string>,
  ) => {
    const manager = deps.agentManager;
    let loadingOriginal = false;
    try {
      await manager.waitForAgentClose(agentId);
      const live = manager.getAgent(agentId);
      const record = await deps.agentStorage.get(agentId);
      if (!live) {
        if (!record) throw new Error("Stored original parent not found");
        const providers = deps.validProviders ?? manager.getRegisteredProviderIds();
        const handle = toAgentPersistenceHandle(providers, record.persistence);
        if (record.id !== agentId || !handle || handle.provider !== record.provider) {
          throw new Error("Stored original parent has no trustworthy provider persistence session");
        }
      }

      if (record?.archivedAt) {
        await manager.unarchiveSnapshot(agentId);
        const restored = await deps.agentStorage.get(agentId);
        if (!restored || restored.archivedAt) {
          throw new Error("Stored original parent is missing or still archived after restore");
        }
      }

      if (!live || record?.archivedAt) {
        loadingOriginal = !live;
        await ensureUnarchivedAgentLoaded(agentId, {
          ...deps,
          // The general loader may create from stored config. Recovery must never
          // replace the original provider session, even if storage changes mid-load.
          agentManager: {
            createAgent: async () => {
              throw new Error("Original parent persistence disappeared; refusing a new session");
            },
            getAgent: manager.getAgent.bind(manager),
            getRegisteredProviderIds: manager.getRegisteredProviderIds.bind(manager),
            hydrateTimelineFromProvider: manager.hydrateTimelineFromProvider.bind(manager),
            resumeAgentFromPersistence: (handle, overrides, id, options, resumeOptions) =>
              manager.resumeAgentFromPersistence(
                handle,
                overrides,
                id,
                { ...options, ...(env ? { env } : {}) },
                resumeOptions,
              ),
            waitForAgentClose: manager.waitForAgentClose.bind(manager),
            closeAgent: manager.closeAgent.bind(manager),
          },
        });
      }
    } catch (cause) {
      if (loadingOriginal && manager.getAgent(agentId)) {
        await manager.closeAgent(agentId).catch((error: unknown) => {
          deps.logger.warn(
            { err: error, agentId },
            "Failed to close Bamboo parent after recovery failure",
          );
        });
      }
      const detail = cause instanceof Error ? cause.message : String(cause);
      throw new AlertTroubleshooterPendingError(
        `Bamboo original parent ${agentId} recovery blocked: ${detail}. Restore the original ` +
          "Agent record/provider session and retry this task; do not create a replacement parent.",
        "original_parent_recovery_blocked",
        { cause },
      );
    }

    const result = await deps.agentManager.runAgent(agentId, prompt, { outputSchema });
    return { lastMessage: result.finalText || null };
  };
}
