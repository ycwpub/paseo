/**
 * @vitest-environment jsdom
 */
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { BytedcliLarkAuthMonitor } from "./bytedcli-lark-auth-monitor";

(globalThis as typeof globalThis & { React: typeof React }).React = React;

const runtime = vi.hoisted(() => ({
  getBytedcliLarkAuthStatus: vi.fn(),
  startBytedcliLarkAuthorization: vi.fn(),
  verifyBytedcliLarkAuthorization: vi.fn(),
}));
const connection = vi.hoisted(() => ({
  snapshot: { client: runtime, connectionEpoch: 1, connectionStatus: "online" },
  listeners: new Set<() => void>(),
}));
vi.mock("@/runtime/host-runtime", async () => {
  const { useSyncExternalStore } = await import("react");
  const getSnapshot = () => connection.snapshot;
  const subscribe = (listener: () => void) => {
    connection.listeners.add(listener);
    return () => connection.listeners.delete(listener);
  };
  return {
    getHostRuntimeStore: () => ({ getSnapshot }),
    isHostRuntimeConnected: (snapshot: typeof connection.snapshot) =>
      snapshot?.connectionStatus === "online",
    useHostRuntimeSnapshot: () => useSyncExternalStore(subscribe, getSnapshot),
    useHostRuntimeClient: () => useSyncExternalStore(subscribe, () => getSnapshot().client),
    useHostRuntimeIsConnected: () =>
      useSyncExternalStore(subscribe, () => getSnapshot().connectionStatus === "online"),
  };
});
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => true }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: vi.fn() }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function updateConnection(patch: Partial<typeof connection.snapshot>) {
  await act(async () => {
    connection.snapshot = { ...connection.snapshot, ...patch };
    connection.listeners.forEach((listener) => listener());
  });
}

beforeEach(() => {
  connection.snapshot = { client: runtime, connectionEpoch: 1, connectionStatus: "online" };
  runtime.getBytedcliLarkAuthStatus.mockReset().mockResolvedValue({
    error: null,
    status: { loggedIn: true, state: "ready" },
  });
  runtime.startBytedcliLarkAuthorization.mockReset();
  runtime.verifyBytedcliLarkAuthorization.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test("rechecks after Relay upgrades to direct without letting the old error replace success", async () => {
  const old = deferred<unknown>();
  runtime.getBytedcliLarkAuthStatus.mockReturnValueOnce(old.promise);
  render(<BytedcliLarkAuthMonitor serverId="server-1" />);
  await updateConnection({ connectionEpoch: 2 });
  expect(runtime.getBytedcliLarkAuthStatus).toHaveBeenCalledTimes(2);
  await act(async () => old.reject(new Error("Transport not connected")));
  expect(screen.queryByText("Transport not connected")).toBeNull();
});

test("ignores an old disconnected request before React receives the new snapshot", async () => {
  const old = deferred<unknown>();
  runtime.getBytedcliLarkAuthStatus.mockReturnValueOnce(old.promise);
  render(<BytedcliLarkAuthMonitor serverId="server-1" />);
  await act(async () => {
    connection.snapshot = { ...connection.snapshot, connectionStatus: "connecting" };
    old.reject(new Error("Transport not connected"));
  });
  expect(screen.queryByText("Transport not connected")).toBeNull();
  await updateConnection({ connectionEpoch: 2, connectionStatus: "online" });
  expect(runtime.getBytedcliLarkAuthStatus).toHaveBeenCalledTimes(2);
});

test("does not start login from a late unauthorized status on the old connection", async () => {
  const old = deferred<unknown>();
  runtime.getBytedcliLarkAuthStatus.mockReturnValueOnce(old.promise);
  render(<BytedcliLarkAuthMonitor serverId="server-1" />);
  await updateConnection({ connectionEpoch: 2 });
  await act(async () => old.resolve({ status: { loggedIn: false, state: "needs_authorization" } }));
  expect(runtime.startBytedcliLarkAuthorization).not.toHaveBeenCalled();
});

test("discards a late authorization link after a connection upgrade", async () => {
  const old = deferred<unknown>();
  runtime.getBytedcliLarkAuthStatus.mockResolvedValueOnce({
    status: { loggedIn: false, state: "needs_authorization" },
  });
  runtime.startBytedcliLarkAuthorization.mockReturnValueOnce(old.promise);
  render(<BytedcliLarkAuthMonitor serverId="server-1" />);
  await waitFor(() => expect(runtime.startBytedcliLarkAuthorization).toHaveBeenCalledTimes(1));
  await updateConnection({ connectionEpoch: 2 });
  await act(async () => old.resolve({ authorizationUrl: "https://accounts.feishu.cn/stale" }));
  expect(screen.queryByText("bytedcli 飞书需要授权")).toBeNull();
});

test("shows a genuine CLI error and lets the user retry", async () => {
  runtime.getBytedcliLarkAuthStatus.mockResolvedValueOnce({ error: "bytedcli 登录检查失败" });
  render(<BytedcliLarkAuthMonitor serverId="server-1" />);
  expect(await screen.findByText("bytedcli 登录检查失败")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "重新检查" }));
  await waitFor(() => expect(screen.queryByText("bytedcli 登录检查失败")).toBeNull());
});

