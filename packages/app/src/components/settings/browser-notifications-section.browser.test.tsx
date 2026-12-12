import React, { act, useCallback, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BrowserNotificationControls } from "./browser-notifications-section.web";
import {
  DEFAULT_BROWSER_NOTIFICATION_PREFERENCES,
  type BrowserNotificationPreferences,
} from "@/notifications/browser-preferences";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("changes sound, zero volume, theme, popup timing and title controls independently", () => {
  const patches: Partial<BrowserNotificationPreferences>[] = [];
  function Controls() {
    const [value, setValue] = useState(DEFAULT_BROWSER_NOTIFICATION_PREFERENCES);
    const onChange = useCallback((patch: Partial<BrowserNotificationPreferences>) => {
      patches.push(patch);
      setValue((current) => ({ ...current, ...patch }));
    }, []);
    return <BrowserNotificationControls value={value} disabled={false} onChange={onChange} />;
  }
  act(() => root.render(<Controls />));
  const sound = container.querySelector('[data-testid="browser-notifications-soundEnabled"]');
  if (!(sound instanceof HTMLElement)) throw new Error("No sound control");
  act(() => sound.click());
  expect(patches.at(-1)).toEqual({ soundEnabled: false });
  act(() => sound.click());
  const volume = container.querySelector('[data-testid="browser-notifications-volume"]');
  if (!(volume instanceof HTMLInputElement)) throw new Error("No volume control");
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(volume, "0");
    volume.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(patches.at(-1)).toEqual({ soundVolume: 0 });
  const crystal = container.querySelector('[data-testid="browser-notifications-theme-crystal"]');
  if (!(crystal instanceof HTMLElement)) throw new Error("No theme control");
  act(() => crystal.click());
  expect(patches.at(-1)).toEqual({ soundTheme: "crystal" });
  expect(volume.value).toBe("0");
  const background = container.querySelector(
    '[data-testid="browser-notifications-background-only"]',
  );
  if (!(background instanceof HTMLElement)) throw new Error("No popup timing control");
  act(() => background.click());
  expect(patches.at(-1)).toEqual({ popupWhen: "background_only" });
  const title = container.querySelector('[data-testid="browser-notifications-tabTitleBadge"]');
  if (!(title instanceof HTMLElement)) throw new Error("No title control");
  act(() => title.click());
  expect(patches.at(-1)).toEqual({ tabTitleBadge: false });
});

it("keeps notification controls visible within a narrow settings panel", () => {
  container.style.width = "240px";
  const onChange = vi.fn();
  act(() =>
    root.render(
      <BrowserNotificationControls
        value={DEFAULT_BROWSER_NOTIFICATION_PREFERENCES}
        disabled={false}
        onChange={onChange}
      />,
    ),
  );
  const bounds = container.getBoundingClientRect();
  for (const control of container.querySelectorAll('[data-testid^="browser-notifications-"]')) {
    const rect = control.getBoundingClientRect();
    expect(rect.left, control.getAttribute("data-testid")!).toBeGreaterThanOrEqual(bounds.left);
    expect(rect.right, control.getAttribute("data-testid")!).toBeLessThanOrEqual(bounds.right);
  }
});
