import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { connectSeedClient } from "../support/helpers/seed-client";
import {
  projectEquivalenceViewKey,
  projectPlacementViewKey,
} from "../support/helpers/project-view-key";
import { getServerId } from "../support/helpers/server-id";
import { buildSessionsRoute } from "@/utils/host-routes";

async function openProjectMenu(page: Page, viewKey: string) {
  const row = page.getByTestId(`sidebar-project-row-${viewKey}`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.hover();
  await page.getByTestId(`sidebar-project-kebab-${viewKey}`).click();
}

async function acceptConfirmation(page: Page, action: () => Promise<void>, text?: string) {
  const pending = Promise.race([
    page.waitForEvent("dialog", { timeout: 10_000 }),
    page
      .getByTestId("app-toast-message")
      .waitFor({ state: "visible", timeout: 10_000 })
      .then(async () => {
        throw new Error(
          `Project action failed: ${await page.getByTestId("app-toast-message").textContent()}`,
        );
      }),
  ]);
  const click = action();
  const dialog = await pending;
  if (text) expect(dialog.message()).toContain(text);
  await dialog.accept();
  await click;
}

test("empty project archives from sidebar, survives reload in history, restores, and deletes permanently after confirmation", async ({
  page,
}, testInfo) => {
  const home = process.env.E2E_PASEO_HOME;
  if (!home) throw new Error("Isolated daemon home missing");
  const external = await mkdtemp(path.join(os.tmpdir(), "project-ui-lifecycle-"));
  const client = await connectSeedClient();
  let projectId: string | undefined;
  try {
    await writeFile(path.join(external, "external.txt"), "keep external project");
    const created = await client.addProject(external);
    if (!created.project) throw new Error(created.error ?? "Project creation failed");
    projectId = created.project.projectId;
    const viewKey = created.project.projectKey
      ? projectEquivalenceViewKey(created.project.projectKey)
      : projectPlacementViewKey(getServerId(), projectId);
    const historyKey = `${getServerId()}:${projectId}`;
    const managed = path.join(home, "projects", projectId);
    await mkdir(managed, { recursive: true });
    await writeFile(path.join(managed, "managed.txt"), "keep through archive");
    expect(
      (await client.listProjects()).projects.some((project) => project.projectId === projectId),
    ).toBe(true);
    await gotoAppShell(page);
    await openProjectMenu(page, viewKey);
    const archive = page.getByTestId(`sidebar-project-menu-archive-${viewKey}`);
    const deletion = page.getByTestId(`sidebar-project-menu-delete-${viewKey}`);
    await expect(archive).toBeVisible();
    await expect(deletion).toBeVisible();
    await testInfo.attach("project-actions", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
    await acceptConfirmation(page, () => archive.click());
    await expect(page.getByTestId(`sidebar-project-row-${viewKey}`)).toHaveCount(0);
    expect(await readFile(path.join(managed, "managed.txt"), "utf8")).toBe("keep through archive");

    await page.goto(buildSessionsRoute());
    const historyRow = page.getByTestId(`history-project-row-${historyKey}`);
    await expect(historyRow).toBeVisible({ timeout: 30_000 });
    await expect(historyRow).toContainText(path.basename(external));
    await page.reload();
    await expect(historyRow).toBeVisible({ timeout: 30_000 });
    await page.getByTestId(`history-project-view-${historyKey}`).click();
    await expect(historyRow).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    const restore = page.getByTestId(`history-project-restore-${historyKey}`);
    await expect(restore).toBeVisible();
    await testInfo.attach("compact-project-history", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await acceptConfirmation(page, () => restore.click());
    await expect(historyRow).toHaveCount(0);
    await expect(page.getByTestId(`sidebar-project-row-${viewKey}`)).toBeVisible({
      timeout: 30_000,
    });

    await openProjectMenu(page, viewKey);
    const cancelPending = page.waitForEvent("dialog");
    const cancelClick = deletion.click();
    const cancelDialog = await cancelPending;
    expect(cancelDialog.message()).toContain(`~/.paseo/projects/${projectId}`);
    expect(cancelDialog.message()).toContain("无法恢复");
    await cancelDialog.dismiss();
    await cancelClick;
    expect(existsSync(managed)).toBe(true);
    await expect(page.getByTestId(`sidebar-project-row-${viewKey}`)).toBeVisible();

    await openProjectMenu(page, viewKey);
    await acceptConfirmation(page, () => deletion.click(), "无法恢复");
    await expect(page.getByTestId(`sidebar-project-row-${viewKey}`)).toHaveCount(0);
    await expect.poll(() => existsSync(managed)).toBe(false);
    expect(await readFile(path.join(external, "external.txt"), "utf8")).toBe(
      "keep external project",
    );
    expect(
      (await client.listProjects()).projects.some((project) => project.projectId === projectId),
    ).toBe(false);
    await page.goto(buildSessionsRoute());
    await expect(historyRow).toHaveCount(0);
    await testInfo.attach("history-after-delete", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  } finally {
    if (projectId) await client.removeProject(projectId).catch(() => undefined);
    await client.close();
    await rm(external, { recursive: true, force: true });
  }
});
