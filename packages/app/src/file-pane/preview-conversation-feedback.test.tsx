// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FilePreviewExtensions } from "./preview-extensions";
import type { WorkspaceTab } from "@/workspace-tabs/model";

const mocked = vi.hoisted(() => ({
  pane: {
    serverId: "host-a",
    workspaceId: "workspace-a",
    tabId: "file",
    target: { kind: "file", path: "/workspace/preview.html" },
    fileNavigationRevision: 1,
  },
  tabs: [
    { tabId: "explorer", createdAt: 1, target: { kind: "files" } },
    { tabId: "chat-a", createdAt: 2, target: { kind: "agent", agentId: "agent-a" } },
    { tabId: "chat-b", createdAt: 3, target: { kind: "agent", agentId: "agent-b" } },
  ] as WorkspaceTab[],
}));
vi.mock("@/panels/pane-context", () => ({ usePaneContext: () => mocked.pane }));
vi.mock("@/stores/session-store-hooks", () => ({ useWorkspaceDirectory: () => "/workspace" }));
vi.mock("@/components/retained-panel", () => ({ useRetainedPanelActive: () => true }));
vi.mock("@/hooks/use-app-visible", () => ({ useAppActivelyVisible: () => true }));
vi.mock("./document-preview", () => ({ DocumentPreview: () => null }));
vi.mock("@/stores/workspace-layout-store", () => ({
  collectAllTabs: (tabs: WorkspaceTab[]) => tabs,
  useWorkspaceLayoutStore: (select: (state: unknown) => unknown) =>
    select({
      layoutByWorkspace: {
        "host-a:workspace-a": {
          root: mocked.tabs,
          parentTabIdByTabId: { file: "explorer" },
        },
        "host-b:workspace-a": {
          root: [{ tabId: "foreign", target: { kind: "agent", agentId: "foreign-agent" } }],
          parentTabIdByTabId: { file: "explorer" },
        },
      },
    }),
}));
vi.mock("./html-selection-feedback", () => ({
  HtmlSelectionFeedback: ({
    context,
    conversationPicker,
  }: {
    context: { sessionKey: string | null };
    conversationPicker: React.ReactNode;
  }) => (
    <>
      {conversationPicker}
      <output data-testid="target">{context.sessionKey ?? "unselected"}</output>
    </>
  ),
}));
const preview = {
  path: "/workspace/preview.html",
  kind: "text" as const,
  content: "<button>Feedback</button>",
  encoding: "utf-8" as const,
  hasBom: false,
  size: 25,
  modifiedAt: "2026-12-01T00:00:00Z",
};
afterEach(() => {
  cleanup();
  mocked.pane.serverId = "host-a";
  mocked.pane.workspaceId = "workspace-a";
  mocked.pane.fileNavigationRevision = 1;
});

it("requires an explicit Explorer choice and rejects a closed target without choosing another chat", () => {
  const result = render(<FilePreviewExtensions preview={preview} />);
  expect(result.getByTestId("target").textContent).toBe("unselected");
  fireEvent.change(result.getByLabelText("反馈对话"), { target: { value: "chat-b" } });
  expect(result.getByTestId("target").textContent).toBe("agent-b");
  const tabs = mocked.tabs;
  mocked.tabs = tabs.filter((tab) => tab.tabId !== "chat-b");
  try {
    result.rerender(<FilePreviewExtensions preview={preview} />);
    expect(result.getByTestId("target").textContent).toBe("unselected");
  } finally {
    mocked.tabs = tabs;
  }
});

it.each(["serverId", "workspaceId", "fileNavigationRevision"] as const)(
  "resets an explicit target when %s changes",
  (field) => {
    const result = render(<FilePreviewExtensions preview={preview} />);
    fireEvent.change(result.getByLabelText("反馈对话"), { target: { value: "chat-a" } });
    expect(result.getByTestId("target").textContent).toBe("agent-a");
    if (field === "serverId") mocked.pane.serverId = "host-b";
    if (field === "workspaceId") mocked.pane.workspaceId = "workspace-b";
    if (field === "fileNavigationRevision") mocked.pane.fileNavigationRevision = 2;
    result.rerender(<FilePreviewExtensions preview={preview} />);
    expect(result.getByTestId("target").textContent).toBe("unselected");
    if (field === "serverId") {
      expect(result.getByLabelText("反馈对话").textContent).toContain("foreign-agent");
      expect(result.getByLabelText("反馈对话").textContent).not.toContain("agent-a");
    }
  },
);
