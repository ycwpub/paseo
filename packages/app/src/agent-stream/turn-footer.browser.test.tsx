import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PortalProvider } from "@gorhom/portal";
import type { AgentMetric } from "@getpaseo/protocol/agent-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { FloatingPanelPortalHost } from "@/components/ui/floating-panel-portal";
import { i18n } from "@/i18n/i18next";
import type { TurnTiming } from "@/timeline/turn-time";
import type { AssistantMessageItem, StreamItem } from "@/types/stream";
import { createNativeStreamStrategy } from "./strategy-native";
import { CompletedTurnFooterRow } from "./turn-footer";
import { TurnMemoryProvider } from "./turn-memory-feedback";
import type { PaseoMemoryState } from "@getpaseo/protocol/messages";

const memoryState = vi.hoisted(() => ({
  memory: null as PaseoMemoryState | null,
  updateMemory: vi.fn(async (_update: unknown) => undefined),
}));
vi.mock("@/hooks/use-memory", () => ({
  useMemory: () => ({
    memory: memoryState.memory,
    isConnected: true,
    isMutating: false,
    mutationError: null,
    updateMemory: memoryState.updateMemory,
  }),
}));
vi.mock("@/runtime/host-features", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/runtime/host-features")>()),
  useHostFeature: () => true,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// Fix the year used for the completed turn's month/day timestamp.
const NOW = new Date(2026, 10, 8, 5, 0);
const FRIDAY_NIGHT = new Date(2026, 10, 6, 23, 11);

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  memoryState.memory = null;
  memoryState.updateMemory.mockClear();
  vi.stubGlobal("React", React);
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  host = document.createElement("div");
  host.style.width = "880px";
  document.body.appendChild(host);
  root = createRoot(host);
});

it("shows the completed reply's observed memory sources and submits feedback", async () => {
  memoryState.memory = {
    settings: {
      enabled: true,
      autoExtract: true,
      maxInjectedChars: 8_000,
      maxRetrievedDetails: 3,
      showSources: true,
    },
    summary: "",
    summaryPath: "/tmp/summary.md",
    details: [
      {
        id: "memory-1",
        title: "Response style",
        category: "preference",
        keywords: ["concise"],
        path: "/tmp/memory-1.md",
        charCount: 28,
        content: "Prefer concise Chinese answers.",
        confidence: 1,
        sourceAgentIds: ["agent"],
        createdAt: "2026-08-17T00:00:00.000Z",
        updatedAt: "2026-08-18T00:00:00.000Z",
        lastAccessedAt: null,
        scope: { type: "global" },
      },
    ],
    recentUsages: [
      {
        id: "usage",
        agentId: "agent",
        assistantMessageId: "provider-message",
        memoryIds: ["memory-1"],
        createdAt: "2026-08-18T00:00:00.000Z",
      },
    ],
    stats: {
      detailCount: 1,
      pendingExtractions: 0,
      lastExtractedAt: null,
      lastExtractionError: null,
    },
  };
  const sourceReply: StreamItem = { ...reply, messageId: "provider-message" };
  act(() =>
    root.render(
      <TurnMemoryProvider serverId="host" agentId="agent">
        <CompletedTurnFooterRow
          strategy={createNativeStreamStrategy()}
          items={[sourceReply]}
          timing={COMPLETED_TIMING}
          startIndex={0}
          supportsTimelineCursor={false}
        />
      </TurnMemoryProvider>,
    ),
  );
  await expect.element(page.getByText("已读 1 条记忆")).toBeVisible();
  await act(() => page.getByTestId("turn-memory-sources-trigger").click());
  await expect.element(page.getByText("Response style")).toBeVisible();
  await act(() => page.getByRole("button", { name: "有帮助", exact: true }).click());
  expect(memoryState.updateMemory).toHaveBeenCalledWith({
    feedback: [{ id: "memory-1", value: "helpful" }],
  });
});

afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  await i18n.changeLanguage("en");
  vi.unstubAllGlobals();
});

const reply: AssistantMessageItem = {
  kind: "assistant_message",
  id: "reply",
  text: "Done.",
  timestamp: FRIDAY_NIGHT,
};

function renderCompletedFooter(timing: TurnTiming): void {
  act(() =>
    root.render(
      <CompletedTurnFooterRow
        strategy={createNativeStreamStrategy()}
        items={[reply]}
        timing={timing}
        startIndex={0}
        supportsTimelineCursor={false}
      />,
    ),
  );
}

