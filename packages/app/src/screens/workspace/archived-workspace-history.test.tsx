import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { usePaneFocus } from "@/panels/pane-context";
import type { AgentScreenAgent } from "@/hooks/use-agent-screen-state-machine";
import type { AgentTimelineState } from "@/stores/session-store";
import type { ViewedTimelineUiBridge } from "@/timeline/viewed-timeline-sync";
import {
  buildArchivedHistoryStreamProps,
  retainArchivedHistoryVisibility,
  ArchivedHistoryFocusScope,
} from "./archived-workspace-history";

const agent: AgentScreenAgent = {
  id: "agent-a",
  serverId: "host-a",
  workspaceId: "workspace-a",
  cwd: "/repo",
  provider: "claude",
  status: "running",
  capabilities: {
    supportsStreaming: true,
    supportsSessionPersistence: true,
    supportsDynamicModes: true,
    supportsMcpServers: true,
    supportsReasoningStream: true,
    supportsToolInvocations: true,
    supportsRewindConversation: true,
    supportsRewindFiles: true,
    supportsRewindBoth: true,
  },
};

function buildProps(timeline: AgentTimelineState = { status: "cold" }) {
  return buildArchivedHistoryStreamProps({
    serverId: "host-a",
    workspaceId: "workspace-a",
    agentId: "agent-a",
    agent,
    timeline,
    timelineStatus: "checking",
  });
}

describe("archived workspace history", () => {
  it("supplies the required chat search focus context outside workspace panes", () => {
    function SearchFocusConsumer() {
      const focus = usePaneFocus();
      return createElement("span", null, String(focus.isInteractive));
    }
    for (const focused of [true, false]) {
      const markup = renderToStaticMarkup(
        <ArchivedHistoryFocusScope focused={focused}>
          <SearchFocusConsumer />
        </ArchivedHistoryFocusScope>,
      );
      expect(markup).toBe(`<span>${String(focused)}</span>`);
    }
  });
  it("removes write capabilities even when the archived workspace agent still reads running", () => {
    const props = buildProps();
    expect(props?.context).toEqual({
      id: "agent-a",
      serverId: "host-a",
      cwd: "/repo",
      provider: "claude",
      status: "closed",
    });
    expect(props?.readOnly).toBe(true);
    expect(props?.pendingPermissions.size).toBe(0);
    expect(props?.pendingMessageSubmissions).toEqual([]);
    expect(props?.turnPresentation).toEqual({
      isActive: false,
      isCancelling: false,
      startedAt: null,
      turnId: null,
    });
    expect(props?.onOpenWorkspaceFile).toBeUndefined();
    expect(agent.status).toBe("running");
    expect(agent.capabilities?.supportsRewindFiles).toBe(true);
  });

  it("renders the original cached and authoritative transcript without restoring the workspace", () => {
    const items: Extract<AgentTimelineState, { status: "painted" }>["items"] = [
      { kind: "user_message", id: "prompt-a", text: "Original question", timestamp: new Date(1) },
    ];
    const cached = buildProps({ status: "painted", items });
    expect(cached?.streamItems).toBe(items);
    expect(cached?.revealInitialHistory).toBe(true);
    expect(cached?.isInitialHistoryLoading).toBe(false);
    expect(cached?.isAuthoritativeHistoryReady).toBe(false);
    const synced = buildProps({
      status: "synced",
      items,
      range: null,
      older: "available",
      newer: "none",
    });
    expect(synced?.streamItems).toBe(items);
    expect(synced?.isAuthoritativeHistoryReady).toBe(true);
    expect(synced?.historyPagination).toBeUndefined();
    expect(buildProps()?.isInitialHistoryLoading).toBe(true);
  });

  it("never renders another workspace or host's agent as this history target", () => {
    for (const candidate of [
      null,
      { ...agent, id: "agent-b" },
      { ...agent, serverId: "host-b" },
      { ...agent, workspaceId: "workspace-b" },
    ]) {
      expect(
        buildArchivedHistoryStreamProps({
          serverId: "host-a",
          workspaceId: "workspace-a",
          agentId: "agent-a",
          agent: candidate,
          timeline: { status: "cold" },
          timelineStatus: "checking",
        }),
      ).toBeNull();
    }
  });

  it("demands only the visible history target and releases it without consuming the saved tabs", () => {
    const calls: Array<{ sourceId: string; agentIds: string[] }> = [];
    const sync: ViewedTimelineUiBridge = {
      replaceVisibleAgentIds: (sourceId, agentIds) => calls.push({ sourceId, agentIds }),
      subscribe: () => () => {},
      getAgentTimelineStatus: () => "ready",
      getAgentTimelineError: () => null,
      retryVisibleAgentTimeline: () => {},
    };
    const leaveA = retainArchivedHistoryVisibility(sync, "route-a", "agent-a", true);
    const leaveB = retainArchivedHistoryVisibility(sync, "route-b", "agent-b", false);
    leaveA();
    leaveB();
    expect(calls).toEqual([
      { sourceId: "route-a", agentIds: ["agent-a"] },
      { sourceId: "route-b", agentIds: [] },
      { sourceId: "route-a", agentIds: [] },
      { sourceId: "route-b", agentIds: [] },
    ]);
    expect(() => retainArchivedHistoryVisibility(null, "route-a", "agent-a", true)()).not.toThrow();
  });
});
