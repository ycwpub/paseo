import { describe, expect, it } from "vitest";
import type { StreamItem } from "@/types/stream";
import { visiblePendingPrompt } from "./visible-pending-prompt";

const pendingPrompt = {
  text: "原始用户输入",
  since: "2026-12-01T00:09:55.000Z",
  clientMessageId: "client-1",
};

function userMessage(overrides: Partial<Extract<StreamItem, { kind: "user_message" }>>) {
  return {
    kind: "user_message" as const,
    id: "message-1",
    text: "原始用户输入",
    timestamp: new Date("2026-12-01T00:09:56.000Z"),
    ...overrides,
  };
}

describe("visiblePendingPrompt", () => {
  it("shows the pending prompt while the timeline has no matching user message", () => {
    expect(visiblePendingPrompt(pendingPrompt, [])).toEqual(pendingPrompt);
  });

  it("hides the pending prompt once a matching user message is rendered", () => {
    expect(
      visiblePendingPrompt(pendingPrompt, [userMessage({ clientMessageId: "client-1" })]),
    ).toBeNull();
    expect(visiblePendingPrompt(pendingPrompt, [userMessage({ text: "原始用户输入" })])).toBeNull();
    expect(visiblePendingPrompt(pendingPrompt, [userMessage({ text: "其他输入" })])).toEqual(
      pendingPrompt,
    );
  });
});
