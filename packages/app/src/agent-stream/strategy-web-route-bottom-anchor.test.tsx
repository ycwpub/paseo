/**
 * @vitest-environment jsdom
 */
import React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamItem } from "@/types/stream";
import type { StreamRenderInput, StreamSegmentRenderers, StreamViewportHandle } from "./strategy";
import { createWebStreamStrategy } from "./strategy-web";

vi.hoisted(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      addEventListener: () => {},
      addListener: () => {},
      dispatchEvent: () => false,
      matches: false,
      media: "",
      onchange: null,
      removeEventListener: () => {},
      removeListener: () => {},
    }),
  });
});

vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({}) },
  withUnistyles: (Component: React.ComponentType) => Component,
}));

function userMessage(index: number): StreamItem {
  return {
    kind: "user_message",
    id: `message-${index}`,
    text: `Message ${index}`,
    timestamp: new Date(`2026-09-01T00:00:${String(index % 60).padStart(2, "0")}.000Z`),
  };
}

const VIRTUAL_ROW_STYLE = { height: 24 };

function createRenderers(): StreamSegmentRenderers {
  return {
    renderHistoryVirtualizedRow: (item) => <div style={VIRTUAL_ROW_STYLE}>{item.id}</div>,
    renderHistoryMountedRow: (item) => <div>{item.id}</div>,
    renderLiveHeadRow: (item) => <div>{item.id}</div>,
    renderLiveAuxiliary: () => null,
  };
}

async function flushAnimationFrames(count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
  }
}

