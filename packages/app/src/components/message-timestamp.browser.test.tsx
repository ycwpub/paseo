import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { AssistantTurnFooter } from "./message";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 9, 10, 0));
  vi.stubGlobal("React", React);
  vi.stubGlobal("paseoDesktop", {
    systemClock: {
      getPreferences: () => ({ locale: "en-US", uses24hourClock: true }),
    },
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("assistant message calendar timestamp", () => {
  it("shows month, day and system 24-hour time for the previous day's message", async () => {
    act(() => root.render(<AssistantTurnFooter completedAt={new Date(2026, 11, 8, 19, 13)} />));
    await expect
      .element(page.getByTestId("turn-footer-timing-label"))
      .toHaveTextContent("12月8日 19:13");
  });

  it("reveals month, day and time on pointer entry without changing the footer height", async () => {
    container.style.width = "880px";
    act(() =>
      root.render(
        <AssistantTurnFooter completedAt={new Date(2026, 11, 8, 19, 13)} durationMs={26_000} />,
      ),
    );
    const initialHeight = container.getBoundingClientRect().height;
    const timing = page.getByRole("button", { name: /ended 12月8日 19:13$/ });
    // Dispatch a native DOM event: this runner's pointer movement does not reach its iframe.
    act(() => {
      timing.element().dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
    });
    await expect
      .element(page.getByTestId("turn-footer-timing-label"))
      .toHaveTextContent("12月8日 19:13");
    expect(container.getBoundingClientRect().height).toBe(initialHeight);
  });

  it("keeps month and day when the system uses a 12-hour clock", async () => {
    vi.stubGlobal("paseoDesktop", {
      systemClock: {
        getPreferences: () => ({ locale: "en-US", uses24hourClock: false }),
      },
    });
    act(() => root.render(<AssistantTurnFooter completedAt={new Date(2026, 11, 9, 19, 13)} />));
    await expect
      .element(page.getByTestId("turn-footer-timing-label"))
      .toHaveTextContent("12月9日 7:13 PM");
  });

  it("includes the year for a message from the previous year", async () => {
    vi.setSystemTime(new Date(2026, 0, 1, 0, 10));
    act(() => root.render(<AssistantTurnFooter completedAt={new Date(2025, 11, 31, 23, 55)} />));
    await expect
      .element(page.getByTestId("turn-footer-timing-label"))
      .toHaveTextContent("2025年12月31日 23:55");
  });
});
