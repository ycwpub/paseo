// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { useHelperInstall } from "./use-helper-install";

const mocks = vi.hoisted(() => ({
  connected: true,
  advertised: true,
  macSeatbelt: false,
  status: vi.fn(),
  start: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_host: string, feature: string) =>
    feature === "macSeatbeltNetworkIsolation" ? mocks.macSeatbelt : mocks.advertised,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeIsConnected: () => mocks.connected,
  useHostRuntimeClient: () => ({ helperInstall: mocks }),
}));
const missing = { supported: true, ready: false, path: null, reason: "未安装", task: null };
const id = "00000000-0000-4000-8000-000000000001";
beforeEach(() => {
  mocks.connected = true;
  mocks.advertised = true;
  mocks.macSeatbelt = false;
  mocks.status.mockReset().mockResolvedValue({ state: missing, error: null });
  mocks.start.mockReset();
  mocks.cancel.mockReset().mockResolvedValue({ state: missing, error: null });
});

test("uses Host status and exposes successful installation without changing proxy configuration", async () => {
  mocks.start.mockResolvedValue({ state: { ...missing, ready: true }, error: null });
  const { result } = renderHook(() => useHelperInstall("remote-host"));
  await waitFor(() => expect(result.current.state).toEqual(missing));
  expect(result.current.canEnableProxy).toBe(false);
  await act(() => result.current.start());
  expect(result.current.state?.ready).toBe(true);
  expect(result.current.canEnableProxy).toBe(true);
});

test("offers a retry after failure and cancels an owned task when the view leaves", async () => {
  mocks.start
    .mockResolvedValueOnce({ state: null, error: "sudo unavailable" })
    .mockResolvedValueOnce({
      state: { ...missing, task: { id, phase: "preparing", error: null } },
      error: null,
    });
  const { result, unmount } = renderHook(() => useHelperInstall("remote-host"));
  await act(() => result.current.start());
  expect(result.current.error).toBe("sudo unavailable");
  await act(() => result.current.start());
  unmount();
  expect(mocks.cancel).toHaveBeenCalledWith(id);
});

test("does not call new RPCs on old or disconnected Hosts", async () => {
  mocks.advertised = false;
  const { result, rerender } = renderHook(() => useHelperInstall("old-host"));
  await act(() => result.current.start());
  expect(mocks.status).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
  expect(result.current.canEnableProxy).toBe(true);
  mocks.advertised = true;
  mocks.connected = false;
  rerender();
  expect(result.current.state).toBeNull();
});

test("macOS Hosts do not need the Linux helper or call its installation RPCs", async () => {
  mocks.macSeatbelt = true;
  const { result } = renderHook(() => useHelperInstall("remote-mac"));
  await act(() => result.current.start());
  expect(mocks.status).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
  expect(result.current.canEnableProxy).toBe(true);
});

test("a pending status from the previous Host cannot overwrite the newly selected Host", async () => {
  let finishPrevious!: (value: { state: typeof missing; error: null }) => void;
  mocks.status
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishPrevious = resolve;
        }),
    )
    .mockResolvedValueOnce({ state: { ...missing, ready: true }, error: null });
  const { result, rerender } = renderHook(({ host }) => useHelperInstall(host), {
    initialProps: { host: "first" },
  });
  rerender({ host: "second" });
  await waitFor(() => expect(result.current.state?.ready).toBe(true));
  await act(async () => finishPrevious({ state: missing, error: null }));
  expect(result.current.state?.ready).toBe(true);
});
