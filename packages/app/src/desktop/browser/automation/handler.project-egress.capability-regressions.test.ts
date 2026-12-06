import { expect, test, vi } from "vitest";
import { useBrowserStore } from "@/desktop/browser/store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { mountBrowserAutomationHandler, type BrowserAutomationHandlerOptions } from "./handler";

test("a managed browser command has no side effects without a Project proxy bridge", async () => {
  type Listener = Parameters<BrowserAutomationHandlerOptions["client"]["on"]>[1];
  let receive: Listener | undefined;
  const sendResponse = vi.fn();
  const ensureResidentBrowserWebview = vi.fn();
  const executeAutomationCommand = vi.fn();
  const browsersBefore = useBrowserStore.getState().browsersById;
  const unmount = mountBrowserAutomationHandler({
    client: {
      on(_type, listener) {
        receive = listener;
        return () => {
          receive = undefined;
        };
      },
      sendBrowserAutomationExecuteResponse: sendResponse,
    },
    getHost: () => ({ browser: { executeAutomationCommand } }),
    serverId: "server-1",
    ensureResidentBrowserWebview,
  });

  try {
    expect(receive).toBeTypeOf("function");
    receive?.({
      type: "browser.automation.execute.request",
      requestId: "req-managed",
      agentId: "agent-1",
      workspaceId: "wks_workspace_a",
      managed: true,
      command: { command: "new_tab", args: { url: "https://example.com" } },
    });
    await expect
      .poll(() => sendResponse.mock.calls[0]?.[0]?.payload)
      .toMatchObject({
        ok: false,
        error: { code: "browser_disabled" },
      });
    expect(useBrowserStore.getState().browsersById).toBe(browsersBefore);
    expect(ensureResidentBrowserWebview).not.toHaveBeenCalled();
    expect(executeAutomationCommand).not.toHaveBeenCalled();
  } finally {
    unmount();
  }
});

test("managed new tabs send the default profile identity and use only the prepared partition", async () => {
  await useBrowserStore.persist.rehydrate();
  type Listener = Parameters<BrowserAutomationHandlerOptions["client"]["on"]>[1];
  let receive: Listener | undefined;
  const sendResponse = vi.fn();
  const ensureResidentBrowserWebview = vi.fn();
  const partition = `persist:paseo-browser-managed-${"a".repeat(64)}`;
  const prepareEgress = vi.fn(async () => partition);
  const browsersBefore = useBrowserStore.getState().browsersById;
  const layoutsBefore = useWorkspaceLayoutStore.getState().layoutByWorkspace;
  const unmount = mountBrowserAutomationHandler({
    client: {
      on(_type, listener) {
        receive = listener;
        return () => {
          receive = undefined;
        };
      },
      sendBrowserAutomationExecuteResponse: sendResponse,
    },
    getHost: () => ({
      browser: {
        prepareEgress,
        profilePartition: "persist:paseo-profile-unrelated",
        registerAttachedBrowser: vi.fn(async () => {}),
        executeAutomationCommand: async (request) => ({
          requestId: request.requestId,
          ok: true,
          result: {
            command: "list_tabs",
            tabs: Object.values(useBrowserStore.getState().browsersById).map((browser) => ({
              browserId: browser.browserId,
              workspaceId: "wks_workspace_a",
              url: browser.url,
              title: browser.title,
              isActive: false,
              isLoading: false,
            })),
          },
        }),
      },
    }),
    serverId: "server-1",
    ensureResidentBrowserWebview,
  });
  try {
    receive?.({
      type: "browser.automation.execute.request",
      requestId: "req-managed-profile",
      agentId: "agent-1",
      workspaceId: "wks_workspace_a",
      managed: true,
      command: { command: "new_tab", args: {} },
    });
    await expect
      .poll(() => sendResponse.mock.calls[0]?.[0]?.payload)
      .toMatchObject({
        ok: true,
        result: { command: "new_tab" },
      });
    const browserId = sendResponse.mock.calls[0]?.[0]?.payload.result.browserId;
    expect(prepareEgress).toHaveBeenCalledWith({
      browserId,
      serverId: "server-1",
      workspaceId: "wks_workspace_a",
      partition: "persist:paseo-browser",
    });
    expect(ensureResidentBrowserWebview).toHaveBeenCalledWith(
      expect.objectContaining({
        profileHost: { profilePartition: partition, registerAttachedBrowser: expect.any(Function) },
      }),
    );
  } finally {
    unmount();
    useBrowserStore.setState({ browsersById: browsersBefore });
    useWorkspaceLayoutStore.setState({ layoutByWorkspace: layoutsBefore });
  }
});
