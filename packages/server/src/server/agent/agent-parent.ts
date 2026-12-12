import type { AgentAddress } from "@getpaseo/protocol/addresses";
import { getParentAddressFromLabels } from "@getpaseo/protocol/agent-labels";
import type { StoredAgentRecord } from "./agent-storage.js";

export interface SetAgentParentOptions {
  serverId: string;
  expectedParent: string | AgentAddress | null;
}

export function localParentAddress(parent: string | AgentAddress | null, serverId: string) {
  if (parent === null) return null;
  const address = typeof parent === "string" ? { agentId: parent, serverId } : parent;
  if (!address.agentId.trim() || !address.serverId.trim())
    throw new Error("Invalid parent address");
  if (address.serverId !== serverId) throw new Error("Cross-host parent transfer is unsupported");
  return address;
}

export function assertExpectedParent(
  record: StoredAgentRecord,
  expected: AgentAddress | null,
  serverId: string,
) {
  const current = getParentAddressFromLabels(record.labels, serverId);
  if (current?.agentId !== expected?.agentId || current?.serverId !== expected?.serverId)
    throw new Error("Native parent changed before compare-and-set");
}

export async function validateParentTransfer(
  record: StoredAgentRecord,
  parent: AgentAddress | null,
  serverId: string,
  get: (id: string) => Promise<StoredAgentRecord | null>,
) {
  if (record.internal || record.archivedAt)
    throw new Error("Cannot transfer an internal or archived agent");
  let current = getParentAddressFromLabels(record.labels, serverId);
  const currentAncestors = new Set([record.id]);
  while (current) {
    localParentAddress(current, serverId);
    if (currentAncestors.has(current.agentId)) throw new Error("Current parent graph has a cycle");
    currentAncestors.add(current.agentId);
    const source = await get(current.agentId);
    if (!source) throw new Error(`Current parent agent not found: ${current.agentId}`);
    if (source.archivedAt) throw new Error("Current parent or ancestor is archived");
    current = getParentAddressFromLabels(source.labels, serverId);
  }
  const visited = new Set([record.id]);
  let ancestor = parent;
  while (ancestor) {
    localParentAddress(ancestor, serverId);
    if (visited.has(ancestor.agentId)) throw new Error("Parent transfer would create a cycle");
    visited.add(ancestor.agentId);
    const target = await get(ancestor.agentId);
    if (!target) throw new Error(`Parent agent not found: ${ancestor.agentId}`);
    if (target.internal || target.archivedAt)
      throw new Error("Parent agent is internal or archived");
    if (target.workspaceId !== record.workspaceId)
      throw new Error("Cross-workspace parent transfer is unsupported");
    ancestor = getParentAddressFromLabels(target.labels, serverId);
  }
}
