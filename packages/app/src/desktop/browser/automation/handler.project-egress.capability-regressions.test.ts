import { expect, test, vi } from "vitest";
import { useBrowserStore } from "@/desktop/browser/store";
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
