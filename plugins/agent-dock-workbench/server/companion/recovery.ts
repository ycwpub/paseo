import { randomUUID } from "node:crypto";
import type { PaseoAgentHandle, PaseoAgentTimelineHandle } from "@getpaseo/plugin/server";
import type { CompanionState } from "../../shared/companion.js";
import type { CompanionService } from "./service.js";
import { onTurn } from "./tasks.js";

type Page = Awaited<ReturnType<PaseoAgentTimelineHandle["refetch"]>>;
type Action = CompanionState["recoveryAudit"][number]["action"];
export async function auditRecovery(
  service: CompanionService,
  subjectId: string,
  key: string,
  action: Action,
  detail: string,
) {
  await service.mutate((state) => {
    if (
      state.recoveryAudit.some(
        (item) =>
          item.subjectId === subjectId &&
          item.key === key &&
          item.action === action &&
          item.detail === detail,
      )
    )
      return;
    state.recoveryAudit.push({
      id: randomUUID(),
      subjectId,
      key,
      action,
      detail,
      at: service.stamp(),
    });
  });
}

interface Candidate {
  id: string;
  agentId: string;
  messageId?: string;
  turnId?: string;
}
async function matchedHistory(service: CompanionService, candidate: Candidate) {
  const timeline = service.paseo.agents.ref(candidate.agentId).timeline;
  let page = await timeline.refetch({
    direction: "tail",
    limit: 1000,
    wholeTurns: true,
    projection: "canonical",
  });
  const epoch = page.epoch;
  const rows = new Map<number, Page["entries"][number]>();
  for (let count = 0; count < 100; count++) {
    service.abort.signal.throwIfAborted();
    if (
      page.error ||
      page.gap ||
      page.staleCursor ||
      page.epoch !== epoch ||
      (count > 0 && page.reset)
    )
      throw new Error(page.error || "Native history changed or has a gap during reconstruction");
    for (const row of page.entries) rows.set(row.seqStart, row);
    const entries = Array.from(rows.values()).sort((a, b) => a.seqStart - b.seqStart);
    const request = entries.find(
      (row) =>
        row.item.type === "user_message" &&
        (candidate.messageId
          ? [row.item.messageId, row.item.clientMessageId].includes(candidate.messageId)
          : row.turnId === candidate.turnId),
    );
    if (request?.turnId) {
      const turn = entries.filter(
        (row) => row.turnId === request.turnId && row.seqStart >= request.seqStart,
      );
      const reply = turn.findLast(
        (row) => row.item.type === "assistant_message" && row.item.text.trim(),
      );
      const failure = turn.findLast((row) => row.item.type === "error");
      return { request, reply, failure, epoch, seq: Math.max(...turn.map((row) => row.seqEnd)) };
    }
    if (!page.hasOlder || !page.startCursor) return;
    const next = await timeline.refetch({
      direction: "before",
      cursor: page.startCursor,
      limit: 1000,
      wholeTurns: true,
      projection: "canonical",
    });
    if (next.startCursor?.seq === page.startCursor.seq)
      throw new Error("Native history pagination made no progress");
    page = next;
  }
  throw new Error("Native history reconstruction exceeded 100 pages; inspect the session");
}

function reconstructionCandidates(state: CompanionState): Candidate[] {
  return [
    ...state.tasks
      .filter(
        (task) =>
          task.ownerAgentId === state.mainAgentId &&
          task.state === "running" &&
          !task.pausedAt &&
          task.agentId &&
          (task.dispatch?.state === "sent" || task.observedTurnId),
      )
      .map((task) => ({
        id: task.id,
        agentId: task.agentId!,
        messageId: task.dispatch?.key,
        turnId: task.observedTurnId,
      })),
    ...state.handoffs
      .filter((item) => item.toAgentId && item.briefing.state === "enqueued")
      .map((item) => ({
        id: item.id,
        agentId: item.toAgentId!,
        messageId: item.briefing.messageId ?? item.id,
      })),
    ...state.maintenance
      .filter((item) => item.state === "running")
      .map((item) => ({ id: item.id, agentId: item.agentId, messageId: item.id })),
  ];
}

