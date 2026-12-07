/**
 * @vitest-environment jsdom
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useHostAuthorizationConnection } from "./use-host-authorization-connection";

const state = vi.hoisted(() => ({
  snapshot: { client: {}, connectionEpoch: 1, connectionStatus: "online" },
  listeners: new Set<() => void>(),
}));
vi.mock("@/runtime/host-runtime", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    getHostRuntimeStore: () => ({ getSnapshot: () => state.snapshot }),
    isHostRuntimeConnected: (snapshot: typeof state.snapshot) =>
      snapshot?.connectionStatus === "online",
    useHostRuntimeSnapshot: () =>
      useSyncExternalStore(
        (listener) => {
          state.listeners.add(listener);
          return () => state.listeners.delete(listener);
        },
        () => state.snapshot,
      ),
  };
});
beforeEach(() => {
  state.snapshot = { client: {}, connectionEpoch: 1, connectionStatus: "online" };
});
afterEach(cleanup);

test("invalidates old replies before subscribers observe a connection epoch change", () => {
  const { result } = renderHook(() => useHostAuthorizationConnection("server-1"));
  const old = result.current.isCurrent;
  expect(old()).toBe(true);
  state.snapshot = { ...state.snapshot, connectionEpoch: 2 };
  expect(old()).toBe(false);
  act(() => state.listeners.forEach((listener) => listener()));
  expect(result.current.isCurrent()).toBe(true);
  expect(result.current.isCurrent).not.toBe(old);
});

test("invalidates old replies when the client changes within the same epoch", () => {
  const { result } = renderHook(() => useHostAuthorizationConnection("server-1"));
  const old = result.current.isCurrent;
  state.snapshot = { ...state.snapshot, client: {} };
  expect(old()).toBe(false);
  act(() => state.listeners.forEach((listener) => listener()));
  expect(result.current.isCurrent()).toBe(true);
});

test("invalidates a disconnected request even before notifying subscribers", () => {
  const { result } = renderHook(() => useHostAuthorizationConnection("server-1"));
  state.snapshot = { ...state.snapshot, connectionStatus: "connecting" };
  expect(result.current.isCurrent()).toBe(false);
  act(() => state.listeners.forEach((listener) => listener()));
  expect(result.current.connected).toBe(false);
});

test("invalidates callbacks after unmount and after changing Hosts", () => {
  const { result, rerender, unmount } = renderHook(
    ({ serverId }) => useHostAuthorizationConnection(serverId),
    { initialProps: { serverId: "server-1" } },
  );
  const old = result.current.isCurrent;
  rerender({ serverId: "server-2" });
  expect(old()).toBe(false);
  const current = result.current.isCurrent;
  expect(current()).toBe(true);
  unmount();
  expect(current()).toBe(false);
});
