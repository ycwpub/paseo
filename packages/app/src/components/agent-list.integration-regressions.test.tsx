/** @vitest-environment jsdom */
import * as indexedDb from "fake-indexeddb";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { AggregatedAgent } from "@/hooks/use-aggregated-agents";
import type { HighlightedTextProps } from "@/components/ui/highlighted-text";
import type { AgentSearchMatch } from "@getpaseo/protocol/messages";

Object.assign(globalThis, indexedDb);
const { AgentList } = await import("./agent-list");
const matches: Record<string, AgentSearchMatch[]> = {
  "history-host:highlight": [{ field: "title", ranges: [{ start: 7, length: 9 }] }],
};
vi.mock("@/components/provider-icons", () => ({ useProviderIcon: () => () => null }));
vi.mock("@/hooks/use-archive-agent", () => ({
  useArchiveAgent: () => ({ archiveAgent: vi.fn() }),
}));
vi.mock("@/hooks/use-time-ago", () => ({ useTimeAgo: () => "now" }));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => false,
}));
vi.mock("@/components/ui/modal", () => ({ Modal: () => null }));
vi.mock("@/components/ui/highlighted-text", () => ({
  HighlightedText: ({ text, ranges, testID }: HighlightedTextProps) => (
    <span data-testid={testID} data-ranges={JSON.stringify(ranges ?? [])}>
      {text}
    </span>
  ),
}));

afterEach(cleanup);

function agent(id: string, lastActivityAt: Date): AggregatedAgent {
  return {
    id,
    serverId: "history-host",
    serverLabel: "History",
    provider: "codex",
    status: "idle",
    createdAt: lastActivityAt,
    lastActivityAt,
    title: `Result ${id}`,
    cwd: "/repo",
    archivedAt: null,
    turn: { phase: "idle", cancellationRequestId: null },
    labels: {},
  };
}

it("preserves relevance order across date sections in a flat search result", () => {
  const view = render(
    <AgentList
      agents={[agent("older", new Date("2020-01-01")), agent("newer", new Date())]}
      flat
    />,
  );
  const rows = view.getAllByRole("button");
  expect(rows.map((row) => row.getAttribute("data-testid"))).toEqual([
    "agent-row-history-host-older",
    "agent-row-history-host-newer",
  ]);
  expect(view.queryByText("Today")).toBeNull();
});

it("uses daemon match spans while keeping query-derived highlighting for older hosts", () => {
  const entry = agent("highlight", new Date());
  const view = render(
    <AgentList agents={[entry]} search="Result" searchMatchesByAgentKey={matches} />,
  );
  const title = () => view.getByTestId("agent-row-title-history-host-highlight");
  expect(title().getAttribute("data-ranges")).toBe('[{"start":7,"length":9}]');
  view.rerender(<AgentList agents={[entry]} search="Result" />);
  expect(title().getAttribute("data-ranges")).toBe('[{"start":0,"length":6}]');
});
