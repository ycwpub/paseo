/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client";
import type { MiniappDirectory } from "@getpaseo/protocol/messages";
import { useMiniappContacts } from "@/data/use-miniapp-contacts";

type MiniappResult = Awaited<ReturnType<DaemonClient["createMiniappContact"]>>;

function directory(revision: number, name = `联系人 ${revision}`): MiniappDirectory {
  return { revision, contacts: [{ id: "one", name, appId: "wxOne", updatedAt: "2026-12-08" }] };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function makeClient() {
  const listeners = new Set<(message: { payload: { directory: MiniappDirectory } }) => void>();
  const observations: { ready: Promise<void>; release: ReturnType<typeof vi.fn> }[] = [];
  return {
    listeners,
    observations,
    observeEvents: vi.fn((_events: string[]) => {
      const observation = { ready: Promise.resolve(), release: vi.fn(async () => {}) };
      observations.push(observation);
      return observation;
    }),
    on: vi.fn(
      (
        _event: string,
        listener: (message: { payload: { directory: MiniappDirectory } }) => void,
      ) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    ),
    listMiniappContacts: vi.fn(
      async (): Promise<MiniappResult> => ({
        directory: directory(1),
        error: null,
        requestId: "list",
      }),
    ),
    createMiniappContact: vi.fn(
      async (): Promise<MiniappResult> => ({
        directory: directory(2),
        error: null,
        requestId: "create",
      }),
    ),
    updateMiniappContact: vi.fn(
      async (): Promise<MiniappResult> => ({
        directory: directory(3),
        error: null,
        requestId: "update",
      }),
    ),
    deleteMiniappContacts: vi.fn(
      async (): Promise<MiniappResult> => ({
        directory: { contacts: [], revision: 4 },
        error: null,
        requestId: "delete",
      }),
    ),
  };
}

const runtime = vi.hoisted(() => ({
  client: null as ReturnType<typeof makeClient> | null,
  connected: true,
  supported: true,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => runtime.client,
  useHostRuntimeIsConnected: () => runtime.connected,
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => runtime.supported }));

let cache: QueryClient;
function Wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={cache}>{children}</QueryClientProvider>;
}
beforeEach(() => {
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  runtime.client = makeClient();
  runtime.connected = true;
  runtime.supported = true;
});
afterEach(() => {
  cleanup();
  cache.clear();
});

test("订阅完整事件并阻止过期列表和写入响应覆盖更新的推送", async () => {
  const client = runtime.client!;
  const list = deferred<Awaited<ReturnType<typeof client.listMiniappContacts>>>();
  client.listMiniappContacts.mockReturnValueOnce(list.promise);
  const view = renderHook(() => useMiniappContacts("host"), { wrapper: Wrapper });
  expect(client.observeEvents).toHaveBeenCalledWith(["channel.miniapp.directory.changed"]);
  expect(client.on).toHaveBeenCalledWith("channel.miniapp.directory.changed", expect.any(Function));
  act(() => {
    for (const listener of client.listeners) listener({ payload: { directory: directory(5) } });
  });
  await act(async () => list.resolve({ directory: directory(1), error: null, requestId: "list" }));
  await waitFor(() => expect(view.result.current.directory?.revision).toBe(5));
  await act(async () => {
    await view.result.current.create({ name: "新联系人", appId: "ttNew" });
  });
  expect(view.result.current.directory?.revision).toBe(5);
  view.unmount();
  expect(client.listeners.size).toBe(0);
  expect(client.observations[0].release).toHaveBeenCalledOnce();
});

test("重连与再次挂载会刷新，不向旧 Host 发送 RPC", async () => {
  const client = runtime.client!;
  const view = renderHook(() => useMiniappContacts("host"), { wrapper: Wrapper });
  await waitFor(() => expect(view.result.current.directory?.revision).toBe(1));
  runtime.connected = false;
  view.rerender();
  expect(view.result.current.isConnected).toBe(false);
  await expect(view.result.current.create({ name: "名称", appId: "wx" })).rejects.toThrow("连接");
  expect(client.createMiniappContact).not.toHaveBeenCalled();
  runtime.connected = true;
  view.rerender();
  await waitFor(() => expect(client.listMiniappContacts).toHaveBeenCalledTimes(2));
  view.unmount();
  const next = renderHook(() => useMiniappContacts("host"), { wrapper: Wrapper });
  await waitFor(() => expect(client.listMiniappContacts).toHaveBeenCalledTimes(3));
  next.unmount();
  runtime.supported = false;
  const unsupported = renderHook(() => useMiniappContacts("old"), { wrapper: Wrapper });
  await act(async () => {});
  expect(unsupported.result.current.supported).toBe(false);
  expect(client.listMiniappContacts).toHaveBeenCalledTimes(3);
  await expect(unsupported.result.current.remove(["one"])).rejects.toThrow("更新");
  expect(client.deleteMiniappContacts).not.toHaveBeenCalled();
  expect(client.observeEvents).toHaveBeenCalledTimes(3);
});

