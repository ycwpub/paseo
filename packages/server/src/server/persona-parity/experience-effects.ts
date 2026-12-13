import { createHash } from "node:crypto";
import type { AgentManager } from "../agent/agent-manager.js";
import type { AssistantStore } from "../assistants/assistant-store.js";
import type { AssistantSharePorts, AssistantShareSource } from "../personal-experience/shares.js";
import { PersonaRpcError } from "./runtime.js";

/** Saved original rows only. Preparing a snapshot does not load or start a provider session. */
export function existingExperienceShares(options: {
  manager: Pick<AgentManager, "getAgent" | "getTimelineRowsForShare">;
  assistants: Pick<AssistantStore, "get">;
  allows(permission: "daemon.read" | "daemon.manage"): boolean;
}): AssistantSharePorts & {
  prepare(ownerId: string, conversationId: string): Promise<AssistantShareSource>;
} {
  const snapshots = new Map<
    string,
    { revision: number; expiresAt: number; source: AssistantShareSource }
  >();
  const original = (ownerId: string, conversationId: string) => {
    const agent = options.manager.getAgent(conversationId);
    if (
      ownerId !== "owner" ||
      !options.allows("daemon.read") ||
      !options.allows("daemon.manage") ||
      !agent ||
      agent.owner ||
      agent.labels.personaRunId ||
      !agent.labels.assistantId ||
      !options.assistants.get(agent.labels.assistantId) ||
      ("archivedAt" in agent && agent.archivedAt)
    )
      return undefined;
    return agent;
  };
  return {
    async prepare(ownerId, conversationId) {
      const before = original(ownerId, conversationId);
      if (!before)
        throw new PersonaRpcError("FORBIDDEN", "Original Assistant share authority denied");
      const revision = before.updatedAt.getTime();
      const rows = await options.manager.getTimelineRowsForShare(conversationId);
      const current = original(ownerId, conversationId);
      if (!current || current.updatedAt.getTime() !== revision)
        throw new PersonaRpcError("CONFLICT", "Original Assistant changed during snapshot");
      const replies = rows.flatMap((row) =>
        row.item.type === "user_message" || row.item.type === "assistant_message"
          ? [
              {
                id: `row-${row.seq}`,
                role: row.item.type === "user_message" ? ("user" as const) : ("assistant" as const),
                text: row.item.text,
                protected: false,
              },
            ]
          : [],
      );
      if (replies.length > 1000 || Buffer.byteLength(JSON.stringify(replies)) > 480 * 1024)
        throw new PersonaRpcError("INVALID_INPUT", "Assistant share exceeds snapshot budget");
      const title = current.config.title ?? "Assistant conversation";
      const source: AssistantShareSource = {
        ownerId,
        conversationId,
        version: createHash("sha256")
          .update(JSON.stringify({ revision, title, replies }))
          .digest("hex"),
        title,
        trusted: true,
        protected: current.labels.protected === "true",
        replies,
      };
      for (const [id, value] of snapshots) if (value.expiresAt <= Date.now()) snapshots.delete(id);
      if (snapshots.size >= 128 && !snapshots.has(conversationId))
        throw new PersonaRpcError("CONFLICT", "Assistant snapshot capacity reached");
      snapshots.set(conversationId, { revision, source, expiresAt: Date.now() + 60000 });
      return structuredClone(source);
    },
    source(principal, conversationId) {
      const current = original(principal.ownerId, conversationId),
        cached = snapshots.get(conversationId);
      if (
        !current ||
        !cached ||
        cached.expiresAt <= Date.now() ||
        cached.revision !== current.updatedAt.getTime() ||
        cached.source.protected !== (current.labels.protected === "true")
      )
        return undefined;
      return structuredClone(cached.source);
    },
  };
}
