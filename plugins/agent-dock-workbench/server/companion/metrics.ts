import type { CompanionService } from "./service.js";
import type { PaseoAgentTimelineHandle } from "@getpaseo/plugin/server";
import type { CompanionState } from "../../shared/companion.js";

type Page = Awaited<ReturnType<PaseoAgentTimelineHandle["refetch"]>>;
type Progress = CompanionState["timelineProgress"];
interface Counter {
  seq: number;
  events: number;
  compactions: number;
  eventKeys: Set<number>;
  compactionKeys: Set<number>;
}
function counter(previous: Progress): Counter {
  return {
    seq: previous?.seq ?? 0,
    events: previous?.events ?? 0,
    compactions: previous?.compactions ?? 0,
    eventKeys: new Set(previous?.eventKeys),
    compactionKeys: new Set(previous?.compactionKeys),
  };
}
function consume(value: Counter, page: Page) {
  if (page.error) throw new Error(page.error);
  for (const entry of page.entries) {
    value.seq = Math.max(value.seq, entry.seqEnd);
    if (!value.eventKeys.has(entry.seqStart)) {
      value.events++;
      value.eventKeys.add(entry.seqStart);
    }
    if (
      entry.item.type === "compaction" &&
      entry.item.status === "completed" &&
      !value.compactionKeys.has(entry.seqStart)
    ) {
      value.compactions++;
      value.compactionKeys.add(entry.seqStart);
    }
  }
  value.seq = Math.max(value.seq, (page.window?.nextSeq ?? 1) - 1);
}
async function first(timeline: PaseoAgentTimelineHandle, previous: Progress) {
  let page = await timeline.refetch(
    previous
      ? { direction: "after", cursor: { epoch: previous.epoch, seq: previous.seq }, limit: 1000 }
      : { direction: "tail", limit: 1000 },
  );
  if (previous && (page.staleCursor || page.reset || page.epoch !== previous.epoch)) {
    previous = undefined;
    page = await timeline.refetch({ direction: "tail", limit: 1000 });
  }
  return { previous, page };
}
function validateNext(page: Page, next: Page, epoch: string) {
  if (next.epoch !== epoch || next.staleCursor || next.reset)
    throw new Error("统计期间原生会话历史已替换，请重试");
  if (
    next.startCursor?.seq === page.startCursor?.seq &&
    next.endCursor?.seq === page.endCursor?.seq
  )
    throw new Error("原生历史分页没有进展");
}

// Read older projected pages once, then only catch up from the durable native cursor.
export async function timelineMetrics(service: CompanionService, agentId: string) {
  const state = await service.snapshot();
  const old = state.timelineProgress?.agentId === agentId ? state.timelineProgress : undefined;
  const timeline = service.paseo.agents.ref(agentId).timeline;
  const start = await first(timeline, old);
  let page = start.page;
  const previous = start.previous;
  const value = counter(previous);
  const epoch = page.epoch;
  const initial = !previous;
  while (true) {
    service.abort.signal.throwIfAborted();
    consume(value, page);
    const more = initial ? page.hasOlder : page.hasNewer;
    const cursor = initial ? page.startCursor : page.endCursor;
    if (!more || !cursor) break;
    const next = await timeline.refetch({
      direction: initial ? "before" : "after",
      cursor,
      limit: 1000,
    });
    validateNext(page, next, epoch);
    page = next;
  }
  if (epoch)
    await service.mutate((draft) => {
      draft.timelineProgress = {
        ...value,
        agentId,
        epoch,
        eventKeys: Array.from(value.eventKeys)
          .sort((a, b) => a - b)
          .slice(-128),
        compactionKeys: Array.from(value.compactionKeys)
          .sort((a, b) => a - b)
          .slice(-128),
      };
    });
  return { events: value.events, compactions: value.compactions };
}
