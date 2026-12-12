import {
  getParentAgentIdFromLabels,
  PARENT_SERVER_ID_LABEL,
} from "@getpaseo/protocol/agent-labels";
import type { CompanionState } from "../../shared/companion.js";
import type { CompanionService } from "./service.js";

export async function transferNativeChildren(
  service: CompanionService,
  handoff: CompanionState["handoffs"][number],
) {
  if (!handoff.toAgentId) throw new Error("交接缺少接班 Agent");
  const successor = handoff.toAgentId;
  const state = await service.snapshot();
  const carried = new Set([
    ...state.tasks
      .filter((task) => task.ownerAgentId === successor && task.agentId && !task.releasedAgentId)
      .map((task) => task.agentId!),
    ...state.sideChats
      .filter((chat) => chat.ownerAgentId === successor)
      .map((chat) => chat.agentId),
  ]);
  for (const id of carried) {
    const agent = service.paseo.agents.ref(id);
    const native = await agent.refresh();
    if (!native) throw new Error(`Cannot verify carried native session ${id}; retirement deferred`);
    const parent = getParentAgentIdFromLabels(native.agent.labels);
    // Independent adopted chats are outside the predecessor's native cascade.
    if (native.agent.archivedAt || parent === null) continue;
    if (parent !== handoff.fromAgentId && parent !== successor)
      throw new Error(`Native parent of ${id} changed; retirement deferred`);
    const serverId = native.agent.labels?.[PARENT_SERVER_ID_LABEL];
    const expectedParent = serverId ? { serverId, agentId: parent } : parent;
    try {
      await agent.setParent(successor, { expectedParent });
      const transferred = await agent.refresh();
      if (
        !transferred ||
        transferred.agent.archivedAt ||
        getParentAgentIdFromLabels(transferred.agent.labels) !== successor
      )
        throw new Error(`Native reparent could not be verified for ${id}`);
      await service.mutate((draft) => {
        const saved = draft.handoffs.find((item) => item.id === handoff.id)!;
        saved.steps.push({ step: "native-transfer", ok: true, at: service.stamp(), detail: id });
      });
    } catch (error) {
      await service.mutate((draft) => {
        const saved = draft.handoffs.find((item) => item.id === handoff.id)!;
        saved.steps.push({
          step: "native-transfer",
          ok: false,
          at: service.stamp(),
          detail: `${id}: ${String(error)}`,
        });
      });
      throw error;
    }
  }
}
