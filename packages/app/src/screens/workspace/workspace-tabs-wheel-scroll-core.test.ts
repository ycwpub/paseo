import { describe, expect, it } from "vitest";
import {
  resolveWorkspaceTabsScrollElement,
  resolveWorkspaceTabsWheelScroll,
} from "./workspace-tabs-wheel-scroll-core";

describe("workspace tab wheel resolution", () => {
  it("leaves a non-overflowing strip and zero deltas untouched", () => {
    const input = {
      scrollLeft: 0,
      scrollWidth: 800,
      clientWidth: 800,
      deltaX: 0,
      deltaY: 120,
      deltaMode: 0,
      shiftKey: false,
      ctrlKey: false,
    };
    expect(resolveWorkspaceTabsWheelScroll(input)).toEqual({ scrollLeft: 0, handled: false });
    expect(resolveWorkspaceTabsWheelScroll({ ...input, scrollWidth: 1600, deltaY: 0 })).toEqual({
      scrollLeft: 0,
      handled: false,
    });
  });

  it.each([null, undefined, 0, "node", {}, { getScrollableNode: () => null }])(
    "ignores invalid scroll handles (%s)",
    (handle) => {
      expect(resolveWorkspaceTabsScrollElement(handle)).toBeNull();
    },
  );

  it("resolves a scrollable handle without losing its receiver", () => {
    const node = { addEventListener() {}, removeEventListener() {} };
    const handle = {
      node,
      getScrollableNode() {
        return this.node;
      },
    };
    expect(resolveWorkspaceTabsScrollElement(handle)).toBe(node);
    expect(resolveWorkspaceTabsScrollElement(node)).toBe(node);
  });
});