async function observableNative(agent: PaseoAgentHandle) {
  const native = await agent.refresh();
  const queue = await agent.queue.list();
  if (
    !native ||
    native.agent.archivedAt ||
    native.agent.activeTurn ||
    !["idle", "error"].includes(native.agent.status) ||
    native.agent.pendingPermissions?.length ||
    queue.held ||
    queue.items.length
  )
    return;
  return native.agent;
}

export async function reconstructTurns(service: CompanionService) {
  const candidates = reconstructionCandidates(await service.snapshot());
  for (const candidate of candidates) {
    const key = candidate.messageId ?? candidate.turnId!;
    try {
      const agent = service.paseo.agents.ref(candidate.agentId);
      const native = await observableNative(agent);
      if (!native) {
        await auditRecovery(
          service,
          candidate.id,
          key,
          "deferred",
          "Native session missing, archived, active, waiting for permission or queued; not reconstructed",
        );
        continue;
      }
      const evidence = await matchedHistory(service, candidate);
      if (
        !evidence ||
        (!evidence.reply && !evidence.failure) ||
        (native.status === "error" && !evidence.failure)
      ) {
        await auditRecovery(
          service,
          candidate.id,
          key,
          "deferred",
          "No dispatch-matched reply/error with a native turn ID; inspect session, no guessed completion",
        );
        continue;
      }
      // Recheck after history I/O so a newly active/queued turn cannot masquerade as terminal.
      const fresh = await observableNative(agent);
      if (!fresh || (fresh.status === "error" && !evidence.failure)) continue;
      const error = evidence.failure?.item;
      const reply = evidence.reply?.item;
      await onTurn(
        service,
        candidate.agentId,
        evidence.request.turnId!,
        error?.type === "error"
          ? { kind: "failed", error: { message: error.message } }
          : { kind: "completed" },
        candidate.messageId,
        reply?.type === "assistant_message" ? reply.text : undefined,
        { subjectId: candidate.id, key, epoch: evidence.epoch, seq: evidence.seq },
      );
    } catch (error) {
      await auditRecovery(service, candidate.id, key, "failed", String(error));
    }
  }
}

// Reference-style read-only path index from the latest 1000 native rows. Never read the files.
export async function collectFileRefs(service: CompanionService, agentId: string) {
  const page = await service.paseo.agents
    .ref(agentId)
    .timeline.refetch({ direction: "tail", limit: 1000 });
  if (page.error || page.gap || page.staleCursor)
    throw new Error(page.error || "Cannot pack incomplete native history");
  const refs = new Map<string, { count: number; seq: number }>();
  for (const entry of page.entries) {
    if (!["user_message", "tool_call"].includes(entry.item.type)) continue;
    const text = entry.item.type === "user_message" ? entry.item.text : JSON.stringify(entry.item);
    for (const match of text
      .slice(0, 20000)
      .matchAll(/(?:^|[\s"'`([=:,])((?:\/[\w.@+\-\u4e00-\u9fff]+){2,})/g)) {
      const path = match[1].slice(0, 300);
      if (
        /^\/(?:dev|proc|bin|sbin|System)\/|^\/usr\/(?:bin|lib)\/|^\/private\/var\/folders\/|^\/opt\/homebrew\/bin\//.test(
          path,
        )
      )
        continue;
      const old = refs.get(path);
      refs.set(path, { count: (old?.count ?? 0) + 1, seq: Math.max(old?.seq ?? 0, entry.seqEnd) });
    }
  }
  return Array.from(refs)
    .sort((a, b) => b[1].count - a[1].count || b[1].seq - a[1].seq)
    .slice(0, 30)
    .map(([path]) => path);
}