/** How many painted lines each footer label takes. */
function paintedLinesByLabel(element: HTMLElement): Record<string, number> {
  const lines: Record<string, number> = {};
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const text = walker.currentNode.textContent ?? "";
    if (!text.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(walker.currentNode);
    lines[text] = new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size;
  }
  return lines;
}

// The footer shows the duration and swaps to the end timestamp on hover or tap. Neither label
// may be sized by the other: a timestamp with more characters can still paint narrower.
it.each([
  {
    language: "en",
    timing: { completedAt: FRIDAY_NIGHT, durationMs: 26_000 },
    duration: "Worked for 26s",
  },
  // CJK glyphs make the shorter string paint wider in every font.
  {
    language: "ja",
    timing: { completedAt: FRIDAY_NIGHT, durationMs: 59 * 60_000 + 58_000 },
    duration: "作業時間 59m 58s",
  },
])("keeps both timing labels on one line when the chat has room ($language)", async (input) => {
  await i18n.changeLanguage(input.language);

  renderCompletedFooter(input.timing);

  expect(paintedLinesByLabel(host)).toEqual({
    [input.duration]: 1,
    "11月6日 11:11 PM": 1,
  });
});

const COMPLETED_TIMING: TurnTiming = { completedAt: FRIDAY_NIGHT, durationMs: 26_000 };

describe("turn stats", () => {
  const metrics: AgentMetric[] = [
    { label: "Model", value: "opus" },
    { label: "Cost", value: "$0.42", tone: "warning" },
  ];

  function renderFooterWithMetrics(turnMetrics?: AgentMetric[]): void {
    act(() =>
      root.render(
        <PortalProvider>
          <CompletedTurnFooterRow
            strategy={createNativeStreamStrategy()}
            items={[reply]}
            timing={COMPLETED_TIMING}
            startIndex={0}
            supportsTimelineCursor={false}
            turnMetrics={turnMetrics}
          />
          <FloatingPanelPortalHost />
        </PortalProvider>,
      ),
    );
  }

  it("has no trigger when the provider reported nothing for the turn", () => {
    renderFooterWithMetrics(undefined);

    expect(page.getByRole("button", { name: "Turn stats" }).elements()).toHaveLength(0);
  });

  it("shows the turn's metrics while the pointer is on the trigger", async () => {
    renderFooterWithMetrics(metrics);

    await page.getByRole("button", { name: "Turn stats" }).hover();

    const card = page.getByRole("dialog", { name: "Turn stats" });
    await expect.element(card).toBeVisible();
    await expect.element(card.getByText("Model")).toBeVisible();
    await expect.element(card.getByText("opus")).toBeVisible();
    await expect.element(card.getByText("$0.42")).toBeVisible();
  });

  it("keeps the footer's height when the trigger appears", () => {
    renderFooterWithMetrics(undefined);
    const without = host.getBoundingClientRect().height;

    renderFooterWithMetrics(metrics);

    expect(host.getBoundingClientRect().height).toBe(without);
  });
});

const projectedReply: StreamItem = {
  kind: "plugin",
  id: "genui/reply/1",
  source: {
    kind: "assistant_message",
    id: "reply",
    messageId: "provider-reply-1",
    text: 'Done.\n\n```ui\nCard("Summary", [])\n```',
    timelineCursor: { epoch: "e1", seq: 5, anchorSeq: 5 },
    timestamp: FRIDAY_NIGHT,
  },
  timelineCursor: { epoch: "e1", seq: 5, anchorSeq: 5 },
  timestamp: FRIDAY_NIGHT,
  pluginId: "genui",
  pluginItemId: "reply/1",
  itemKind: "genui-block",
  version: 1,
  data: {},
};

it("renders copy, fork, and duration for a plugin-projected assistant reply", () => {
  const onFork = vi.fn();

  act(() =>
    root.render(
      <CompletedTurnFooterRow
        strategy={createNativeStreamStrategy()}
        items={[projectedReply]}
        timing={COMPLETED_TIMING}
        startIndex={0}
        supportsTimelineCursor={true}
        onForkAssistantTurn={onFork}
      />,
    ),
  );

  expect(host.querySelector('[aria-label="Copy turn"]')).not.toBeNull();
  expect(host.querySelector('[aria-label="Fork chat from here"]')).not.toBeNull();
  expect(host.textContent).toContain("Worked for 26s");
});
