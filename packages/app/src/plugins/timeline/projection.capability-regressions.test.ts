import { expect, it, vi } from "vitest";
import type { StreamItem } from "@/types/stream";
import type { TimelineItemTransform } from "./model";
import { projectPluginTimelineItems } from "./projection";

it("keeps host activity logs out of canonical timeline transformers", () => {
  const source: StreamItem = {
    kind: "activity_log",
    id: "turn-canceled-1",
    turnId: "turn-1",
    timestamp: new Date(0),
    activityType: "error",
    message: "Turn interrupted",
    metadata: { reason: "user_request" },
  };
  const transform: TimelineItemTransform = vi.fn(() => []);

  expect(projectPluginTimelineItems([source], transform)).toEqual([source]);
  expect(transform).not.toHaveBeenCalled();
});
