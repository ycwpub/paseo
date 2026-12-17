/** @vitest-environment jsdom */
import { type PropsWithChildren } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type {
  LarkWorkbenchAction,
  LarkWorkbenchResponse,
} from "@getpaseo/protocol/channel/lark/workbench-types";
import { useWorkbench } from "./use-workbench";

const runtime = vi.hoisted(() => ({ manage: vi.fn() }));
vi.mock("@/runtime/host-runtime", () => {
  const client = { manageLarkWorkbench: runtime.manage };
  return { useHostRuntimeClient: () => client, useHostRuntimeIsConnected: () => true };
});
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => true }));
afterEach(() => {
  cleanup();
  runtime.manage.mockReset();
});

it("search queries reset pagination and ignore late results from the previous scope", async () => {
  let finish: ((response: LarkWorkbenchResponse) => void) | undefined;
  runtime.manage.mockImplementation(async (action: LarkWorkbenchAction) => {
    if (action.op !== "messages") return { requestId: "test", error: null };
    if (action.search === "slow")
      return new Promise<LarkWorkbenchResponse>((resolve) => {
        finish = resolve;
      });
    return {
      requestId: "test",
      error: null,
      messages: [],
      hasMore: !action.search && !action.cursor,
      cursor: !action.search && !action.cursor ? "page-one" : null,
    };
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Wrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  const initialProps: { search?: string; completed?: boolean } = {
    search: undefined,
    completed: undefined,
  };
  const view = renderHook(
    ({ search, completed }: { search?: string; completed?: boolean }) =>
      useWorkbench("host", "account", { filter: "all", search, completed }),
    { initialProps, wrapper: Wrapper },
  );
  await waitFor(() => expect(view.result.current.hasMore).toBe(true));
  act(() => view.result.current.loadMore());
  await waitFor(() =>
    expect(runtime.manage).toHaveBeenCalledWith(
      expect.objectContaining({ op: "messages", cursor: "page-one" }),
      expect.anything(),
    ),
  );
  view.rerender({ search: "slow", completed: true });
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  view.rerender({ search: "new", completed: true });
  await waitFor(() =>
    expect(runtime.manage).toHaveBeenCalledWith(
      expect.objectContaining({
        op: "messages",
        filter: "all",
        search: "new",
        completed: true,
        cursor: undefined,
      }),
      expect.anything(),
    ),
  );
  expect(
    runtime.manage.mock.calls.filter(
      ([action]) => action.op === "messages" && action.search === "new",
    ),
  ).toHaveLength(1);
  await act(async () => {
    finish?.({ requestId: "old", error: null, messages: [], hasMore: true, cursor: "old-cursor" });
  });
  expect(view.result.current.hasMore).toBe(false);
  view.unmount();
  client.clear();
});
