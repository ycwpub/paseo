// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { AgentWaitIndicator } from "./agent-wait-indicator";
import type { AgentWaitState } from "@getpaseo/protocol/messages";

interface TestSession {
  connectionStatus: string;
  serverInfo: { features: { agentWaitState?: boolean; runLiveness?: boolean } };
  agents: Map<
    string,
    {
      status: string;
      waitState?: AgentWaitState;
      runLiveness?: import("@getpaseo/protocol/agent-wait-state").AgentRunLiveness;
    }
  >;
}
const state = vi.hoisted(() => ({ sessions: {} as Record<string, TestSession> }));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (select: (value: unknown) => unknown) => select(state),
}));
vi.mock("@/components/retained-panel", () => ({ useRetainedPanelActive: () => true }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeIsConnected: (id: string) => state.sessions[id]?.connectionStatus === "connected",
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
beforeEach(async () => {
  await i18n.changeLanguage("zh-CN");
});
describe("visible current wait", () => {
  it("R1 mounts explicit provider subtype and stalled state only on capable current hosts", () => {
    const agent = {
      status: "running",
      waitState: {
        reason: "provider" as const,
        subtype: "capacity" as const,
        since: new Date().toISOString(),
      },
      runLiveness: {
        runId: "r",
        runtimeGeneration: 1,
        lastProgressAt: new Date().toISOString(),
        stalled: true,
      },
    };
    const session: TestSession = {
      connectionStatus: "connected",
      serverInfo: { features: { agentWaitState: true, runLiveness: true } },
      agents: new Map([["a", agent]]),
    };
    state.sessions = { host: session };
    const view = render(<AgentWaitIndicator serverId="host" agentId="a" />);
    expect(view.getByTestId("agent-wait-reason").textContent).toContain("Provider capacity");
    expect(view.getByTestId("agent-wait-reason").textContent).toContain("No new progress");
    session.serverInfo.features.runLiveness = false;
    view.rerender(<AgentWaitIndicator serverId="host" agentId="a" />);
    expect(view.getByTestId("agent-wait-reason").textContent).not.toContain("Provider capacity");
    expect(view.getByTestId("agent-wait-reason").textContent).not.toContain("No new progress");
    session.serverInfo.features.runLiveness = true;
    session.connectionStatus = "disconnected";
    view.rerender(<AgentWaitIndicator serverId="host" agentId="a" />);
    expect(view.queryByTestId("agent-wait-reason")).toBeNull();
  });
  it("ticks from reason entry, resets on transition, and hides disconnected or idle agents", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:10:00Z"));
    const agent: { status: string; waitState: AgentWaitState } = {
      status: "running",
      waitState: { reason: "permission", detail: "shell", since: "2026-12-01T00:09:55Z" },
    };
    const session = {
      connectionStatus: "connected",
      serverInfo: { features: { agentWaitState: true } },
      agents: new Map([["a", agent]]),
    };
    state.sessions = { host: session };
    const view = render(<AgentWaitIndicator serverId="host" agentId="a" />);
    expect(view.getByTestId("agent-wait-reason").textContent).toContain("等待权限确认");
    expect(view.getByTestId("agent-wait-reason").textContent).toContain("5s");
    act(() => vi.advanceTimersByTime(2000));
    expect(view.getByTestId("agent-wait-reason").textContent).toContain("7s");
    agent.waitState = { reason: "tool", detail: "shell", since: "2026-12-01T00:10:02Z" };
    view.rerender(<AgentWaitIndicator serverId="host" agentId="a" />);
    expect(view.getByTestId("agent-wait-reason").textContent).toContain("等待工具完成");
    expect(view.getByTestId("agent-wait-reason").textContent).toContain("0s");
    session.connectionStatus = "disconnected";
    view.rerender(<AgentWaitIndicator serverId="host" agentId="a" />);
    expect(view.queryByTestId("agent-wait-reason")).toBeNull();
    session.connectionStatus = "connected";
    agent.status = "idle";
    view.rerender(<AgentWaitIndicator serverId="host" agentId="a" />);
    expect(view.queryByTestId("agent-wait-reason")).toBeNull();
  });
  it("does not reinterpret a turn age as wait time on an older host", () => {
    state.sessions = {
      host: {
        connectionStatus: "connected",
        serverInfo: { features: {} },
        agents: new Map([["a", { status: "running" }]]),
      },
    };
    const view = render(<AgentWaitIndicator serverId="host" agentId="a" />);
    expect(view.queryByTestId("agent-wait-reason")).toBeNull();
  });
  it("shows the model concurrency lock wait with elapsed time from the lock wait start", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:10:00Z"));
    const agent: { status: string; waitState?: AgentWaitState } = {
      status: "idle",
      waitState: {
        reason: "provider",
        subtype: "capacity",
        since: "2026-12-01T00:09:00Z",
        lockWait: {
          key: "ledger-model",
          limit: 1,
          since: "2026-12-01T00:09:55Z",
        },
      },
    };
    state.sessions = {
      host: {
        connectionStatus: "connected",
        serverInfo: { features: { agentWaitState: true, runLiveness: true } },
        agents: new Map([["a", agent]]),
      },
    };
    const view = render(<AgentWaitIndicator serverId="host" agentId="a" />);
    const label = view.getByTestId("agent-wait-reason").textContent ?? "";
    expect(label).toContain("正在等待模型并发锁");
    expect(label).toContain("5s");
    expect(label).not.toContain("Provider capacity");
    act(() => vi.advanceTimersByTime(2000));
    expect(view.getByTestId("agent-wait-reason").textContent).toContain("7s");
  });
  it("ticks an explicitly reported pending Provider start even while public status is idle", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:10:00Z"));
    const agent: { status: string; waitState?: AgentWaitState } = {
      status: "idle",
      waitState: { reason: "provider", since: "2026-12-01T00:09:55Z" },
    };
    state.sessions = {
      host: {
        connectionStatus: "connected",
        serverInfo: { features: { agentWaitState: true } },
        agents: new Map([["a", agent]]),
      },
    };
    const view = render(<AgentWaitIndicator serverId="host" agentId="a" />);
    expect(view.getByTestId("agent-wait-reason").textContent).toContain("5s");
    act(() => vi.advanceTimersByTime(2000));
    expect(view.getByTestId("agent-wait-reason").textContent).toContain("7s");
    agent.waitState = undefined;
    view.rerender(<AgentWaitIndicator serverId="host" agentId="a" />);
    expect(view.queryByTestId("agent-wait-reason")).toBeNull();
  });
});