test("切换 Host 或 client 后丢弃旧请求，且卸载后不写入缓存", async () => {
  const old = runtime.client!;
  const pending = deferred<Awaited<ReturnType<typeof old.createMiniappContact>>>();
  old.createMiniappContact.mockReturnValueOnce(pending.promise);
  const view = renderHook(({ host }) => useMiniappContacts(host), {
    initialProps: { host: "one" },
    wrapper: Wrapper,
  });
  await waitFor(() => expect(view.result.current.directory?.revision).toBe(1));
  let saving!: Promise<boolean>;
  act(() => {
    saving = view.result.current.create({ name: "旧", appId: "old" });
  });
  runtime.client = makeClient();
  runtime.client.listMiniappContacts.mockResolvedValue({
    directory: directory(1, "新 Host"),
    error: null,
    requestId: "new",
  });
  view.rerender({ host: "two" });
  await waitFor(() => expect(view.result.current.directory?.contacts[0].name).toBe("新 Host"));
  await act(async () =>
    pending.resolve({ directory: directory(99, "旧 Host"), error: null, requestId: "old" }),
  );
  expect(await saving).toBe(false);
  expect(view.result.current.directory?.contacts[0].name).toBe("新 Host");
  expect(old.listeners.size).toBe(0);
  expect(old.observations[0].release).toHaveBeenCalledOnce();
  const newClient = makeClient();
  newClient.listMiniappContacts.mockResolvedValue({
    directory: directory(1, "替换 client"),
    error: null,
    requestId: "replacement",
  });
  runtime.client = newClient;
  view.rerender({ host: "two" });
  await waitFor(() => expect(view.result.current.directory?.contacts[0].name).toBe("替换 client"));
  const late = deferred<Awaited<ReturnType<typeof newClient.updateMiniappContact>>>();
  newClient.updateMiniappContact.mockReturnValueOnce(late.promise);
  act(() => {
    saving = view.result.current.update("one", { name: "迟到", appId: "wx" });
  });
  view.unmount();
  const before = cache
    .getQueryCache()
    .getAll()
    .map((query) => query.state.data);
  await act(async () =>
    late.resolve({ directory: directory(100), error: null, requestId: "late" }),
  );
  expect(await saving).toBe(false);
  expect(
    cache
      .getQueryCache()
      .getAll()
      .map((query) => query.state.data),
  ).toEqual(before);
});

test("同一时刻拒绝重复写入，服务端错误不改变目录", async () => {
  const client = runtime.client!;
  const pending = deferred<Awaited<ReturnType<typeof client.createMiniappContact>>>();
  client.createMiniappContact.mockReturnValueOnce(pending.promise);
  const view = renderHook(() => useMiniappContacts("host"), { wrapper: Wrapper });
  await waitFor(() => expect(view.result.current.directory).toBeTruthy());
  let saving!: Promise<boolean>;
  act(() => {
    saving = view.result.current.create({ name: "名称", appId: "wx" });
  });
  const rejected = expect(saving).rejects.toThrow("AppID 已存在");
  await expect(view.result.current.remove(["one"])).rejects.toThrow("操作");
  await act(async () =>
    pending.resolve({ directory: null, error: "AppID 已存在", requestId: "failed" }),
  );
  await rejected;
  expect(view.result.current.directory?.revision).toBe(1);
  expect(view.result.current.isMutating).toBe(false);
});

test("先等待 owned subscription ready 再获取权威目录，卸载释放尚未就绪的订阅", async () => {
  const client = runtime.client!;
  const bootstrap = deferred<void>();
  const release = vi.fn(async () => {});
  client.observeEvents.mockReturnValueOnce({ ready: bootstrap.promise, release });
  const view = renderHook(() => useMiniappContacts("host"), { wrapper: Wrapper });
  expect(client.observeEvents).toHaveBeenCalledWith(["channel.miniapp.directory.changed"]);
  await act(async () => {});
  expect(client.listMiniappContacts).not.toHaveBeenCalled();
  act(() => {
    for (const listener of client.listeners) listener({ payload: { directory: directory(5) } });
  });
  await act(async () => bootstrap.resolve());
  await waitFor(() => expect(client.listMiniappContacts).toHaveBeenCalledOnce());
  expect(view.result.current.directory?.revision).toBe(5);
  view.unmount();
  expect(release).toHaveBeenCalledOnce();
  const pending = deferred<void>();
  const releasePending = vi.fn(async () => {});
  client.observeEvents.mockReturnValueOnce({ ready: pending.promise, release: releasePending });
  const next = renderHook(() => useMiniappContacts("host"), { wrapper: Wrapper });
  next.unmount();
  await act(async () => pending.resolve());
  expect(releasePending).toHaveBeenCalledOnce();
  expect(client.listMiniappContacts).toHaveBeenCalledOnce();
});

test("订阅失败显示中文错误并支持重试，未就绪时不读取目录", async () => {
  const client = runtime.client!;
  client.observeEvents.mockReturnValueOnce({
    ready: Promise.reject(new Error("订阅失败")),
    release: vi.fn(async () => {}),
  });
  const view = renderHook(() => useMiniappContacts("host"), { wrapper: Wrapper });
  await waitFor(() => expect(view.result.current.error).toBe("订阅失败"));
  expect(client.listMiniappContacts).not.toHaveBeenCalled();
  await act(async () => {
    await view.result.current.refetch();
  });
  await waitFor(() => expect(client.listMiniappContacts).toHaveBeenCalledOnce());
  expect(view.result.current.directory?.revision).toBe(1);
});

test("StrictMode 重建后忽略已释放订阅的迟到 ready", async () => {
  const client = runtime.client!;
  const first = deferred<void>();
  const second = deferred<void>();
  const releaseFirst = vi.fn(async () => {});
  const releaseSecond = vi.fn(async () => {});
  client.observeEvents
    .mockReturnValueOnce({ ready: first.promise, release: releaseFirst })
    .mockReturnValueOnce({ ready: second.promise, release: releaseSecond });
  const view = renderHook(() => useMiniappContacts("host"), {
    wrapper: Wrapper,
    reactStrictMode: true,
  });
  expect(releaseFirst).toHaveBeenCalledOnce();
  await act(async () => first.resolve());
  expect(client.listMiniappContacts).not.toHaveBeenCalled();
  await act(async () => second.resolve());
  await waitFor(() => expect(client.listMiniappContacts).toHaveBeenCalledOnce());
  view.unmount();
  expect(releaseSecond).toHaveBeenCalledOnce();
});
