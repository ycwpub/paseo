import { expect, test } from "vitest";
import { snapshotLarkRelayQueue } from "./lark-relay-queue-snapshot.js";

test("uses receipt time when Lark omits or supplies an invalid creation time", () => {
  const nowIso = "2026-12-02T08:00:00.000Z";
  const queues = new Map([
    [
      "agent",
      [null, Number.NaN].map((createTime, index) => ({
        botId: "bot",
        agentId: "agent",
        nowIso,
        event: { messageId: String(index), text: "Question", createTime },
      })),
    ],
  ]);
  expect(snapshotLarkRelayQueue(queues).map((message) => message.createdAt)).toEqual([
    nowIso,
    nowIso,
  ]);
});
