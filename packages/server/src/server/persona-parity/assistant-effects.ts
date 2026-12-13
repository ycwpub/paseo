import { z } from "zod";
import { AgentPermissionResponseSchema } from "@getpaseo/protocol/messages";
import type { AgentManager } from "../agent/agent-manager.js";
import type { AgentStorage } from "../agent/agent-storage.js";
import type { AssistantStore } from "../assistants/assistant-store.js";
import type { QueuedInputResources } from "../agent/queued-input-store.js";
import { PersonaRpcError, unavailable, type PersonaAuthority } from "./runtime.js";

const identity = z.object({
  assistantId: z.string().min(1).max(256),
  conversationId: z.string().min(1).max(256),
});
export interface ExistingAssistantPorts {
  manager: AgentManager;
  storage: AgentStorage;
  assistants: AssistantStore;
  resolveResources?: (assistantId: string) => Promise<QueuedInputResources>;
}
export function existingAssistantEffects(options: ExistingAssistantPorts) {
  return async (
    authority: PersonaAuthority,
    operation: "send" | "pendingPermissions" | "respondToPermission",
    input: Record<string, unknown>,
  ): Promise<unknown> => {
    const ids = identity.parse(input);
    const assertAuthorized = () => {
      if (
        authority.principalId !== "owner" ||
        !authority.allows("daemon.read") ||
        (operation !== "pendingPermissions" &&
          (!authority.allows("daemon.manage") || !authority.allows("workspace.write")))
      )
        throw new PersonaRpcError("FORBIDDEN", "Original owner conversation authority is required");
    };
    assertAuthorized();
    const assistant = options.assistants.get(ids.assistantId);
    if (!assistant) unavailable("Selected existing Assistant");
    const agent =
      options.manager.getAgent(ids.conversationId) ??
      (await options.storage.get(ids.conversationId));
    assertAuthorized();
    if (
      !agent ||
      agent.labels?.assistantId !== ids.assistantId ||
      agent.labels.personaRunId ||
      agent.owner ||
      ("archivedAt" in agent && agent.archivedAt)
    )
      throw new PersonaRpcError(
        "FORBIDDEN",
        "Conversation is not an active original Assistant conversation",
      );
    if (operation === "pendingPermissions")
      return options.manager.getPendingPermissions(ids.conversationId);
    if (operation === "respondToPermission") {
      const requestId = z.string().min(1).max(256).parse(input.requestId);
      const response = AgentPermissionResponseSchema.parse(input.response);
      const pending = options.manager
        .getPendingPermissions(ids.conversationId)
        .find((p) => p.id === requestId);
      if (!pending)
        throw new PersonaRpcError("CONFLICT", "Original permission is no longer pending");
      if (
        response.selectedActionId &&
        !pending.actions?.some(
          (a) => a.id === response.selectedActionId && a.behavior === response.behavior,
        )
      )
        throw new PersonaRpcError(
          "FORBIDDEN",
          "Permission action does not match the original request",
        );
      assertAuthorized();
      return options.manager.respondToPermission(ids.conversationId, requestId, response);
    }
    const prompt = z.string().min(1).max(128000).parse(input.text);
    const inputId = z.string().min(1).max(256).parse(input.inputId);
    let resources: QueuedInputResources = { selectedMcpServerIds: [], selectedSkillIds: [] };
    if (options.resolveResources) resources = await options.resolveResources(assistant.id);
    else if (assistant.resourceSelection.mode === "custom")
      resources = {
        selectedMcpServerIds: [...assistant.resourceSelection.selectedMcpServerIds],
        selectedSkillIds: [...assistant.resourceSelection.selectedSkillIds],
      };
    assertAuthorized();
    const receipt = await options.manager.enqueueAgentInput(
      ids.conversationId,
      { inputId, prompt, resources },
      {
        actor: {
          clientId: `persona:${authority.principalId}`,
          sessionId: ids.conversationId,
        },
        assertAuthorized,
      },
    );
    if (!receipt) unavailable("Original durable Agent input queue");
    return receipt;
  };
}
