import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { AgentManager } from "../agent/agent-manager.js";
import type { ChannelOriginalPermission } from "./channel-originals.js";

const identifier = z.string().min(1).max(256);
const request = z.strictObject({
  actionId: identifier,
  ownerId: z.literal("owner"),
  scopeId: z.literal("personal:owner"),
  account: identifier,
  credentialRef: identifier,
  actorId: identifier,
  senderId: identifier,
  kind: z.enum(["reply", "forward"]),
  source: z.strictObject({
    kind: z.enum(["lark", "wecom"]),
    account: identifier,
    item: identifier,
  }),
  version: identifier,
  body: z.string().max(3000),
  destination: identifier.optional(),
});

/** Only original AgentManager permission events create these short-lived grants. */
export function originalChannelPermissions(manager: Pick<AgentManager, "getAgent" | "subscribe">) {
  const pending = new Map<
    string,
    {
      agentId: string;
      input: z.infer<typeof request>;
      expiresAt: number;
      actions?: { id: string; behavior: string }[];
    }
  >();
  const approved = new Map<string, { agentId: string; permission: ChannelOriginalPermission }>();
  const owned = (agentId: string) => {
    const agent = manager.getAgent(agentId);
    return Boolean(
      agent &&
      !agent.owner &&
      !("archivedAt" in agent && agent.archivedAt) &&
      !agent.labels.personaRunId,
    );
  };
  const resolutionMatches = (
    resolution: { behavior: string; updatedInput?: unknown; selectedActionId?: string },
    original: { input: z.infer<typeof request>; actions?: { id: string; behavior: string }[] },
  ) =>
    resolution.behavior === "allow" &&
    (!resolution.updatedInput || isDeepStrictEqual(resolution.updatedInput, original.input)) &&
    (!resolution.selectedActionId ||
      original.actions?.some(
        (a) => a.id === resolution.selectedActionId && a.behavior === "allow",
      ));
  const unsubscribe = manager.subscribe((event) => {
    if (event.type !== "agent_stream" || !owned(event.agentId)) return;
    for (const [id, value] of pending) if (value.expiresAt <= Date.now()) pending.delete(id);
    for (const [id, value] of approved)
      if (value.permission.expiresAt <= Date.now()) approved.delete(id);
    if (event.event.type === "permission_requested") {
      const original = event.event.request;
      if (original.kind !== "tool" || original.name !== "persona.channel.deliver") return;
      const parsed = request.safeParse(original.input);
      if (
        !parsed.success ||
        pending.size >= 128 ||
        approved.size >= 1024 ||
        pending.has(original.id) ||
        approved.has(original.id)
      )
        return;
      pending.set(original.id, {
        agentId: event.agentId,
        input: structuredClone(parsed.data),
        expiresAt: Date.now() + 300000,
        actions: structuredClone(original.actions),
      });
    } else if (event.event.type === "permission_resolved") {
      const { requestId, resolution } = event.event,
        original = pending.get(requestId);
      if (!original || original.agentId !== event.agentId || original.expiresAt <= Date.now())
        return;
      pending.delete(requestId);
      if (!resolutionMatches(resolution, original)) return;
      approved.set(requestId, {
        agentId: event.agentId,
        permission: {
          ...original.input,
          requestId,
          approved: true,
          expiresAt: Date.now() + 300000,
        },
      });
    }
  });
  return {
    async resolve(requestId: string): Promise<ChannelOriginalPermission | null> {
      const value = approved.get(requestId);
      if (!value || !owned(value.agentId) || value.permission.expiresAt <= Date.now()) return null;
      return structuredClone(value.permission);
    },
    close() {
      unsubscribe();
      pending.clear();
      approved.clear();
    },
  };
}