test("accepts an already logged-in start result without an authorization URL", async () => {
  runtime.getBytedcliLarkAuthStatus.mockResolvedValueOnce({
    status: { loggedIn: false, state: "needs_authorization" },
  });
  runtime.startBytedcliLarkAuthorization.mockResolvedValue({
    error: null,
    status: { loggedIn: true, state: "ready" },
    authorizationUrl: null,
  });
  render(<BytedcliLarkAuthMonitor serverId="server-1" />);
  await waitFor(() => expect(runtime.startBytedcliLarkAuthorization).toHaveBeenCalledTimes(1));
  expect(screen.queryByTestId("authorization-notice-dialog")).toBeNull();
});

test("ignores a rejected manual recheck after a connection upgrade", async () => {
  const old = deferred<unknown>();
  runtime.getBytedcliLarkAuthStatus
    .mockResolvedValueOnce({ error: "检查暂时失败" })
    .mockReturnValueOnce(old.promise)
    .mockResolvedValue({ error: "新连接的检查失败" });
  render(<BytedcliLarkAuthMonitor serverId="server-1" />);
  await screen.findByText("检查暂时失败");
  fireEvent.click(screen.getByRole("button", { name: "重新检查" }));
  await updateConnection({ connectionEpoch: 2 });
  await act(async () => old.reject(new Error("Transport not connected")));
  expect(screen.queryByText("Transport not connected")).toBeNull();
  expect(screen.getByText("新连接的检查失败")).toBeTruthy();
});

test("preserves an existing login challenge when rechecking the same client after upgrade", async () => {
  runtime.getBytedcliLarkAuthStatus.mockResolvedValue({
    status: { loggedIn: false, state: "needs_authorization" },
  });
  runtime.startBytedcliLarkAuthorization.mockResolvedValue({
    authorizationUrl: "https://accounts.feishu.cn/original-challenge",
  });
  render(<BytedcliLarkAuthMonitor serverId="server-1" />);
  await screen.findByText("https://accounts.feishu.cn/original-challenge");
  await updateConnection({ connectionEpoch: 2 });
  expect(runtime.getBytedcliLarkAuthStatus).toHaveBeenCalledTimes(2);
  expect(runtime.startBytedcliLarkAuthorization).toHaveBeenCalledTimes(1);
  expect(screen.getByText("https://accounts.feishu.cn/original-challenge")).toBeTruthy();
});

test("ignores a verification rejection from the old connection after a new notice appears", async () => {
  const old = deferred<unknown>();
  runtime.getBytedcliLarkAuthStatus.mockResolvedValue({
    status: { loggedIn: false, state: "needs_authorization" },
  });
  runtime.startBytedcliLarkAuthorization.mockResolvedValue({
    authorizationUrl: "https://accounts.feishu.cn/current",
  });
  runtime.verifyBytedcliLarkAuthorization.mockReturnValueOnce(old.promise);
  render(<BytedcliLarkAuthMonitor serverId="server-1" />);
  await screen.findByText("bytedcli 飞书需要授权");
  fireEvent.click(screen.getByRole("button", { name: "已授权，校验" }));
  await updateConnection({ connectionEpoch: 2 });
  await act(async () => old.reject(new Error("Transport not connected")));
  expect(screen.queryByText("Transport not connected")).toBeNull();
  expect(screen.getByText("bytedcli 飞书需要授权")).toBeTruthy();
});

test("keeps the daily interval after rechecking a new connection", async () => {
  vi.useFakeTimers();
  render(<BytedcliLarkAuthMonitor serverId="server-1" />);
  await updateConnection({ connectionEpoch: 2 });
  await act(async () => vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000));
  expect(runtime.getBytedcliLarkAuthStatus).toHaveBeenCalledTimes(3);
});
