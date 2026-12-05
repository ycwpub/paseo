import { describe, expect, it, vi } from "vitest";
import type { AgentTurnChangesSnapshot } from "@getpaseo/protocol/agent-types";
import type { AgentStreamEventPayload } from "@getpaseo/protocol/messages";
import type { TimelineItemTransform } from "@/plugins/timeline";
import {
  applyStreamEvent,
  reduceStreamUpdate,
  type StreamItem,
} from "./stream";

const turnChanges: AgentTurnChangesSnapshot = {
  repositories: [
    {
      cwd: "/repo",
      files: [
        {
          path: "index.ts",
          isNew: false,
          isDeleted: false,
          additions: 2,
          deletions: 1,
        },
      ],
    },
  ],
};

describe("feature and canonical stream integration", () => {
  it("retains turn membership and changes across promoted blocks and completion", () => {
    const streamed = applyStreamEvent({
      tail: [],
      head: [],
      event: {
        type: "timeline",
        provider: "codex",
        turnId: "turn-1",
        item: {
          type: "assistant_message",
          messageId: "reply-1",
          text: "First.\n\nSecond.",
          turnChanges,
        },
      },
      timestamp: new Date(1),
      timelineCursor: { epoch: "epoch-1", seq: 3, anchorSeq: 2 },
    });
    const completedChanges: AgentTurnChangesSnapshot = { repositories: [] };
    const completed = applyStreamEvent({
      tail: streamed.tail,
      head: streamed.head,
      event: {
        type: "turn_completed",
        provider: "codex",
        turnId: "turn-1",
        turnChanges: completedChanges,
      },
      timestamp: new Date(2),
    });
    expect(completed.head).toEqual([]);
    expect(completed.tail.map((item) => item.turnId)).toEqual([
      "turn-1",
      "turn-1",
    ]);
    expect(completed.tail).toEqual([
      expect.objectContaining({ text: "First.", turnChanges, blockIndex: 0 }),
      expect.objectContaining({
        text: "Second.",
        turnChanges: completedChanges,
        blockIndex: 1,
      }),
    ]);
    expect(completed.tail.map((item) => item.timelineCursor)).toEqual([
      { epoch: "epoch-1", seq: 3, anchorSeq: 2 },
      { epoch: "epoch-1", seq: 3, anchorSeq: 2 },
    ]);
  });

  it("preserves reasoning sources, start time, and actual completion time", () => {
    let tail: StreamItem[] = [];
    let head: StreamItem[] = [];
    const updates: { event: AgentStreamEventPayload; timestamp: Date }[] = [
      {
        event: {
          type: "timeline",
          provider: "claude",
          turnId: "turn-1",
          item: { type: "reasoning", text: "One", source: "thinking" },
        },
        timestamp: new Date(1),
      },
      {
        event: {
          type: "timeline",
          provider: "claude",
          turnId: "turn-1",
          item: { type: "reasoning", text: " two", source: "thinking" },
        },
        timestamp: new Date(2),
      },
      {
        event: {
          type: "timeline",
          provider: "claude",
          turnId: "turn-1",
          item: { type: "reasoning", text: "Summary", source: "text" },
        },
        timestamp: new Date(3),
      },
      {
        event: { type: "turn_completed", provider: "claude", turnId: "turn-1" },
        timestamp: new Date(4),
      },
    ];
    for (const update of updates) {
      ({ tail, head } = applyStreamEvent({ tail, head, ...update }));
    }
    expect(head).toEqual([]);
    expect(tail).toEqual([
      expect.objectContaining({
        kind: "thought",
        source: "thinking",
        text: "One two",
        startedAt: new Date(1),
        completedAt: new Date(4),
        status: "ready",
      }),
      expect.objectContaining({
        kind: "thought",
        source: "text",
        text: "Summary",
        startedAt: new Date(3),
        completedAt: new Date(4),
        status: "ready",
      }),
    ]);
  });

  it("records interruptions without losing the feature activity row or reasoning timing", () => {
    const started = reduceStreamUpdate(
      [],
      {
        type: "timeline",
        provider: "codex",
        turnId: "turn-1",
        item: { type: "reasoning", text: "Working", source: "thinking" },
      },
      new Date(1)
    );
    const interrupted = reduceStreamUpdate(
      started,
      {
        type: "turn_canceled",
        provider: "codex",
        turnId: "turn-1",
        reason: "user",
      },
      new Date(4)
    );
    expect(interrupted).toEqual([
      expect.objectContaining({
        kind: "thought",
        completedAt: new Date(4),
        status: "ready",
      }),
      expect.objectContaining({
        kind: "activity_log",
        turnId: "turn-1",
        activityType: "error",
        metadata: { reason: "user" },
      }),
    ]);
  });

  it("uses canonical transform inputs and retains replaced source metadata", () => {
    const transform = vi.fn<TimelineItemTransform>(({ sourceId }) => [
      {
        type: "plugin",
        id: sourceId,
        pluginId: "review",
        kind: "review",
        version: 1,
        data: { label: "Projected" },
      },
    ]);
    const result = applyStreamEvent({
      tail: [],
      head: [],
      event: {
        type: "timeline",
        provider: "codex",
        turnId: "turn-1",
        item: {
          type: "assistant_message",
          text: "Reply",
          messageId: "reply-1",
          turnChanges,
        },
      },
      timestamp: new Date(1),
      timelineCursor: { epoch: "epoch-1", seq: 3, anchorSeq: 2 },
      transformTimelineItem: transform,
    });
    expect(transform).toHaveBeenCalledTimes(1);
    expect(transform).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: "streaming",
        sourceId: "epoch-1:2",
        item: expect.objectContaining({ type: "assistant_message" }),
      })
    );
    expect(result.tail).toEqual([
      expect.objectContaining({
        kind: "plugin",
        id: "review/epoch-1:2",
        pluginItemId: "epoch-1:2",
        turnId: "turn-1",
        source: expect.objectContaining({
          kind: "assistant_message",
          text: "Reply",
          turnChanges,
          turnId: "turn-1",
        }),
      }),
    ]);
  });

  it("hydrates image-only canonical messages with daemon-upload attachments", () => {
    const images = [
      {
        id: "image-1",
        fileName: "image.png",
        path: "/uploads/image.png",
        mimeType: "image/png",
        size: 42,
      },
    ];
    const result = applyStreamEvent({
      tail: [],
      head: [],
      event: {
        type: "timeline",
        provider: "codex",
        item: { type: "user_message", text: "", messageId: "user-1", images },
      },
      timestamp: new Date(1),
    });
    expect(result.tail).toEqual([
      expect.objectContaining({
        kind: "user_message",
        id: "user-1",
        text: "",
        images: [{ ...images[0], storageType: "daemon-upload" }],
      }),
    ]);
  });
});
