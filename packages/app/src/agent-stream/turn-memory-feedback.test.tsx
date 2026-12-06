/**
 * @vitest-environment jsdom
 */
import React, { useCallback } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { StreamItem } from "@/types/stream";
import { TurnMemoryFeedback, TurnMemoryProvider } from "./turn-memory-feedback";

const state = vi.hoisted(() => ({
  active: true,
  supported: true,
  connected: true,
  updateMemory: vi.fn(async (_update: unknown) => undefined),
  useMemory: vi.fn(),
  feedback: null as null | (() => Promise<void>),
}));
vi.mock("@/components/retained-panel", () => ({
  useRetainedPanelActive: () => state.active,
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: () => state.supported,
}));
vi.mock("@/hooks/use-memory", () => ({
  useMemory: (...args: unknown[]) => {
    state.useMemory(...args);
    return {
      memory: null,
      isConnected: state.connected,
      isMutating: false,
      mutationError: null,
      updateMemory: state.updateMemory,
    };
  },
}));
vi.mock("./turn-memory-sources", () => ({
  TurnMemorySources: ({
    agentId,
    assistantMessageId,
    isMutating,
    onFeedback,
  }: {
    agentId: string;
    assistantMessageId: string;
    isMutating: boolean;
    onFeedback: (id: string, value: "helpful") => Promise<void>;
  }) => {
    const submitFeedback = useCallback(() => onFeedback("memory-1", "helpful"), [onFeedback]);
    state.feedback = submitFeedback;
    return (
      <button type="button" data-agent={agentId} disabled={isMutating} onClick={submitFeedback}>
        {assistantMessageId}
      </button>
    );
  },
}));

const reply: StreamItem = {
  kind: "assistant_message",
  id: "source-row",
  messageId: "provider-message",
  text: "Done",
  timestamp: new Date(0),
};
const plugin: StreamItem = {
  kind: "plugin",
  id: "plugin-row",
  pluginId: "test",
  pluginItemId: "replacement",
  itemKind: "reply",
  version: 1,
  data: {},
  timestamp: reply.timestamp,
  source: reply,
};
const nonReply: StreamItem = {
  kind: "thought",
  id: "thought",
  text: "",
  timestamp: new Date(0),
  status: "ready",
};
afterEach(cleanup);
beforeEach(() => {
  state.active = true;
  state.supported = true;
  state.connected = true;
  state.feedback = null;
  state.useMemory.mockClear();
  state.updateMemory.mockReset().mockResolvedValue(undefined);
});

test("one conversation owner serves all footers using the original reply identity", () => {
  render(
    <TurnMemoryProvider serverId="host" agentId="agent">
      <TurnMemoryFeedback item={reply} />
      <TurnMemoryFeedback item={plugin} />
    </TurnMemoryProvider>,
  );
  expect(state.useMemory).toHaveBeenCalledTimes(1);
  expect(state.useMemory).toHaveBeenCalledWith("host", { enabled: true });
  const buttons = screen.getAllByText("provider-message");
  expect(buttons).toHaveLength(2);
  expect(buttons[1].getAttribute("data-agent")).toBe("agent");
  fireEvent.click(buttons[1]);
  expect(state.updateMemory).toHaveBeenCalledWith({
    feedback: [{ id: "memory-1", value: "helpful" }],
  });
});

test("unsupported hosts stop querying and do not show source controls", () => {
  state.supported = false;
  render(
    <TurnMemoryProvider serverId="host" agentId="agent">
      <TurnMemoryFeedback item={reply} />
    </TurnMemoryProvider>,
  );
  expect(state.useMemory).toHaveBeenCalledWith("host", { enabled: false });
  expect(screen.queryByRole("button")).toBeNull();
});

test.each(["readOnly", "inactive", "disconnected"] as const)(
  "%s conversations reject feedback at the mutation boundary",
  async (condition) => {
    state.active = condition !== "inactive";
    state.connected = condition !== "disconnected";
    render(
      <TurnMemoryProvider serverId="host" agentId="agent" readOnly={condition === "readOnly"}>
        <TurnMemoryFeedback item={reply} />
      </TurnMemoryProvider>,
    );
    expect(screen.getByRole("button").hasAttribute("disabled")).toBe(true);
    await state.feedback?.();
    expect(state.updateMemory).not.toHaveBeenCalled();
    expect(state.useMemory).toHaveBeenCalledWith("host", {
      enabled: condition !== "inactive",
    });
  },
);

test("rows without a reply cannot acquire another turn's sources", () => {
  render(
    <TurnMemoryProvider serverId="host" agentId="agent">
      <TurnMemoryFeedback item={nonReply} />
    </TurnMemoryProvider>,
  );
  expect(screen.queryByRole("button")).toBeNull();
});

test("feedback failures are handled by the shared mutation owner", async () => {
  state.updateMemory.mockRejectedValueOnce(new Error("offline"));
  render(
    <TurnMemoryProvider serverId="host" agentId="agent">
      <TurnMemoryFeedback item={reply} />
    </TurnMemoryProvider>,
  );
  await expect(state.feedback?.()).resolves.toBeUndefined();
});
