import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { within } from "@testing-library/dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { ExternalSessionBindingView } from "@getpaseo/protocol/external-session/external-session-messages";
import { ExternalSessionScreen } from "./external-session-screen";
import type { ExternalSessionView } from "./use-external-session";

const state = vi.hoisted(() => ({
  view: { kind: "loading" } as ExternalSessionView,
  refresh: vi.fn(),
  attach: vi.fn(),
  detach: vi.fn(),
  send: vi.fn(),
}));
vi.mock("./use-external-session", () => ({
  useExternalSession: () => ({ ...state, pending: new Set(), actionError: null }),
}));

const identity = {
  pid: 1001,
  startTime: Date.parse("2026-12-09T02:00:00Z"),
  executable: "/usr/local/bin/claude",
  uid: 501,
  sourceEndpoint: "/dev/ttys001",
  nativeSession: null,
};
function binding(overrides: Partial<ExternalSessionBindingView> = {}): ExternalSessionBindingView {
  return {
    ...identity,
    bindingId: "b-1",
    exclusiveLease: true,
    shared: false,
    generation: 123,
    cursor: 456,
    maxCursor: 10_000,
    attachedAt: Date.now(),
    leasedUntil: Date.now() + 60_000,
    ...overrides,
  };
}

let root: Root;
let container: HTMLDivElement;
beforeEach(async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await page.viewport(720, 720);
  vi.clearAllMocks();
  state.view = { kind: "ready", sessions: [], bindings: [], isRefreshing: false };
  state.attach.mockResolvedValue({ ok: true });
  state.detach.mockResolvedValue(true);
  state.send.mockResolvedValue({ ok: true });
  container = document.createElement("div");
  container.style.width = "680px";
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
function render() {
  act(() => root.render(<ExternalSessionScreen serverId="host-a" />));
  return within(container);
}

describe("external session display", () => {
  it("hides nonterminal processes returned by an older daemon", () => {
    state.view = {
      kind: "ready",
      sessions: [
        {
          identity: { ...identity, pid: 1, executable: "/sbin/launchd", sourceEndpoint: null },
          exclusiveLease: false,
          shared: true,
        },
      ],
      bindings: [],
      isRefreshing: false,
    };
    const ui = render();
    expect(ui.queryByText(/launchd/)).toBeNull();
    expect(ui.getByText("未发现外部终端会话")).toBeTruthy();
  });

  it("shows readable terminal rows and connects with the matching input policy", async () => {
    state.view = {
      kind: "ready",
      sessions: [
        { identity, exclusiveLease: true, shared: false },
        {
          identity: {
            ...identity,
            pid: 1002,
            executable: "/bin/zsh",
            sourceEndpoint: "/dev/ttys002",
          },
          exclusiveLease: false,
          shared: true,
        },
      ],
      bindings: [],
      isRefreshing: false,
    };
    const ui = render();
    expect(ui.getByText("claude")).toBeTruthy();
    expect(ui.getByText("可发送输入")).toBeTruthy();
    expect(ui.getByText("仅查看进程信息")).toBeTruthy();
    expect(ui.getByText(/终端：\/dev\/ttys001/)).toBeTruthy();
    expect(ui.queryByText(/独占:|可接管会话/)).toBeNull();
    await act(async () => userEvent.click(ui.getAllByRole("button", { name: "连接" })[0]!));
    expect(state.attach).toHaveBeenCalledWith({
      identity,
      exclusiveLease: true,
      requireIsolation: true,
    });
    await act(async () => userEvent.click(ui.getAllByRole("button", { name: "连接" })[1]!));
    expect(state.attach).toHaveBeenLastCalledWith(
      expect.objectContaining({ exclusiveLease: false, requireIsolation: false }),
    );
    await page
      .getByTestId("external-session-screen")
      .screenshot({ path: "/tmp/external-session-display-20261209.png" });
    container.style.width = "320px";
    await act(async () => page.viewport(360, 720));
    expect(container.scrollWidth).toBeLessThanOrEqual(320);
    await page
      .getByTestId("external-session-screen")
      .screenshot({ path: "/tmp/external-session-display-mobile-20261209.png" });
  });

  it("does not repeat an already connected process or expose internal counters", () => {
    state.view = {
      kind: "ready",
      sessions: [{ identity, exclusiveLease: true, shared: false }],
      bindings: [binding()],
      isRefreshing: false,
    };
    const ui = render();
    expect(ui.queryByRole("button", { name: "连接" })).toBeNull();
    expect(ui.getAllByText("claude")).toHaveLength(1);
    expect(ui.getByRole("button", { name: "断开" })).toBeTruthy();
    expect(ui.queryByText(/generation|cursor/)).toBeNull();
  });

  it("offers no input for shared or expired connections", () => {
    state.view = {
      kind: "ready",
      sessions: [],
      bindings: [
        binding({ exclusiveLease: false, shared: true }),
        binding({ bindingId: "expired", leasedUntil: Date.now() - 1 }),
      ],
      isRefreshing: false,
    };
    const ui = render();
    expect(ui.queryByRole("textbox")).toBeNull();
    expect(ui.getByText("仅查看进程信息")).toBeTruthy();
    expect(ui.getByText("连接已过期")).toBeTruthy();
  });

  it("sends through an active exclusive connection and disconnects it", async () => {
    state.view = { kind: "ready", sessions: [], bindings: [binding()], isRefreshing: false };
    const ui = render();
    expect(ui.getByRole("button", { name: "发送" }).getAttribute("aria-disabled")).toBe("true");
    await act(async () => userEvent.fill(ui.getByRole("textbox", { name: "终端输入" }), "hello"));
    await act(async () => userEvent.click(ui.getByRole("button", { name: "发送" })));
    expect(state.send).toHaveBeenCalledWith({ bindingId: "b-1", input: "hello" });
    await act(async () => userEvent.click(ui.getByRole("button", { name: "断开" })));
    expect(state.detach).toHaveBeenCalledWith("b-1");
  });

  it("explains rejection in Chinese and keeps the unsent draft", async () => {
    state.view = { kind: "ready", sessions: [], bindings: [binding()], isRefreshing: false };
    state.send.mockResolvedValue({ ok: false, reason: "lease-expired" });
    const ui = render();
    await act(async () => userEvent.fill(ui.getByRole("textbox", { name: "终端输入" }), "hello"));
    await act(async () => userEvent.click(ui.getByRole("button", { name: "发送" })));
    expect(ui.getByRole("alert").textContent).toContain("连接已过期，请断开后重新连接");
    expect((ui.getByRole("textbox") as HTMLInputElement).value).toBe("hello");
  });

  it("updates the input capability when a mounted connection expires or renews", async () => {
    state.view = {
      kind: "ready",
      sessions: [],
      bindings: [binding({ leasedUntil: Date.now() + 200 })],
      isRefreshing: false,
    };
    const ui = render();
    expect(ui.getByRole("textbox")).toBeTruthy();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(ui.getByText("连接已过期")).toBeTruthy();
    expect(ui.queryByRole("textbox")).toBeNull();
    state.view = { kind: "ready", sessions: [], bindings: [binding()], isRefreshing: false };
    render();
    expect(ui.getByRole("textbox")).toBeTruthy();
  });
});
