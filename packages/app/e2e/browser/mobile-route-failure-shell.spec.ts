import { buildHostAgentDetailRoute, buildHostWorkspaceRoute } from "@/utils/host-routes";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { daemonWsRoutePattern } from "../support/helpers/daemon-port";
import { addConnectedHostAndReload, addOfflineHostAndReload } from "../support/helpers/hosts";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { getServerId } from "../support/helpers/server-id";
import { expectAppRoute } from "../support/helpers/route-assertions";
import { seedWorkspace } from "../support/helpers/seed-client";
import { expectWorkspaceHeaderAbsent } from "../support/helpers/workspace-ui";
import type { Locator, Page } from "@playwright/test";

function visibleTestId(page: Page, testId: string): Locator {
  return page.getByTestId(testId).filter({ visible: true }).first();
}

async function expectMobileShellVisible(page: Page): Promise<void> {
  await expect(visibleTestId(page, "menu-button")).toBeVisible();
}

async function gotoPreservingHosts(page: Page, route: string) {
  await page.evaluate(() => {
    const nonce = localStorage.getItem("@paseo:e2e-seed-nonce");
    if (nonce) {
      localStorage.setItem("@paseo:e2e-disable-default-seed-once", nonce);
    }
  });
  await page.goto(route);
}

test.use({
  e2eDaemonConfig: {
    version: 1,
    daemon: {
      mcp: { enabled: false, injectIntoAgents: false },
      tools: { enabled: false },
    },
  },
});

test.describe("Mobile route failure shell", () => {
  test.describe.configure({ timeout: 240_000 });

  test("offline network keeps a cached workspace shell and cached sessions reachable", async ({
    page,
  }) => {
    const serverId = getServerId();
    const workspace = await seedWorkspace({ repoPrefix: "mobile-fault-workspace-" });
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      await gotoAppShell(page);
      await page.goto(buildHostWorkspaceRoute(serverId, workspace.workspaceId));
      await expect(
        page.getByTestId("workspace-header-title").filter({ visible: true }).first(),
      ).toBeVisible({ timeout: 30_000 });
      // Replica cache persistence is debounced by 5 seconds.
      await page.waitForTimeout(6_000);

      await page.routeWebSocket(daemonWsRoutePattern(), async (ws) => {
        await ws.close({ code: 1008, reason: "Simulated offline network." });
      });
      await page.reload();

      await expect(visibleTestId(page, "workspace-host-gate")).toBeVisible({ timeout: 30_000 });
      await expectMobileShellVisible(page);
      await expectWorkspaceHeaderAbsent(page);

      const cachedSessionsAction = visibleTestId(page, "workspace-cached-sessions-action");
      await expect(cachedSessionsAction).toBeVisible();
      await cachedSessionsAction.click();

      await expectAppRoute(page, "/sessions");
      await expectMobileShellVisible(page);
      const cachedList = page.getByTestId("sessions-cached-list").filter({ visible: true });
      await expect(page.getByTestId("sessions-cached-empty").or(cachedList)).toBeVisible({
        timeout: 30_000,
      });
      if ((await cachedList.count()) > 0) {
        await expect(page.getByTestId("sessions-cached-notice")).toBeVisible();
      }
    } finally {
      await workspace.cleanup();
    }
  });

  test("unreachable host keeps the mobile shell and host switching reachable", async ({ page }) => {
    const secondaryHost = await startIsolatedHostDaemon("mobile-fault-host");
    const firstWorkspace = await seedWorkspace({
      repoPrefix: "mobile-fault-host-a-",
      port: secondaryHost.port,
    });
    const secondWorkspace = await seedWorkspace({
      repoPrefix: "mobile-fault-host-b-",
      port: secondaryHost.port,
    });

    try {
      await page.setViewportSize({ width: 390, height: 844 });
      await gotoAppShell(page);
      await addConnectedHostAndReload(page, {
        serverId: secondaryHost.serverId,
        label: "Broken Host",
        port: secondaryHost.port,
        destination: buildHostWorkspaceRoute(secondaryHost.serverId, firstWorkspace.workspaceId),
      });
      await expect(
        page.getByTestId("workspace-header-title").filter({ visible: true }).first(),
      ).toBeVisible({ timeout: 30_000 });
      // Replica cache persistence is debounced by 5 seconds.
      await page.waitForTimeout(6_000);

      await secondaryHost.close();
      await page.waitForTimeout(2_000);

      await visibleTestId(page, "menu-button").click();
      const secondRow = visibleTestId(
        page,
        `sidebar-workspace-row-${secondaryHost.serverId}:${secondWorkspace.workspaceId}`,
      );
      await expect(secondRow).toBeVisible({ timeout: 30_000 });
      await secondRow.click();
      await expectAppRoute(
        page,
        buildHostWorkspaceRoute(secondaryHost.serverId, secondWorkspace.workspaceId),
      );

      const hostGate = visibleTestId(page, "workspace-host-gate");
      await expect(hostGate).toBeVisible({ timeout: 30_000 });
      await expectMobileShellVisible(page);
      await expectWorkspaceHeaderAbsent(page);
      await expect(hostGate.getByText(/Broken Host/).first()).toBeVisible();
      await expect(visibleTestId(page, "workspace-cached-sessions-action")).toBeVisible();

      await visibleTestId(page, "menu-button").click();
      const hostsTrigger = visibleTestId(page, "sidebar-hosts-trigger");
      await expect(hostsTrigger).toBeVisible({ timeout: 15_000 });
      await hostsTrigger.click();
      await expect(visibleTestId(page, `sidebar-host-row-${getServerId()}`)).toBeVisible({
        timeout: 15_000,
      });
      await expect(visibleTestId(page, `sidebar-host-row-${secondaryHost.serverId}`)).toBeVisible();
    } finally {
      await secondaryHost.close();
      await Promise.allSettled([
        Promise.race([
          firstWorkspace.cleanup(),
          new Promise((resolve) => setTimeout(resolve, 1_500)),
        ]),
        Promise.race([
          secondWorkspace.cleanup(),
          new Promise((resolve) => setTimeout(resolve, 1_500)),
        ]),
      ]);
    }
  });

  test("agent route waiting for an offline host keeps the mobile shell and cached sessions", async ({
    page,
  }) => {
    const offlineServerId = "mobile-fault-agent-host";

    await page.setViewportSize({ width: 390, height: 844 });
    await gotoAppShell(page);
    await addOfflineHostAndReload(page, {
      serverId: offlineServerId,
      label: "Agent Fault Host",
    });
    await gotoPreservingHosts(page, buildHostAgentDetailRoute(offlineServerId, "missing-agent"));
    await expectAppRoute(page, buildHostAgentDetailRoute(offlineServerId, "missing-agent"));

    await expect(visibleTestId(page, "agent-route-waiting-for-host")).toBeVisible({
      timeout: 30_000,
    });
    await expectMobileShellVisible(page);
    await expect(
      page
        .getByText(/Agent Fault Host/)
        .filter({ visible: true })
        .first(),
    ).toBeVisible();
    const cachedSessionsAction = visibleTestId(page, "agent-cached-sessions-action");
    await expect(cachedSessionsAction).toBeVisible();
    await cachedSessionsAction.click();

    await expectAppRoute(page, "/sessions");
    await expectMobileShellVisible(page);
    await expect(
      visibleTestId(page, "sessions-cached-empty")
        .or(visibleTestId(page, "sessions-cached-list"))
        .or(visibleTestId(page, "sessions-empty"))
        .first(),
    ).toBeVisible({ timeout: 30_000 });
  });
});
