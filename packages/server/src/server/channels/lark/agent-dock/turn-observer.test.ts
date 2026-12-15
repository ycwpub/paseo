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
  it("forwards bounded reasoning and assistant progress only while enabled", async () => {
    let enabled = false;
    const update = vi.fn(async () => {});
    const observer = new LarkNativeTurnObserver({
      source: async () => ({ binding, origin: "web" }),
      blocked: () => false,
      progressMessagesEnabled: () => enabled,
      update,
    });
    await observer.handle(stream({ type: "turn_started", provider: "claude", turnId: "progress" }));
    await observer.handle(
      stream({
        type: "timeline",
        provider: "claude",
        turnId: "progress",
        item: { type: "reasoning", text: "hidden thought" },
      }),
    );
    expect(update).toHaveBeenCalledOnce();
    enabled = true;
    await observer.handle(
      stream({
        type: "timeline",
        provider: "claude",
        turnId: "progress",
        item: { type: "reasoning", text: "visible thought" },
      }),
    );
    expect(update).toHaveBeenLastCalledWith(
      binding,
      expect.objectContaining({
        state: "running",
        trace: ["visible thought"],
      }),
    );
    await observer.handle(
      stream({
        type: "timeline",
        provider: "claude",
        turnId: "progress",
        item: { type: "assistant_message", text: "answer" },
      }),
    );
    expect(update).toHaveBeenLastCalledWith(
      binding,
      expect.objectContaining({
        state: "running",
        text: "answer",
      }),
    );
    await observer.handle(
      stream({ type: "turn_completed", provider: "claude", turnId: "progress" }),
    );
    expect(update).toHaveBeenLastCalledWith(
      binding,
      expect.objectContaining({
        state: "completed",
        text: "answer",
        trace: ["visible thought"],
      }),
    );
    await observer.close();
  });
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
  it("bounds accumulated reasoning while leaving the final answer intact", async () => {
    const update = vi.fn(async () => {});
    const observer = new LarkNativeTurnObserver({
      source: async () => ({ binding, origin: "web" }),
      blocked: () => false,
      progressMessagesEnabled: () => true,
      update,
    });
    await observer.handle(stream({ type: "turn_started", provider: "claude", turnId: "bounded" }));
    for (let index = 0; index < 25; index++)
      await observer.handle(
        stream({
          type: "timeline",
          provider: "claude",
          turnId: "bounded",
          item: { type: "reasoning", text: `思考${index}` },
        }),
      );
    expect(update.mock.calls.at(-1)?.[1].trace).toHaveLength(20);
    await observer.handle(
      stream({
        type: "timeline",
        provider: "claude",
        turnId: "bounded",
        item: { type: "reasoning", text: "思".repeat(5000) },
      }),
    );
    expect(
      Buffer.byteLength(update.mock.calls.at(-1)?.[1].trace?.join("\n") ?? ""),
    ).toBeLessThanOrEqual(12000);
    await observer.handle(
      stream({
        type: "timeline",
        provider: "claude",
        turnId: "bounded",
        item: { type: "assistant_message", text: "完整最终答案" },
      }),
    );
    await observer.handle(
      stream({ type: "turn_completed", provider: "claude", turnId: "bounded" }),
    );
    expect(update).toHaveBeenLastCalledWith(
      binding,
      expect.objectContaining({ text: "完整最终答案", state: "completed" }),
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