describe("web route bottom anchoring", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;
  let originalScrollTo: HTMLElement["scrollTo"] | undefined;
  let originalOffsetHeight: PropertyDescriptor | undefined;

  beforeEach(() => {
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
      value: true,
      configurable: true,
    });
    Object.defineProperty(globalThis, "ResizeObserver", {
      value: class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
      configurable: true,
    });
    originalScrollTo = HTMLElement.prototype.scrollTo;
    originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get() {
        return 24;
      },
    });
  });

  afterEach(() => {
    if (root) {
      act(() => root?.unmount());
    }
    root = null;
    container?.remove();
    container = null;
    if (originalScrollTo) {
      HTMLElement.prototype.scrollTo = originalScrollTo;
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
    }
    if (originalOffsetHeight) {
      Object.defineProperty(HTMLElement.prototype, "offsetHeight", originalOffsetHeight);
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, "offsetHeight");
    }
    vi.restoreAllMocks();
  });

  function mountAnchor(input: { scrollHeight: number; ready: boolean }) {
    let scrollTop = 0;
    let scrollHeight = input.scrollHeight;
    const scrollTo = vi.fn(function (
      this: HTMLElement,
      options?: ScrollToOptions | number,
      y?: number,
    ) {
      const top = typeof options === "object" ? (options.top ?? 0) : (y ?? 0);
      scrollTop = Math.min(top, Math.max(0, scrollHeight - this.clientHeight));
    });
    HTMLElement.prototype.scrollTo = scrollTo;
    const strategy = createWebStreamStrategy({ isMobileBreakpoint: true });
    const onNearHistoryStart = vi.fn().mockReturnValue(true);
    const renderInput: StreamRenderInput = {
      contentMaxWidth: 800,
      agentId: "agent",
      segments: {
        historyVirtualized: Array.from({ length: 120 }, (_, index) => userMessage(index)),
        historyMounted: [userMessage(121)],
        liveHead: [],
      },
      boundary: { hasVirtualizedHistory: true, hasMountedHistory: true, hasLiveHead: false },
      renderers: createRenderers(),
      listEmptyComponent: null,
      viewportRef: React.createRef<StreamViewportHandle>(),
      routeBottomAnchorRequest: {
        agentId: "agent",
        reason: "initial-entry",
        requestKey: "workspace:agent:initial-entry",
      },
      isAuthoritativeHistoryReady: input.ready,
      onNearBottomChange: vi.fn(),
      onNearHistoryStart,
      isLoadingOlderHistory: false,
      hasOlderHistory: true,
      olderHistoryProgressKey: "history-120",
      scrollEnabled: true,
      listStyle: null,
      baseListContentContainerStyle: null,
      forwardListContentContainerStyle: null,
    };
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root?.render(strategy.render(renderInput)));
    const scrollContainer = container.querySelector('[data-testid="agent-chat-scroll"]');
    if (!(scrollContainer instanceof HTMLElement))
      throw new Error("Expected chat scroll container");
    Object.defineProperties(scrollContainer, {
      clientHeight: { configurable: true, value: 500 },
      scrollHeight: { configurable: true, get: () => scrollHeight },
      scrollTop: {
        configurable: true,
        get: () => scrollTop,
        set: (value) => {
          scrollTop = value;
        },
      },
    });
    return {
      scrollTo,
      onNearHistoryStart,
      getScrollTop: () => scrollTop,
      setScrollHeight: (height: number) => {
        scrollHeight = height;
      },
      ready: () =>
        act(() =>
          root?.render(
            strategy.render({
              ...renderInput,
              isAuthoritativeHistoryReady: true,
            }),
          ),
        ),
    };
  }

  it("keeps anchoring through stable frames while DOM row measurements are delayed", async () => {
    const viewport = mountAnchor({ scrollHeight: 1600, ready: false });
    viewport.ready();
    await flushAnimationFrames(1);
    expect(viewport.getScrollTop()).toBe(1100);
    const rows = container!.querySelectorAll<HTMLElement>("[data-history-row-id][data-index]");
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      // The DOM has grown, but its ResizeObserver measurement has not arrived.
      Object.defineProperty(row, "offsetHeight", { configurable: true, value: 48 });
    }
    await flushAnimationFrames(6);
    viewport.setScrollHeight(2400);
    await flushAnimationFrames(2);
    expect(viewport.getScrollTop()).toBe(1900);
    expect(viewport.onNearHistoryStart).not.toHaveBeenCalled();
  });

  it("does not fetch underfilled older history before route anchoring settles", async () => {
    const viewport = mountAnchor({ scrollHeight: 500, ready: false });
    viewport.ready();
    expect(viewport.onNearHistoryStart).not.toHaveBeenCalled();
    await flushAnimationFrames(1);
    expect(viewport.onNearHistoryStart).not.toHaveBeenCalled();
    await flushAnimationFrames(6);
    expect(viewport.onNearHistoryStart).toHaveBeenCalledOnce();
  });

  it("settles when fractional DOM heights agree with rounded virtual measurements", async () => {
    const viewport = mountAnchor({ scrollHeight: 1600, ready: false });
    viewport.ready();
    const rows = container!.querySelectorAll<HTMLElement>("[data-history-row-id][data-index]");
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      vi.spyOn(row, "getBoundingClientRect").mockReturnValue({
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 800,
        bottom: 24.4,
        width: 800,
        height: 24.4,
        toJSON: () => ({}),
      });
    }
    await flushAnimationFrames(6);
    viewport.scrollTo.mockClear();
    await flushAnimationFrames(3);
    expect(viewport.scrollTo).not.toHaveBeenCalled();
    expect(viewport.getScrollTop()).toBe(1100);
  });

  it("remains at the newest message while virtualized history continues growing", async () => {
    let scrollTop = 0;
    let scrollHeight = 500;
    HTMLElement.prototype.scrollTo = vi.fn(function (
      this: HTMLElement,
      options?: ScrollToOptions | number,
      y?: number,
    ) {
      const requestedTop = typeof options === "object" ? (options.top ?? 0) : (y ?? 0);
      scrollTop = Math.min(requestedTop, Math.max(0, scrollHeight - this.clientHeight));
    });

    const strategy = createWebStreamStrategy({ isMobileBreakpoint: true });
    const viewportRef = React.createRef<StreamViewportHandle>();
    const onNearHistoryStart = vi.fn().mockReturnValue(true);
    const historyVirtualized = Array.from({ length: 120 }, (_, index) => userMessage(index));
    const renderInput: StreamRenderInput = {
      contentMaxWidth: 800,
      agentId: "agent",
      segments: {
        historyVirtualized,
        historyMounted: [userMessage(121)],
        liveHead: [],
      },
      boundary: {
        hasVirtualizedHistory: true,
        hasMountedHistory: true,
        hasLiveHead: false,
      },
      renderers: createRenderers(),
      listEmptyComponent: null,
      viewportRef,
      routeBottomAnchorRequest: {
        agentId: "agent",
        reason: "initial-entry",
        requestKey: "workspace:agent:initial-entry",
      },
      isAuthoritativeHistoryReady: false,
      onNearBottomChange: vi.fn(),
      onNearHistoryStart,
      isLoadingOlderHistory: false,
      hasOlderHistory: true,
      olderHistoryProgressKey: "history-120",
      scrollEnabled: true,
      listStyle: null,
      baseListContentContainerStyle: null,
      forwardListContentContainerStyle: null,
    };

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root?.render(strategy.render(renderInput)));

    const scrollContainer = container.querySelector('[data-testid="agent-chat-scroll"]');
    if (!(scrollContainer instanceof HTMLElement)) {
      throw new Error("Expected agent chat scroll container");
    }
    Object.defineProperties(scrollContainer, {
      clientHeight: { configurable: true, value: 500 },
      scrollHeight: { configurable: true, get: () => scrollHeight },
      scrollTop: {
        configurable: true,
        get: () => scrollTop,
        set: (value: number) => {
          scrollTop = value;
        },
      },
    });

    scrollHeight = 1600;
    act(() =>
      root?.render(
        strategy.render({
          ...renderInput,
          isAuthoritativeHistoryReady: true,
        }),
      ),
    );
    await flushAnimationFrames(1);
    expect(scrollTop).toBe(1100);

    scrollHeight = 2400;
    await flushAnimationFrames(1);
    expect(scrollTop).toBe(1900);

    scrollHeight = 3200;
    await flushAnimationFrames(4);
    expect(scrollTop).toBe(2700);
    expect(onNearHistoryStart).not.toHaveBeenCalled();
  });
});
