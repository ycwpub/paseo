// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useProjectLifecycle } from "./use-project-lifecycle";
import { i18n } from "@/i18n/i18next";

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  error: vi.fn(),
  refresh: vi.fn(async () => {}),
  bump: vi.fn(),
  retain: vi.fn(),
  purge: vi.fn(),
  client: {
    isConnected: true,
    getLastServerInfoMessage: () => ({ features: { projectLifecycle: true } }),
    archiveProject: vi.fn(async () => ({})),
    restoreProject: vi.fn(async () => ({})),
    removeProject: vi.fn(async () => ({})),
  },
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirm }));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: mocks.error }) }));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: () => mocks.client,
    refreshDirectories: mocks.refresh,
  }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: {
    getState: () => ({
      sessions: { a: { workspaces: new Map([["ws", { id: "ws", projectId: "one" }]]) } },
      bumpHistorySyncGeneration: mocks.bump,
    }),
  },
}));
vi.mock("@/stores/workspace-layout-store", () => ({
  useWorkspaceLayoutStore: {
    getState: () => ({
      retainArchivedWorkspaceTabs: mocks.retain,
      purgeWorkspace: mocks.purge,
    }),
  },
}));

beforeEach(async () => {
  await i18n.changeLanguage("zh-CN");
  vi.clearAllMocks();
  mocks.client.isConnected = true;
  mocks.confirm.mockResolvedValue(true);
});
afterEach(cleanup);
const project = { projectName: "Example", hosts: [{ serverId: "a", projectId: "one" }] };

it("uses reversible archive confirmation and retains workspace tabs", async () => {
  const { result } = renderHook(() => useProjectLifecycle(project));
  await act(async () => {
    await result.current.archive();
  });
  expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ destructive: false }));
  expect(mocks.confirm.mock.calls[0]![0].message).not.toContain("~/.paseo/projects/");
  expect(mocks.client.archiveProject).toHaveBeenCalledExactlyOnceWith("one");
  expect(mocks.retain).toHaveBeenCalledWith("a:ws");
  expect(mocks.purge).not.toHaveBeenCalled();
});

it("confirms the exact managed path and irreversible runtime shutdown before deletion", async () => {
  const { result } = renderHook(() => useProjectLifecycle(project));
  await act(async () => {
    await result.current.delete();
  });
  const confirmation = mocks.confirm.mock.calls[0]![0];
  expect(confirmation.destructive).toBe(true);
  expect(confirmation.message).toContain("~/.paseo/projects/one");
  expect(confirmation.message).toContain("Agent");
  expect(confirmation.message).toContain("终端");
  expect(confirmation.message).toContain("无法恢复");
  expect(confirmation.cancelLabel).toBe("取消");
  expect(mocks.client.removeProject).toHaveBeenCalledExactlyOnceWith("one");
  expect(mocks.purge).toHaveBeenCalledWith("a:ws");
  expect(mocks.retain).not.toHaveBeenCalled();
});

it("never dispatches after cancellation or a disconnect while confirming", async () => {
  mocks.confirm.mockResolvedValueOnce(false);
  const { result } = renderHook(() => useProjectLifecycle(project));
  await act(async () => {
    await result.current.delete();
  });
  expect(mocks.client.removeProject).not.toHaveBeenCalled();
  mocks.confirm.mockImplementationOnce(async () => {
    mocks.client.isConnected = false;
    return true;
  });
  await act(async () => {
    await result.current.archive();
  });
  expect(mocks.client.archiveProject).not.toHaveBeenCalled();
  expect(mocks.error).toHaveBeenCalled();
});

it("restores through project RPC without purging tabs or restarting runtime", async () => {
  const { result } = renderHook(() => useProjectLifecycle(project));
  await act(async () => {
    await result.current.restore();
  });
  expect(mocks.client.restoreProject).toHaveBeenCalledExactlyOnceWith("one");
  expect(mocks.purge).not.toHaveBeenCalled();
  expect(mocks.refresh).toHaveBeenCalledWith("a");
  expect(mocks.bump).toHaveBeenCalledWith("a");
});
