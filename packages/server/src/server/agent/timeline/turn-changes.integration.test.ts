import { describe, expect, test } from "vitest";
import type { AgentTurnChangesSnapshot } from "../agent-sdk-types.js";
import { TimelineProjection } from "../timeline-projection.js";
import { MemoryTimelineBackend } from "./internal/memory-backend.js";

const changes: AgentTurnChangesSnapshot = { repositories: [] };
const timestamp = "2026-12-05T00:00:00.000Z";

describe("turn changes on projected timelines", () => {
  test("stamps the completed assistant row without losing turn metrics", () => {
    const projection = new TimelineProjection([
      {
        seq: 1,
        timestamp,
        turnId: "turn-1",
        item: { type: "assistant_message", text: "Done", messageId: "message-1" },
      },
    ]);
    projection.stampTurnMetrics([], "turn-1");
    expect(projection.stampTurnChanges(changes, "turn-1")).toMatchObject({
      turnMetrics: [],
      item: { type: "assistant_message", text: "Done", turnChanges: changes },
    });
    expect(projection.getRows()[0]?.item).toMatchObject({ turnChanges: changes });
  });

  test("does not stamp a different turn or a provider-switch segment", () => {
    const projection = new TimelineProjection([
      {
        seq: 1,
        timestamp,
        turnId: "turn-1",
        item: { type: "assistant_message", text: "Old segment" },
      },
    ]);
    expect(projection.stampTurnChanges(changes, "other-turn")).toBeNull();
    projection.retire({ seq: 2, retireFromSeq: 1 });
    expect(projection.stampTurnChanges(changes, "turn-1")).toBeNull();
  });

  test("memory backend exposes stamped changes in fetched projected rows", () => {
    const backend = new MemoryTimelineBackend();
    const scope = { agentId: "agent-1" };
    backend.create(scope, {
      entries: [{ item: { type: "assistant_message", text: "Finished" }, turnId: "turn-1" }],
      timestamp,
    });
    backend.stampTurnChanges(scope, changes, { turnId: "turn-1" });
    expect(backend.fetch(scope, { direction: "tail" }).rows[0]?.item).toMatchObject({
      turnChanges: changes,
    });
  });
});
