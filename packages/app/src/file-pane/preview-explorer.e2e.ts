import { writeFile } from "node:fs/promises";
import path from "node:path";
import { test, expect } from "../../e2e/support/fixtures";
import { seedMockAgentWorkspace, openAgentRoute } from "../../e2e/support/helpers/mock-agent";
import { openFileExplorer } from "../../e2e/support/helpers/file-explorer";

test("Explorer Open to Side HTML requires a scoped conversation choice and attaches only there", async ({
  page,
}) => {
  const workspace = await seedMockAgentWorkspace({
    repoPrefix: "preview-explorer-",
    title: "Preview target",
  });
  try {
    const other = await workspace.client.createAgent({
      provider: "mock",
      cwd: workspace.cwd,
      workspaceId: workspace.workspaceId,
      title: "Other preview chat",
      modeId: "load-test",
      model: "e2e-fast-stream",
    });
    const descriptor = (await workspace.client.fetchWorkspaces()).entries.find(
      (entry) => entry.id === workspace.workspaceId,
    )!;
    await writeFile(
      path.join(descriptor.projectRootPath, "preview.html"),
      '<button id="target" style="margin:80px">Preview action</button>',
    );
    await page.setViewportSize({ width: 1600, height: 1000 });
    await openAgentRoute(page, {
      workspaceId: workspace.workspaceId,
      agentId: workspace.agentId,
    });
    const composer = page
      .locator("textarea[data-composer-input]")
      .filter({ visible: true })
      .first();
    await expect(composer).toBeEditable({ timeout: 30_000 });
    await composer.fill("Keep this draft");
    await openFileExplorer(page);
    await expect(page.getByTestId("files-panel-directory-root-path")).toHaveText(
      descriptor.projectRootPath,
    );
    const entry = page
      .getByTestId("file-explorer-tree-scroll")
      .getByText("preview.html", { exact: true });
    await expect(entry).toBeVisible();
    await entry.click({ button: "right" });
    await page.getByTestId(/file-explorer-row-\d+-open-to-side$/).click();
    const feedback = page.getByTestId("html-selection-feedback").filter({ visible: true });
    await expect(feedback).toBeVisible();
    const picker = feedback.getByRole("combobox", { name: "反馈对话" });
    await expect(picker).toHaveValue("");
    await expect(picker.locator("option")).toHaveCount(3);
    await expect(feedback.getByRole("button", { name: "选择元素反馈" })).toBeDisabled();
    await picker.selectOption(`agent_${workspace.agentId}`);
    await expect(feedback.getByRole("button", { name: "选择元素反馈" })).toBeEnabled();
    await feedback.getByRole("button", { name: "选择元素反馈" }).click();
    await page
      .frameLocator('[data-testid="file-html-preview"]')
      .getByRole("button", { name: "Preview action" })
      .click();
    await feedback.getByLabel("元素反馈").fill("Make this blue");
    await feedback.getByRole("button", { name: "添加到当前对话" }).click();
    await expect(feedback.getByText("已添加到当前对话")).toBeVisible();
    await expect(page.getByTestId("composer-review-attachment-pill")).toContainText("button");
    await expect(composer).toHaveValue("Keep this draft");
    await page.getByTestId(`workspace-tab-agent_${other.id}`).click();
    await expect(
      page.getByTestId("composer-review-attachment-pill").filter({ visible: true }),
    ).toHaveCount(0);
    await expect(picker).toHaveValue(`agent_${workspace.agentId}`);
    await page.getByTestId(`workspace-tab-agent_${workspace.agentId}`).click();
    await expect(
      page.getByTestId("composer-review-attachment-pill").filter({ visible: true }),
    ).toContainText("button");
    await expect(composer).toHaveValue("Keep this draft");
  } finally {
    await workspace.cleanup();
  }
});
