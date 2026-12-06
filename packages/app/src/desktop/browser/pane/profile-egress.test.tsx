// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useBrowserStore } from "@/desktop/browser/store";
import { createBrowserRecord } from "@/desktop/browser/store/state";
import {
  clearResidentBrowserWebviewsForTests,
  getResidentBrowserWebview,
} from "../resident-webviews";
import { BrowserPane } from "./index.electron";

const bridge = vi.hoisted(() => ({
  prepareEgress: vi.fn(),
  registerAttachedBrowser: vi.fn(async () => {}),
}));
vi.mock("@/desktop/host", () => ({
  isElectronRuntime: () => true,
  getDesktopHost: () => ({ browser: bridge }),
}));
vi.mock("@/components/retained-panel", () => ({ useRetainedPanelActive: () => false }));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({}) }));
vi.mock("@/attachments/service", () => ({ persistAttachmentFromDataUrl: vi.fn() }));
vi.mock("@/attachments/workspace-attachments-store", () => ({
  buildWorkspaceAttachmentScopeKey: () => null,
  useWorkspaceAttachments: () => [],
  useWorkspaceAttachmentsStore: () => vi.fn(),
}));
vi.mock("@/components/ui/button", () => ({ Button: () => null }));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: () => null,
  TooltipTrigger: () => null,
  TooltipContent: () => null,
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: () => null,
  DropdownMenuContent: () => null,
  DropdownMenuItem: () => null,
  DropdownMenuTrigger: () => null,
}));
vi.mock("@/components/ui/text-input", () => ({ EditingTextInput: () => null }));

afterEach(() => {
  cleanup();
  clearResidentBrowserWebviewsForTests();
  useBrowserStore.setState({ browsersById: {} });
  bridge.prepareEgress.mockReset();
});

test("a pane requests its named profile and replaces the resident guest on profile switch", async () => {
  useBrowserStore.setState({
    browsersById: {
      "browser-1": createBrowserRecord({
        browserId: "browser-1",
        initialUrl: "about:blank",
        profileSlug: "work",
        now: 0,
      }),
    },
  });
  bridge.prepareEgress.mockImplementation(async (input: { partition: string }) =>
    input.partition === "persist:paseo-profile-work"
      ? `persist:paseo-browser-managed-${"a".repeat(64)}-profile-work`
      : `persist:paseo-browser-managed-${"b".repeat(64)}-profile-personal`,
  );
  render(
    <BrowserPane browserId="browser-1" serverId="server-1" workspaceId="workspace-1" cwd={null} />,
  );
  await waitFor(() =>
    expect(bridge.prepareEgress).toHaveBeenCalledWith({
      browserId: "browser-1",
      serverId: "server-1",
      workspaceId: "workspace-1",
      partition: "persist:paseo-profile-work",
    }),
  );
  await waitFor(() => expect(getResidentBrowserWebview("browser-1")).not.toBeNull());
  const workGuest = getResidentBrowserWebview("browser-1")!;
  act(() => useBrowserStore.getState().updateBrowser("browser-1", { profileSlug: "personal" }));
  await waitFor(() =>
    expect(bridge.prepareEgress).toHaveBeenLastCalledWith({
      browserId: "browser-1",
      serverId: "server-1",
      workspaceId: "workspace-1",
      partition: "persist:paseo-profile-personal",
    }),
  );
  await waitFor(() => expect(getResidentBrowserWebview("browser-1")).not.toBe(workGuest));
  expect(workGuest.isConnected).toBe(false);
  expect(getResidentBrowserWebview("browser-1")!.getAttribute("partition")).toBe(
    `persist:paseo-browser-managed-${"b".repeat(64)}-profile-personal`,
  );
});
