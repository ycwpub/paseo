import { describe, expect, test } from "vitest";
import type { BrowserAutomationExecuteRequest } from "@getpaseo/protocol/browser-automation/rpc-schemas";
import { BrowserToolsBroker, type BrowserHostClient } from "./broker.js";

const BROWSER_ID = "11111111-1111-4111-8111-111111111111";

function createHost(id: string, canUseProjectProxy?: () => boolean) {
  const receivedRequests: BrowserAutomationExecuteRequest[] = [];
  return {
    id,
    hostKind: "desktop app",
    supportedCommands: ["snapshot", "new_tab"],
    sendBrowserAutomationRequest: (request) => receivedRequests.push(request),
    receivedRequests,
    ...(canUseProjectProxy ? { canUseProjectProxy } : {}),
  } satisfies BrowserHostClient & { receivedRequests: BrowserAutomationExecuteRequest[] };
}

describe("browser tool egress enforcement", () => {
  test("revokes cached browser tools and pending calls when proxy enforcement starts", async () => {
    let enforcing = false;
    const broker = new BrowserToolsBroker({ isEnabled: () => !enforcing });
    const client = createHost("desktop");
    broker.registerClient(client);
    const command = { command: "snapshot", args: { browserId: BROWSER_ID } } as const;
    const pending = broker.execute({ command });
    expect(client.receivedRequests).toHaveLength(1);

    enforcing = true;
    broker.revokePendingRequests();
    const disabled = { ok: false, error: { code: "browser_disabled", retryable: false } };
    await expect(pending).resolves.toMatchObject(disabled);
    await expect(broker.execute({ command })).resolves.toMatchObject(disabled);
    expect(client.receivedRequests).toHaveLength(1);
    expect(broker.getPendingRequestCount()).toBe(0);

    enforcing = false;
    const restored = broker.execute({ command, timeoutMs: 1 });
    expect(client.receivedRequests).toHaveLength(2);
    await restored;
  });

  test("under enforcement dispatches only to a live Project browser host", async () => {
    let enforcing = false;
    let local = true;
    const broker = new BrowserToolsBroker({ requireProjectBrowser: () => enforcing });
    const desktop = createHost("project-desktop", () => local);
    const external = createHost("external-desktop");
    broker.registerClient(desktop);
    broker.registerClient(external);
    const [projectTarget, externalTarget] = broker.listBrowserHosts();
    const command = { command: "new_tab", args: {} } as const;
    const legacy = broker.execute({
      command,
      workspaceId: "workspace",
      browserHostId: externalTarget.browserHostId,
    });
    expect(external.receivedRequests).toHaveLength(1);

    enforcing = true;
    broker.revokePendingRequests();
    expect(broker.listBrowserHosts()).toEqual([projectTarget]);
    await expect(legacy).resolves.toMatchObject({ error: { code: "browser_disabled" } });
    await expect(broker.execute({ command })).resolves.toMatchObject({
      error: { code: "browser_disabled" },
    });
    await expect(
      broker.execute({
        command,
        workspaceId: "workspace",
        browserHostId: externalTarget.browserHostId,
      }),
    ).resolves.toMatchObject({ error: { code: "browser_no_host" } });
    const pending = broker.execute({ command, workspaceId: "workspace" });
    expect(external.receivedRequests).toHaveLength(1);
    const request = desktop.receivedRequests[0];
    expect(request).toMatchObject({ managed: true, workspaceId: "workspace" });
    const response = {
      type: "browser.automation.execute.response",
      payload: {
        ok: true,
        requestId: request.requestId,
        result: {
          command: "new_tab",
          browserId: BROWSER_ID,
          workspaceId: "workspace",
          url: "https://example.com",
        },
      },
    } as const;
    expect(broker.receiveResponse(response, external.id, true)).toBe(false);
    expect(broker.receiveResponse(response, desktop.id, false)).toBe(false);
    expect(broker.receiveResponse(response, [desktop.id], false)).toBe(false);
    expect(broker.receiveResponse(response, desktop.id, true)).toBe(true);
    await expect(pending).resolves.toMatchObject({ ok: true });

    local = false;
    expect(broker.listBrowserHosts()).toEqual([]);
    await expect(broker.execute({ command, workspaceId: "workspace" })).resolves.toMatchObject({
      error: { code: "browser_no_host" },
    });
    expect(external.receivedRequests).toHaveLength(1);
  });
});
