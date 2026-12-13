import type { AgentManager } from "../agent/agent-manager.js";
import type { AgentStorage } from "../agent/agent-storage.js";
import type { AssistantStore } from "../assistants/assistant-store.js";
import type { PersonalTaskStore } from "../personal-tasks/index.js";
import type { PersonalTaskRun, PersonalTodo } from "@getpaseo/protocol/personal-tasks";
import type { AgentSessionConfig } from "../agent/agent-sdk-types.js";
import type { Assistant } from "@getpaseo/protocol/messages";
import {
  PersonaRpcError,
  unavailable,
  type PersonaAuthority,
  type PersonaTaskExecutionAdapter,
} from "./runtime.js";

export interface PersonaAgentOptions {
  manager: AgentManager;
  storage: AgentStorage;
  assistants: AssistantStore;
  tasks: PersonalTaskStore;
  root: string;
  serverId: string;
  resolveConfig?: (run: PersonalTaskRun) => Promise<AgentSessionConfig>;
  /** Trusted selected-Assistant admission; owner identity comes from the authority, never the Todo. */
  resolveAssistant?: (authority: PersonaAuthority) => Assistant | null;
  /** Optional archive context projection appended to the launched Agent's system prompt. */
  archiveContext?: (authority: PersonaAuthority) => Promise<string | null>;
  onError?: (error: unknown) => void;
}
function authorized(authority: PersonaAuthority, ownerId: string) {
  if (
    authority.principalId !== "owner" ||
    ownerId !== authority.principalId ||
    !authority.allows("daemon.manage") ||
    !authority.allows("workspace.write")
  )
    throw new PersonaRpcError(
      "FORBIDDEN",
      "Original daemon owner and workspace execution authority are required",
    );
}
export function createPersonaAgentExecution(
  options: PersonaAgentOptions,
  authority: PersonaAuthority,
): PersonaTaskExecutionAdapter {
  const { manager, storage, tasks } = options;
  const admit = (todo: PersonalTodo) => {
    authorized(authority, todo.ownerId);
    // Selection/admission is a trusted injection; a client-supplied Todo assistantId is never used.
    const assistant = options.resolveAssistant?.(authority) ?? null;
    if (!assistant)
      unavailable("Selected existing Assistant (no replacement main Assistant is created)");
    if (todo.projectId && !options.resolveConfig) unavailable("Project workspace admission");
    if (!manager.getRegisteredProviderIds().length) unavailable("Existing Agent provider");
    return assistant;
  };
  const bound = async (run: PersonalTaskRun) => {
    authorized(authority, run.ownerId);
    const record = await storage.get(run.agentId);
    if (!record) return null;
    if (
      record.labels?.personaRunId !== run.id ||
      record.labels.personaOwnerId !== run.ownerId ||
      record.labels.personaServerId !== options.serverId ||
      record.owner
    )
      throw new PersonaRpcError("FORBIDDEN", "Original Agent binding does not match this run");
    return record;
  };
  const summarize = (run: PersonalTaskRun, outcome: "succeeded" | "failed", summary: string) => ({
    status: outcome,
    summary: summary.slice(0, 20000) || "Original Agent completed without text",
    evidence: [
      {
        id: `agent-${run.agentId}`,
        kind: "link" as const,
        description: "Original Agent timeline",
        uri: `paseo://agent/${run.agentId}`,
      },
    ],
  });
  return {
    admit: (todo) => {
      admit(todo);
    },
    async launch({ run, todo }) {
      const assistant = admit(todo);
      if ((await storage.get(run.agentId)) || manager.getAgent(run.agentId))
        throw new PersonaRpcError(
          "CONFLICT",
          "Persisted Agent ID already exists; use read-only recovery",
        );
      // Project tasks need an existing workspace admission adapter; never silently run in another directory.
      const provider = manager.getRegisteredProviderIds()[0];
      if (!provider) unavailable("Existing Agent provider");
      const archiveContext = options.archiveContext
        ? await options.archiveContext(authority)
        : null;
      const systemPrompt = archiveContext
        ? `${assistant.prompt}\n\n${archiveContext}`.trim()
        : assistant.prompt;
      const config = options.resolveConfig
        ? await options.resolveConfig(run)
        : { provider, cwd: options.root, systemPrompt };
      await manager.createAgent(config, run.agentId, {
        workspaceId: undefined,
        approveProjectResources: false,
        initialTitle: todo.title.slice(0, 160),
        // The default interactive owner preserves original permission mirrors. Daemon ownership auto-denies.
        labels: {
          personaRunId: run.id,
          personaTodoId: todo.id,
          personaOwnerId: run.ownerId,
          personaServerId: options.serverId,
          assistantId: assistant.id,
        },
        ...(assistant.resourceSelection.mode === "custom"
          ? {
              selectedMcpServerIds: assistant.resourceSelection.selectedMcpServerIds,
              selectedSkillIds: assistant.resourceSelection.selectedSkillIds,
            }
          : {}),
      });
      // AgentManager keeps original permission requests and mirrors; RPC never approves on its behalf.
      void manager
        .runAgent(run.agentId, `${todo.title}\n\n${todo.description ?? ""}`)
        .then(
          (result) => {
            // The original control operation owns cancellation state; do not race its revision.
            if (result.canceled) return undefined;
            const current = tasks.getRun({
              ownerId: run.ownerId,
              runId: run.id,
            });
            if (!["running", "uncertain", "claimed"].includes(current.status)) return undefined;
            const evidence = summarize(
              run,
              result.canceled ? "failed" : "succeeded",
              result.finalText,
            );
            return tasks.recordResult({
              ownerId: run.ownerId,
              runId: run.id,
              agentId: run.agentId,
              expectedRevision: current.revision,
              outcome: evidence.status,
              summary: evidence.summary,
              evidence: evidence.evidence,
            });
          },
          (error) => {
            const current = tasks.getRun({
              ownerId: run.ownerId,
              runId: run.id,
            });
            if (!["running", "uncertain", "claimed"].includes(current.status)) return;
            tasks.recordResult({
              ownerId: run.ownerId,
              runId: run.id,
              agentId: run.agentId,
              expectedRevision: current.revision,
              outcome: "failed",
              summary:
                error instanceof Error
                  ? error.message.slice(0, 20000)
                  : "Original Agent run failed",
              evidence: [],
            });
          },
        )
        .catch((error) => options.onError?.(error));
    },
    async lookup({ run }) {
      const record = await bound(run);
      if (!record) return { status: "unknown" };
      // Do not reload, resume, recreate or dispatch in response to an uncertain lookup.
      if (
        manager.hasInFlightRun(run.agentId) ||
        manager.getAgent(run.agentId)?.lifecycle === "running"
      )
        return { status: "running" };
      if (!["idle", "error"].includes(manager.getAgent(run.agentId)?.lifecycle ?? ""))
        return { status: "unknown" };
      const timeline = await manager.getTimeline(run.agentId);
      const text = timeline
        .filter((item) => item.type === "assistant_message")
        .map((item) => (item.type === "assistant_message" ? item.text : ""))
        .join("\n");
      // An idle Agent without a durable task result is ambiguous, not proof of success.
      const current = tasks.getRun({ ownerId: run.ownerId, runId: run.id });
      if (current.status === "succeeded" || current.status === "failed")
        return summarize(run, current.status, current.summary ?? text);
      if (manager.getAgent(run.agentId)?.lastTurnOutcome === "canceled")
        return summarize(run, "failed", "Original Agent was canceled");
      return { status: "unknown" };
    },
  };
}
export async function controlPersonaAgent(
  options: PersonaAgentOptions,
  authority: PersonaAuthority,
  agentId: string,
): Promise<void> {
  authorized(authority, authority.principalId);
  const record = await options.storage.get(agentId);
  if (
    !record ||
    record.labels?.personaOwnerId !== authority.principalId ||
    !record.labels.personaRunId ||
    record.labels.personaServerId !== options.serverId ||
    record.owner
  )
    throw new PersonaRpcError("FORBIDDEN", "Original Agent is not owned by this principal");
  const result = await options.manager.cancelAgentRun(agentId);
  if (result.status === "refused")
    throw new PersonaRpcError("CONFLICT", "Original Agent refused cancellation");
}
