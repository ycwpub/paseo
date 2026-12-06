import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Text } from "react-native";
import { AuthorizationNoticeDialog, type AuthorizationNotice } from "./authorization-notice-dialog";
import { MenuItem, MenuRoot, MenuSurface, MenuTrigger } from "./ui/menu";

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const noop = () => undefined;
const lateNotice: AuthorizationNotice = {
  key: "late-oauth",
  title: "飞书用户授权已失效",
  message: "请重新授权",
  actionLabel: "打开授权",
  openAuthorization: async () => undefined,
};
const keyboardNotice: AuthorizationNotice = { ...lateNotice, key: "keyboard-oauth" };

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

function element(testID: string): HTMLElement {
  const found = document.querySelector(`[data-testid="${testID}"]`);
  if (!(found instanceof HTMLElement)) throw new Error(`Missing ${testID}`);
  return found;
}

function mount(children: ReactNode) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(children));
}

function Harness({
  notice,
  onDismiss = noop,
}: {
  notice: AuthorizationNotice | null;
  onDismiss?: () => void;
}) {
  return (
    <>
      <MenuRoot>
        <MenuTrigger testID="language-trigger">
          <Text>Language</Text>
        </MenuTrigger>
        <MenuSurface testID="language-menu">
          <MenuItem testID="language-english" onSelect={noop}>
            <Text>English</Text>
          </MenuItem>
        </MenuSurface>
      </MenuRoot>
      <AuthorizationNoticeDialog notice={notice} onDismiss={onDismiss} />
    </>
  );
}

describe("authorization notice over an open language menu", () => {
  it("settles focus without a self-sustaining microtask loop", async () => {
    await page.viewport(1280, 900);
    mount(<Harness notice={null} />);
    act(() => element("language-trigger").click());
    await vi.waitFor(() => expect(element("language-english")).toBe(document.activeElement));

    const nativeQueue = globalThis.queueMicrotask.bind(globalThis);
    let queued = 0;
    const stacks: string[] = [];
    // Bound the known failure so the test can report it instead of hanging Chromium.
    vi.stubGlobal("queueMicrotask", (callback: VoidFunction) => {
      queued += 1;
      if (queued <= 3) stacks.push(new Error().stack ?? "");
      if (queued <= 60) nativeQueue(callback);
    });
    act(() => root?.render(<Harness notice={lateNotice} />));
    await vi.waitFor(() => {
      expect(queued >= 20 || document.activeElement?.textContent?.includes("稍后处理")).toBe(true);
    });
    expect(queued, stacks.join("\n")).toBeLessThan(20);
    console.info(JSON.stringify({ queuedFocusMicrotasks: queued, stacks }));
    expect(document.activeElement?.textContent).toContain("稍后处理");
    act(() => root?.render(<Harness notice={null} />));
    await vi.waitFor(() => expect(element("language-english")).toBe(document.activeElement));
  });

  it("Escape dismisses the notice and returns focus to the still-open menu", async () => {
    mount(<Harness notice={null} />);
    act(() => element("language-trigger").click());
    await vi.waitFor(() => expect(element("language-english")).toBe(document.activeElement));
    const dismiss = vi.fn(() => {
      root?.render(<Harness notice={null} />);
    });
    act(() => root?.render(<Harness notice={keyboardNotice} onDismiss={dismiss} />));
    await vi.waitFor(() => expect(document.activeElement?.textContent).toContain("稍后处理"));
    await userEvent.keyboard("{Escape}");
    expect(dismiss).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(element("language-english")).toBe(document.activeElement));
    expect(element("language-menu")).not.toBeNull();
  });
});
