import { act, renderHook } from "@testing-library/react";
import type { ScrollView } from "react-native";
import { describe, expect, it } from "vitest";
import { useWorkspaceTabsWheelScroll } from "./workspace-tabs-wheel-scroll.web";
import { useWorkspaceTabsWheelScroll as useNativeWheelScroll } from "./workspace-tabs-wheel-scroll.native";

async function mountStrip() {
  const strip = document.createElement("div");
  strip.style.cssText = "width:800px;height:20px;overflow:scroll";
  const content = document.createElement("div");
  content.style.cssText = "width:1600px;height:1px";
  strip.append(content);
  document.body.append(strip);
  const hook = renderHook(({ enabled }) => useWorkspaceTabsWheelScroll(enabled), {
    initialProps: { enabled: false },
  });
  const handle = { getScrollableNode: () => strip } as ScrollView;
  hook.result.current.current = handle;
  await act(async () => hook.rerender({ enabled: true }));
  expect(strip.clientWidth).toBe(800);
  expect(strip.scrollWidth).toBe(1600);
  return { strip, hook };
}

function wheel(deltaY: number, options: Partial<WheelEventInit> = {}) {
  return new WheelEvent("wheel", { cancelable: true, deltaY, ...options });
}

describe("workspace tabs mouse wheel", () => {
  it("pans to both edges and normalizes line and page units", async () => {
    const { strip, hook } = await mountStrip();
    try {
      const event = wheel(120);
      strip.dispatchEvent(event);
      expect(strip.scrollLeft).toBe(120);
      expect(event.defaultPrevented).toBe(true);
      strip.dispatchEvent(wheel(3, { deltaMode: 1 }));
      expect(strip.scrollLeft).toBe(168);
      strip.dispatchEvent(wheel(1, { deltaMode: 2 }));
      expect(strip.scrollLeft).toBe(800);
      const edge = wheel(100);
      strip.dispatchEvent(edge);
      expect(edge.defaultPrevented).toBe(false);
      strip.dispatchEvent(wheel(-1600));
      expect(strip.scrollLeft).toBe(0);
    } finally {
      hook.unmount();
      strip.remove();
    }
  });

  it("preserves horizontal, shift-wheel and zoom gestures", async () => {
    const { strip, hook } = await mountStrip();
    try {
      for (const event of [
        wheel(120, { deltaX: 20 }),
        wheel(120, { shiftKey: true }),
        wheel(120, { ctrlKey: true }),
      ]) {
        strip.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
        expect(strip.scrollLeft).toBe(0);
      }
      act(() => hook.rerender({ enabled: false }));
      strip.dispatchEvent(wheel(120));
      expect(strip.scrollLeft).toBe(0);
      hook.unmount();
      strip.dispatchEvent(wheel(120));
      expect(strip.scrollLeft).toBe(0);
    } finally {
      strip.remove();
    }
  });

  it("keeps the native ref stable without a wheel listener", () => {
    const hook = renderHook(({ enabled }) => useNativeWheelScroll(enabled), {
      initialProps: { enabled: false },
    });
    const ref = hook.result.current;
    hook.rerender({ enabled: true });
    expect(hook.result.current).toBe(ref);
    expect(ref.current).toBeNull();
    hook.unmount();
  });
});
