import { describe, expect, it, vi } from "vitest";
import type { AgentManagerEvent } from "../../../agent/agent-manager.js";
import { LarkNativeTurnObserver } from "./turn-observer.js";

const binding = {
  botId: "b",
  appId: "app",
  chatId: "chat",
  agentId: "a",
  replyMessageId: "root",
  operatorOpenId: "user",
};
function stream(
  event: Extract<AgentManagerEvent, { type: "agent_stream" }>["event"],
): AgentManagerEvent {
  return { type: "agent_stream", agentId: "a", event };
}
describe("native Lark turn observer", () => {
  it("retries the exact turn attribution when acceptance follows turn_started", async () => {
    let accepted = false;
    const update = vi.fn(async () => {});
    const observer = new LarkNativeTurnObserver({
      source: async () => (accepted ? { binding, origin: "web" } : null),
      update,
      blocked: () => false,
    });
    await observer.handle(stream({ type: "turn_started", provider: "claude", turnId: "race" }));
    accepted = true;
    await observer.handle(
      stream({
        type: "timeline",
        provider: "claude",
        turnId: "race",
        item: { type: "assistant_message", text: "Accepted answer" },
      }),
    );
    await observer.handle(stream({ type: "turn_completed", provider: "claude", turnId: "race" }));
    expect(update).toHaveBeenLastCalledWith(
      binding,
      expect.objectContaining({ turnId: "race", state: "completed", text: "Accepted answer" }),
    );
    await observer.close();
  });
  it("does not infer attribution, turn IDs or permission ownership", async () => {
    const source = vi.fn(async () => null);
    const update = vi.fn(async () => {});
    const observer = new LarkNativeTurnObserver({ source, update, blocked: () => false });
    await observer.handle(stream({ type: "turn_started", provider: "claude" }));
    await observer.handle(
      stream({ type: "turn_completed", provider: "claude", turnId: "missing-start" }),
    );
    expect(source).not.toHaveBeenCalled();
    await observer.handle(
      stream({ type: "turn_started", provider: "claude", turnId: "unattributed" }),
    );
    await observer.handle(
      stream({ type: "turn_completed", provider: "claude", turnId: "unattributed" }),
    );
    expect(update).not.toHaveBeenCalled();
    await observer.close();
  });
  it("buffers scheduled progress so silent completions can be filtered by the sync policy", async () => {
    const update = vi.fn(async () => {});
    const observer = new LarkNativeTurnObserver({
      source: async () => ({ binding, origin: "schedule" }),
      update,
      blocked: () => false,
    });
    await observer.handle(
      stream({ type: "turn_started", provider: "claude", turnId: "scheduled" }),
    );
    expect(update).not.toHaveBeenCalled();
    await observer.handle(
      stream({
        type: "timeline",
        provider: "claude",
        turnId: "scheduled",
        item: { type: "assistant_message", text: "NO_REPLY" },
      }),
    );
    await observer.handle(
      stream({ type: "turn_completed", provider: "claude", turnId: "scheduled" }),
    );
    expect(update).toHaveBeenCalledExactlyOnceWith(
      binding,
      expect.objectContaining({ origin: "schedule", state: "completed", text: "NO_REPLY" }),
    );
    await observer.close();
  });
  it("does not acquire a turn owned by the native Lark relay", async () => {
    const source = vi.fn(async () => ({ binding, origin: "api" }));
    const update = vi.fn(async () => {});
    const observer = new LarkNativeTurnObserver({ source, update, blocked: () => true });
    await observer.handle(stream({ type: "turn_started", provider: "claude", turnId: "lark" }));
    await observer.handle(stream({ type: "turn_completed", provider: "claude", turnId: "lark" }));
    expect(source).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    await observer.close();
  });
  it("never redirects an old turn to replacement attribution and drains on close", async () => {
    const update = vi.fn(async () => {});
    const source = vi.fn(async () => ({ binding: { ...binding }, origin: "web" }));
    const observer = new LarkNativeTurnObserver({ source, update, blocked: () => false });
    await observer.handle(stream({ type: "turn_started", provider: "claude", turnId: "old" }));
    source.mockResolvedValue({ binding: { ...binding, chatId: "replacement" }, origin: "web" });
    await observer.handle(stream({ type: "turn_started", provider: "claude", turnId: "new" }));
    expect(update).toHaveBeenNthCalledWith(
      2,
      binding,
      expect.objectContaining({ turnId: "old", state: "interrupted" }),
    );
    await observer.handle(stream({ type: "turn_completed", provider: "claude", turnId: "old" }));
    expect(update).toHaveBeenCalledTimes(3);
    await observer.close();
    await observer.handle(stream({ type: "turn_completed", provider: "claude", turnId: "new" }));
    expect(update).toHaveBeenCalledTimes(3);
  });
  it("relinquishes attribution if a native relay takes over before completion", async () => {
    let blocked = false;
    const update = vi.fn(async () => {});
    const observer = new LarkNativeTurnObserver({
      source: async () => ({ binding, origin: "web" }),
      update,
      blocked: () => blocked,
    });
    await observer.handle(
      stream({ type: "turn_started", provider: "claude", turnId: "taken-over" }),
    );
    blocked = true;
    await observer.handle(
      stream({
        type: "timeline",
        provider: "claude",
        turnId: "taken-over",
        item: { type: "assistant_message", text: "Already delivered by relay" },
      }),
    );
    blocked = false;
    await observer.handle(
      stream({ type: "turn_completed", provider: "claude", turnId: "taken-over" }),
    );
    expect(update).toHaveBeenCalledOnce();
    await observer.close();
  });
});
