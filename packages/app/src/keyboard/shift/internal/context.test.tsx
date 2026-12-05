import { createElement, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { KeyboardShiftProvider, useKeyboardShiftStyle, useKeyboardShift } from "../index";
import type { KeyboardShiftContextValue } from "./context";

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, left: 0, right: 0, bottom: 24 }),
}));
vi.mock("react-native-keyboard-controller", () => ({
  useReanimatedKeyboardAnimation: () => ({ height: { value: -320 }, progress: { value: 1 } }),
  useGenericKeyboardHandler: () => {},
}));
vi.mock("react-native-reanimated", () => ({
  useSharedValue: (value: unknown) => useState(() => ({ value }))[0],
  useDerivedValue: (read: () => unknown) => ({ value: read() }),
  useAnimatedStyle: (read: () => unknown) => read(),
}));

describe("canonical keyboard shift context", () => {
  it("shares the provider value with direct and style consumers", () => {
    let direct: KeyboardShiftContextValue | undefined;
    let padding: unknown;
    function Consumer() {
      direct = useKeyboardShift();
      const styled = useKeyboardShiftStyle({ mode: "padding" });
      expect(styled.shift).toBe(direct.shift);
      padding = styled.style;
      return null;
    }
    renderToStaticMarkup(createElement(KeyboardShiftProvider, null, createElement(Consumer)));
    expect(direct?.shift.value).toBe(296);
    expect(direct?.layoutShift.value).toBe(0);
    expect(padding).toEqual({ paddingBottom: 320 });
  });

  it("fails clearly when the root omits the provider", () => {
    function Consumer() {
      useKeyboardShift();
      return null;
    }
    expect(() => renderToStaticMarkup(createElement(Consumer))).toThrow(
      "useKeyboardShift must be used inside KeyboardShiftProvider",
    );
  });
});
