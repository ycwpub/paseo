import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AggregatedAgent } from "@/hooks/use-aggregated-agents";
import type { AgentHistoryResult } from "@/hooks/use-agent-history";
import type { CommandCenterWorkspaceResult } from "./results";
import { createWorkspaceRanker } from "./workspace-search";
import { useWorkspaceHistorySearch } from "./use-workspace-history-search";

const historyMock = vi.hoisted(() => ({
  result: {} as AgentHistoryResult,
  read: vi.fn(),
}));
vi.mock("@/hooks/use-agent-history", () => ({
  useAgentHistory: (options: unknown) => {
    historyMock.read(options);
    return historyMock.result;
  },
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const answer = "当前宿主环境无独立子 Agent 创建接口";
const agent: AggregatedAgent = {
  id: "answer-agent",
  serverId: "host",
  serverLabel: "Host",
  title: "排查 3 条异常数据告警",
  provider: "codex",
  cwd: "/bamboo",
  workspaceId: "bamboo",
  status: "idle",
  turn: { phase: "open", turnId: null, startedAt: null, cancellationRequestId: null },
  requiresAttention: false,
  attentionReason: null,
  attentionTimestamp: null,
  archivedAt: null,
  createdAt: new Date(0),
  lastActivityAt: new Date(1),
  labels: {},
  projectPlacement: null,
};

let cleanup: (() => void) | undefined;
beforeEach(() => {
  vi.useFakeTimers();
  historyMock.read.mockClear();
  historyMock.result = {
    agents: [agent],
    isLoading: false,
    isInitialLoad: false,
    isRevalidating: false,
    isError: false,
    hasMore: false,
    isLoadingMore: false,
    isSearchSupported: true,
    isSearchTruncated: false,
    isPreviousResults: false,
    searchMatchesByAgentKey: {},
    hostErrors: [],
    refreshAll: async () => {},
    loadMore: () => {},
  };
});
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.useRealTimers();
});

function mount(initialQuery: string) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  let mounted: ReturnType<typeof render>;
  const opened: string[] = [];
  const rank = createWorkspaceRanker();
  let current!: ReturnType<typeof useWorkspaceHistorySearch>;
  function Harness({ query, enabled }: { query: string; enabled: boolean }) {
    current = useWorkspaceHistorySearch(query, { enabled });
    const hit = current.matchedAgents.find((item) => item.workspaceId === "bamboo");
    const row: CommandCenterWorkspaceResult = {
      kind: "workspace",
      id: "host:bamboo",
      serverId: "host",
      workspaceId: "bamboo",
      project: { viewKey: "project", name: "[开]bamboo对账处理", iconDataUri: null },
      title: "bamboo对账处理",
      subtitle: "",
      activityAt: null,
      changeRequestNumber: null,
      agents: [],
      matchedAgent: null,
      hostMatchedAgent: hit
        ? { id: hit.id, title: hit.title ?? "", provider: hit.provider }
        : undefined,
      archived: Boolean(hit?.archivedAt),
      background: false,
      openAgent: (id) => opened.push(id),
      run: () => opened.push("workspace"),
    };
    return (
      <div>
        {rank([row], query).map((result) => (
          <button
            type="button"
            key={result.id}
            data-archived={result.archived}
            onClick={result.run}
          >
            {result.matchedAgent?.title ?? result.title}
          </button>
        ))}
      </div>
    );
  }
  const rerender = (nextQuery = initialQuery, enabled = true) => {
    act(() => mounted.rerender(<Harness query={nextQuery} enabled={enabled} />));
  };
  cleanup = () => {
    act(() => mounted.unmount());
    container.remove();
  };
  mounted = render(<Harness query={initialQuery} enabled />, { container });
  return { container, opened, render: rerender, current: () => current };
}

test("active content match renders its Agent and opens it; a changed query clears it immediately", async () => {
  const view = mount(answer);
  const button = view.container.querySelector("button");
  expect(button?.textContent).toBe(agent.title);
  expect(button?.dataset.archived).toBe("false");
  act(() => button?.click());
  expect(view.opened).toEqual([agent.id]);
  view.render("完全不存在的新查询");
  expect(view.container.querySelector("button")).toBeNull();
  expect(view.current().pending).toBe(true);
  expect(historyMock.read.mock.lastCall?.[0].search).toBe(answer);
  historyMock.result = { ...historyMock.result, agents: [] };
  await act(async () => vi.advanceTimersByTimeAsync(200));
  expect(historyMock.read.mock.lastCall?.[0].search).toBe("完全不存在的新查询");
  expect(view.current().pending).toBe(false);
  expect(view.container.querySelector("button")).toBeNull();
});

test.each(["isLoading", "isPreviousResults", "isError"] as const)(
  "does not render cached content hits while %s",
  (flag) => {
    historyMock.result = { ...historyMock.result, [flag]: true };
    const view = mount(answer);
    expect(view.container.querySelector("button")).toBeNull();
    expect(view.current().matchedAgents).toEqual([]);
    historyMock.result = { ...historyMock.result, [flag]: false };
    view.render();
    expect(view.container.querySelector("button")?.textContent).toBe(agent.title);
  },
);

test("closed, blank and unsupported searches never retain body-only results", () => {
  const view = mount(answer);
  view.render(answer, false);
  expect(view.current().matchedAgents).toEqual([]);
  expect(view.current().workspaces).toEqual([]);
  expect(historyMock.read.mock.lastCall?.[0].enabled).toBe(false);
  view.render("  ");
  expect(view.current().matchedByHost).toBe(false);
  expect(view.current().matchedAgents).toEqual([]);
  historyMock.result = { ...historyMock.result, isSearchSupported: false };
  view.render(answer);
  expect(view.current().matchedAgents).toEqual([]);
});

test("archived content hits retain their workspace identity and open the matching Agent", () => {
  historyMock.result = {
    ...historyMock.result,
    agents: [{ ...agent, archivedAt: new Date(2) }],
  };
  const view = mount(answer);
  expect(view.current().workspaces.map((item) => item.key)).toEqual(["host:bamboo"]);
  const button = view.container.querySelector("button");
  expect(button?.dataset.archived).toBe("true");
  act(() => button?.click());
  expect(view.opened).toEqual([agent.id]);
});
