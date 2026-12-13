import { createHash } from "node:crypto";
import { z } from "zod";
import type { RuntimeAdapter } from "../execution-mesh/runtime.js";
import { existingAssistantEffects, type ExistingAssistantPorts } from "./assistant-effects.js";
import { PersonaRpcError, type PersonaAuthority } from "./runtime.js";

export function existingAgentMesh(
  options: ExistingAssistantPorts,
  authority: PersonaAuthority,
): RuntimeAdapter {
  const effects = existingAssistantEffects(options);
  const owned = async (sessionId: string, write = false) => {
    if (
      authority.principalId !== "owner" ||
      !authority.allows("daemon.read") ||
      (write && (!authority.allows("daemon.manage") || !authority.allows("workspace.write")))
    )
      throw new PersonaRpcError("FORBIDDEN", "Original Agent authority denied");
    const agent = options.manager.getAgent(sessionId);
    if (
      !agent ||
      agent.owner ||
      !agent.labels.assistantId ||
      agent.labels.personaRunId ||
      !options.assistants.get(agent.labels.assistantId)
    )
      throw new PersonaRpcError(
        "FORBIDDEN",
        "Mesh session is not an original active Assistant conversation",
      );
    return agent;
  };
  return {
    capabilities: ["prompt", "cancel", "approve"],
    async inspect(sessionId) {
      const agent = await owned(sessionId);
      return {
        revision: agent.updatedAt.getTime(),
        owner: authority.principalId,
        takeover: false,
      };
    },
    async history(sessionId) {
      await owned(sessionId);
      const rows = await options.manager.getTimelineRows(sessionId);
      await owned(sessionId);
      return rows.flatMap((row) =>
        row.item.type === "assistant_message" || row.item.type === "user_message"
          ? [
              {
                id: createHash("sha256").update(`${sessionId}:${row.seq}`).digest("hex"),
                sessionId,
                at: Date.parse(row.timestamp),
                text: row.item.text.slice(0, 64000),
              },
            ]
          : [],
      );
    },
    async mutate(command) {
      const agent = await owned(command.sessionId, true);
      if (agent.updatedAt.getTime() !== command.expectedRevision)
        throw new PersonaRpcError("CONFLICT", "Original Agent revision changed");
      const params = z.record(z.string(), z.unknown()).parse(command.params);
      const bound = {
        ...params,
        assistantId: agent.labels.assistantId,
        conversationId: command.sessionId,
      };
      if (command.method === "prompt")
        return effects(authority, "send", { ...bound, inputId: command.id });
      if (command.method === "approve") return effects(authority, "respondToPermission", bound);
      if (command.method !== "cancel")
        throw new PersonaRpcError("FORBIDDEN", "Provider takeover is not exposed");
      const result = await options.manager.cancelAgentRun(command.sessionId);
      if (result.status === "refused")
        throw new PersonaRpcError("CONFLICT", "Original Agent refused cancellation");
      return result;
    },
  };
}
