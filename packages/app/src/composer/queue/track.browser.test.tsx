import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { I18nextProvider } from "react-i18next";
import type { AgentQueueSnapshot } from "@/agent-queue";
import { i18n } from "@/i18n/i18next";
import { ComposerQueueTrack } from "./track";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });
const state = vi.hoisted(() => ({
  snapshot: null as AgentQueueSnapshot | null,
  listeners: new Set<() => void>(),
  reorder: vi.fn(),
  promote: vi.fn(),
  withdraw: vi.fn(),
}));
vi.mock("@/agent-queue", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useAgentQueue: () => ({
      queue: useSyncExternalStore(
        (listener) => {
          state.listeners.add(listener);
          return () => {
            state.listeners.delete(listener);
          };
        },
        () => state.snapshot!,
      ),
      model: {
        reorder: state.reorder,
        promote: state.promote,
        withdraw: state.withdraw,
        retry: () => {},
      },
    }),
  };
});
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (store: { sessions: object }) => object) =>
    selector({ sessions: {} }),
}));

let root: Root;
let container: HTMLDivElement;
const onError = vi.fn();
function noop() {}
function providerLabel(provider: string) {
  return provider;
}
function publish(snapshot: AgentQueueSnapshot) {
  state.snapshot = snapshot;
  state.listeners.forEach((listener) => listener());
}
function row(id: string) {
  return container.querySelector(`[data-testid="agent-queue-row-${id}"]`)!;
}
function button(id: string, key: string) {
  return row(id).querySelector(`[aria-label="${i18n.t(key)}"]`) as HTMLElement;
}
function order() {
  return [...container.querySelectorAll('[data-testid^="agent-queue-row-"]')].map((element) =>
    element.getAttribute("data-testid")!.replace("agent-queue-row-", ""),
  );
}
function applyOrder(ids: string[]) {
  const current = state.snapshot!;
  const byId = new Map(current.items.map((item) => [item.id, item]));
  let index = 0;
  publish({
    ...current,
    busy: new Set(),
    items: current.items.map((slot) =>
      slot.state === "dispatching"
        ? slot
        : Object.assign({}, byId.get(ids[index++]!)!, { seq: slot.seq }),
    ),
  });
}
beforeEach(async () => {
  await i18n.changeLanguage("en");
  state.reorder.mockReset();
  state.promote.mockReset();
  onError.mockReset();
  state.snapshot = {
    status: "ready",
    held: false,
    busy: new Set(),
    items: ["a", "b", "c"].map((id, index) => ({
      id,
      seq: index + 1,
      text: `Message ${id}`,
      enqueuedAt: "2026-12-13T00:00:00.000Z",
      sender: { kind: "user" },
      held: false,
      state: "queued",
    })),
  };
  state.reorder.mockImplementation(async (ids: string[]) => {
    applyOrder(ids);
    return { reordered: true };
  });
  container = document.createElement("div");
  container.style.width = "720px";
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <ComposerQueueTrack
          serverId="host"
          agentId="agent"
          sendBehavior="steer"
          providerLabel={providerLabel}
          onRestore={noop}
          onAlreadySending={noop}
          onError={onError}
        />
      </I18nextProvider>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

test("moves rows up and down, disables boundaries and retains Send now", async () => {
  expect(button("a", "composer.queue.moveUp").getAttribute("aria-disabled")).toBe("true");
  expect(button("c", "composer.queue.moveDown").getAttribute("aria-disabled")).toBe("true");
  await act(async () => button("b", "composer.queue.moveUp").click());
  expect(state.reorder).toHaveBeenLastCalledWith(["b", "a", "c"]);
  expect(order()).toEqual(["b", "a", "c"]);
  await act(async () => button("b", "composer.queue.moveDown").click());
  expect(order()).toEqual(["a", "b", "c"]);
  await act(async () => button("b", "composer.queue.sendNow").click());
  expect(state.promote).toHaveBeenCalledWith("b", "steer");
});

async function dragDown(element: HTMLElement, distance: number) {
  const { left, top, width, height } = element.getBoundingClientRect();
  const clientX = left + width / 2;
  const clientY = top + height / 2;
  act(() =>
    element.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0, clientX, clientY }),
    ),
  );
  for (const moved of [distance / 2, distance]) {
    await act(async () => {
      document.dispatchEvent(
        new MouseEvent("mousemove", { bubbles: true, clientX, clientY: clientY + moved }),
      );
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
  }
  await act(async () => document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true })));
}

test("drags by the handle and restores host order when saving fails", async () => {
  await dragDown(
    button("a", "composer.queue.reorder"),
    row("b").getBoundingClientRect().height + 8,
  );
  expect(state.reorder).toHaveBeenCalledWith(["b", "a", "c"]);
  expect(order()).toEqual(["b", "a", "c"]);
  state.reorder.mockRejectedValue(new Error("Host disconnected"));
  await dragDown(
    button("b", "composer.queue.reorder"),
    row("a").getBoundingClientRect().height + 8,
  );
  expect(order()).toEqual(["b", "a", "c"]);
  expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: "Host disconnected" }));
});

test("keeps dispatching messages fixed and disables reorder while a command is pending", async () => {
  act(() =>
    publish({
      ...state.snapshot!,
      items: state.snapshot!.items.map((item) =>
        item.id === "a" ? Object.assign({}, item, { state: "dispatching" as const }) : item,
      ),
    }),
  );
  expect(button("a", "composer.queue.reorder").getAttribute("aria-disabled")).toBe("true");
  expect(button("b", "composer.queue.moveUp").getAttribute("aria-disabled")).toBe("true");
  await act(async () => button("c", "composer.queue.moveUp").click());
  expect(state.reorder).toHaveBeenLastCalledWith(["c", "b"]);
  expect(order()).toEqual(["a", "c", "b"]);
  act(() => publish({ ...state.snapshot!, busy: new Set(["b"]) }));
  expect(button("c", "composer.queue.reorder").getAttribute("aria-disabled")).toBe("true");
  expect(button("b", "composer.queue.moveUp").getAttribute("aria-disabled")).toBe("true");
});
