// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, cleanup, renderHook } from "@testing-library/react";
import ts from "typescript";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import {
  useSidebarWorkspaceBulkArchive,
  useSidebarWorkspaceBulkArchiveStore,
  useSidebarWorkspaceBulkProjectSelection,
} from "./sidebar-workspace-bulk-archive";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: vi.fn() }) }));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ getClient: () => null }),
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeatureMap: () => new Map() }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: vi.fn(async () => true) }));
vi.mock("@/workspace/workspace-archive", () => ({ archiveWorkspacesOptimistically: vi.fn() }));
vi.mock("@/workspace/workspace-remove", () => ({ removeWorkspaces: vi.fn() }));
vi.mock("@/utils/sidebar-workspace-archive-redirect", () => ({
  redirectIfArchivingActiveWorkspace: vi.fn(),
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useActiveWorkspaceSelection: () => null,
}));
vi.mock("@/stores/workspace-layout-store", () => ({
  useWorkspaceLayoutStore: {
    getState: () => ({
      retainArchivedWorkspaceTabs: vi.fn(),
      purgeWorkspace: vi.fn(),
    }),
  },
}));

function workspaceEntry(
  serverId: string,
  workspaceId: string,
  archivingAt: string | null = null,
): SidebarWorkspaceEntry {
  return {
    workspaceKey: `${serverId}:${workspaceId}`,
    serverId,
    workspaceId,
    archivingAt,
  } as SidebarWorkspaceEntry;
}

beforeEach(() => {
  useSidebarWorkspaceBulkArchiveStore.getState().cancel();
});

afterEach(cleanup);

it("selects every active workspace of one project and allows clearing single rows", () => {
  const entries = new Map([
    ["a:ws-1", workspaceEntry("a", "ws-1")],
    ["a:ws-2", workspaceEntry("a", "ws-2")],
    ["a:ws-3", workspaceEntry("a", "ws-3", "2026-01-01T00:00:00.000Z")],
    ["b:ws-1", workspaceEntry("b", "ws-1")],
  ]);
  const projectWorkspaceKeys = ["a:ws-1", "a:ws-2", "a:ws-3"];
  const { result } = renderHook(() => ({
    bulk: useSidebarWorkspaceBulkArchive(entries),
    project: useSidebarWorkspaceBulkProjectSelection(projectWorkspaceKeys, entries),
  }));

  act(() => result.current.bulk.start());
  act(() => useSidebarWorkspaceBulkArchiveStore.getState().toggle("b:ws-1"));
  expect(result.current.project.allSelected).toBe(false);
  expect(result.current.project.indeterminate).toBe(false);

  act(() => result.current.project.toggle());

  expect(result.current.project.allSelected).toBe(true);
  expect(result.current.project.indeterminate).toBe(false);
  expect(result.current.project.selectedCount).toBe(2);
  expect([...useSidebarWorkspaceBulkArchiveStore.getState().selectedKeys].sort()).toEqual([
    "a:ws-1",
    "a:ws-2",
    "b:ws-1",
  ]);

  act(() => useSidebarWorkspaceBulkArchiveStore.getState().toggle("a:ws-2"));

  expect(result.current.project.allSelected).toBe(false);
  expect(result.current.project.indeterminate).toBe(true);
  expect(result.current.project.selectedCount).toBe(1);

  act(() => result.current.project.toggle());
  expect(result.current.project.allSelected).toBe(true);
  expect(result.current.project.selectedCount).toBe(2);

  act(() => result.current.project.toggle());
  expect(result.current.project.allSelected).toBe(false);
  expect(result.current.project.indeterminate).toBe(false);
  expect([...useSidebarWorkspaceBulkArchiveStore.getState().selectedKeys]).toEqual(["b:ws-1"]);
});

it("ignores project selection toggles outside selection mode or when archived", () => {
  const entries = new Map([["a:ws-1", workspaceEntry("a", "ws-1", "2026-01-01T00:00:00.000Z")]]);
  const { result } = renderHook(() => useSidebarWorkspaceBulkProjectSelection(["a:ws-1"], entries));

  act(() => result.current.toggle());
  expect(result.current.selectedCount).toBe(0);

  act(() => useSidebarWorkspaceBulkArchiveStore.getState().start());
  act(() => result.current.toggle());
  expect(useSidebarWorkspaceBulkArchiveStore.getState().selectedKeys.size).toBe(0);
});

it("starts with an empty selection", () => {
  const { result } = renderHook(() => useSidebarWorkspaceBulkArchive(new Map()));

  act(() => result.current.start());

  expect(result.current.active).toBe(true);
  expect(result.current.selectedCount).toBe(0);
});

it("keeps archive cleanup separate from destructive workspace removal", () => {
  const source = ts.createSourceFile(
    "sidebar-workspace-bulk-archive.tsx",
    readFileSync("src/components/sidebar/sidebar-workspace-bulk-archive.tsx", "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const callbacks = new Map<string, string[]>();
  const collectCalls = (node: ts.Node, names: string[]): void => {
    if (ts.isCallExpression(node)) names.push(node.expression.getText(source));
    ts.forEachChild(node, (child) => collectCalls(child, names));
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      ["archiveSelected", "removeSelected"].includes(node.name.text) &&
      node.initializer
    ) {
      const calls: string[] = [];
      collectCalls(node.initializer, calls);
      callbacks.set(node.name.text, calls);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(callbacks.get("archiveSelected")).toContain(
    "useWorkspaceLayoutStore.getState().retainArchivedWorkspaceTabs",
  );
  expect(callbacks.get("archiveSelected")).not.toContain(
    "useWorkspaceLayoutStore.getState().purgeWorkspace",
  );
  expect(callbacks.get("removeSelected")).toContain(
    "useWorkspaceLayoutStore.getState().purgeWorkspace",
  );
  expect(callbacks.get("removeSelected")).not.toContain(
    "useWorkspaceLayoutStore.getState().retainArchivedWorkspaceTabs",
  );
});
