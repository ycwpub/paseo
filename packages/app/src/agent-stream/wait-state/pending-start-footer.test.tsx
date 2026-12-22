// @vitest-environment jsdom
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentWaitState } from "@getpaseo/protocol/messages";
import { TurnFooter } from "../turn-footer";
import type { StreamStrategy } from "../strategy";

const initialSource = { serverId: "host", agentId: "a" };
const canceledSource = { serverId: "host", agentId: "a" };
const state = vi.hoisted(() => ({
  connected: true,
  sessions: {
    host: {
      serverInfo: { features: { agentWaitState: true } },
      agents: new Map<
        string,
        {
          status: string;
          waitState?: AgentWaitState;
          pendingPrompt?: { text: string; since: string; clientMessageId?: string } | null;
        }
      >(),
    },
  },
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (select: (value: typeof state) => unknown) => select(state),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeIsConnected: () => state.connected,
}));
vi.mock("@/components/retained-panel", () => ({ useRetainedPanelActive: () => true }));
vi.mock("@/components/message", () => ({
  AssistantTurnFooter: () => null,
  LiveElapsed: () => null,
  STREAM_METADATA_FONT_SIZE: 12,
  UserMessage: ({ message }: { message: string }) => (
    <div data-testid="pending-user-message">{message}</div>
  ),
}));
vi.mock("@/components/assistant-fork-menu", () => ({ AssistantForkMenu: () => null }));
vi.mock("@/components/synced-loader", () => ({ SyncedLoader: () => null }));
vi.mock("../turn-changes", () => ({ TurnChanges: () => null }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("first pending start footer", () => {
  it.each(["idle", "initializing"])(
    "renders a %s Provider wait without an active turn or history and removes it on cancel",
    (status) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-01T00:10:00Z"));
      const agent = {
        status,
        waitState: {
          reason: "provider",
          since: "2026-12-01T00:09:55Z",
        } as AgentWaitState | undefined,
      };
      state.sessions.host.agents.set("a", agent);
      const props = {
        isRunning: false,
        inFlightTurnStartedAt: null,
        host: null,
        items: [],
        strategy: {} as StreamStrategy,
        supportsTimelineCursor: false,
      };
      const view = render(<TurnFooter {...props} waitSource={initialSource} />);
      expect(view.getByTestId("agent-wait-reason").textContent).toContain("5s");
      agent.waitState = undefined;
      view.rerender(<TurnFooter {...props} waitSource={canceledSource} />);
      expect(view.queryByTestId("agent-wait-reason")).toBeNull();
      expect(view.queryByTestId("turn-working-indicator")).toBeNull();
    },
  );

  it("renders the pending original prompt above the wait indicator until the turn starts", () => {
    const agent = {
      status: "idle",
      waitState: { reason: "provider", since: "2026-12-01T00:09:55Z" } as AgentWaitState,
    };
    state.sessions.host.agents.set("a", agent);
    const props = {
      isRunning: false,
      inFlightTurnStartedAt: null,
      host: null,
      items: [],
      strategy: {} as StreamStrategy,
      supportsTimelineCursor: false,
      pendingPrompt: {
        text: "飞书里的原始问题",
        since: "2026-12-01T00:09:54Z",
      },
    };
    const view = render(<TurnFooter {...props} waitSource={initialSource} />);
    expect(view.getByTestId("pending-user-prompt").textContent).toContain("飞书里的原始问题");
    view.rerender(<TurnFooter {...props} pendingPrompt={null} waitSource={initialSource} />);
    expect(view.queryByTestId("pending-user-prompt")).toBeNull();
  });
});
