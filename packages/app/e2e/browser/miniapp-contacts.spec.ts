import path from "node:path";
import type { MiniappContactInput, MiniappDirectory } from "@getpaseo/protocol/messages";
import { expect, test } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { openSettingsHost, openSettingsHostSection } from "../support/helpers/settings";
import { getServerId } from "../support/helpers/server-id";
import { connectDaemonClient } from "../support/helpers/daemon-client-loader";

interface ContactClient {
  connect(): Promise<void>;
  close(): Promise<void>;
  listMiniappContacts(): Promise<{ directory: MiniappDirectory | null; error: string | null }>;
  createMiniappContact(
    input: MiniappContactInput,
  ): Promise<{ directory: MiniappDirectory | null; error: string | null }>;
  updateMiniappContact(
    id: string,
    input: MiniappContactInput,
  ): Promise<{ directory: MiniappDirectory | null; error: string | null }>;
}

test("manages miniapp contacts, receives Host updates and supports narrow layouts", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const client = await connectDaemonClient<ContactClient>({ clientIdPrefix: "miniapp-browser" });
  try {
    const serverId = getServerId();
    await gotoAppShell(page);
    await openSettings(page);
    await openSettingsHost(page, serverId);
    await openSettingsHostSection(page, serverId, "channels");
    await expect(page.getByText("飞书联系人（0）", { exact: true })).toBeVisible();
    await expect(page.getByText("小程序联系人（0）", { exact: true })).toBeVisible();
    const entry = page.getByTestId("host-page-miniapp-contacts-open");
    await expect(entry).toBeEnabled();
    await entry.click();
    await expect(page.getByTestId("host-page-miniapp-contacts")).toBeVisible();
    await expect(page.getByTestId("host-page-lark-contacts-open")).toHaveCount(0);

    const name = page.getByTestId("host-page-miniapp-contact-name");
    const appId = page.getByTestId("host-page-miniapp-contact-app-id");
    const save = page.getByTestId("host-page-miniapp-contact-save");
    await save.click();
    await expect(page.getByText("请输入小程序名称", { exact: true })).toBeVisible();
    await name.fill(" 测试小程序 ");
    await appId.fill(" wx_browser_001 ");
    await save.click();
    await expect(page.getByText("已创建联系人", { exact: true })).toBeVisible();
    await expect(page.getByText("AppID：wx_browser_001", { exact: true })).toBeVisible();
    const created = (await client.listMiniappContacts()).directory!.contacts[0]!;
    await name.fill("重复记录");
    await appId.fill("wx_browser_001");
    await save.click();
    await expect(page.getByText("AppID 已存在：wx_browser_001", { exact: true })).toBeVisible();
    await expect(name).toHaveValue("重复记录");

    await page.getByTestId(`host-page-miniapp-contact-edit-${created.id}`).click();
    await name.fill("编辑后的小程序");
    await appId.fill("tt_browser_002");
    await save.click();
    await expect(page.getByText("已保存联系人", { exact: true })).toBeVisible();
    await expect(page.getByText("AppID：tt_browser_002", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "取消编辑", exact: true }).click();

    // Another real client changes this Host; the open page must update without a refresh.
    await client.updateMiniappContact(created.id, {
      name: "同步后的名称",
      appId: "tt_browser_002",
    });
    await expect(page.getByText("同步后的名称", { exact: true })).toBeVisible();
    for (let index = 0; index < 10; index++) {
      await client.createMiniappContact({ name: `分页小程序${index}`, appId: `wx_page_${index}` });
    }
    await expect(page.getByText("第 1 / 2 页", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "下一页", exact: true }).click();
    await expect(page.getByText("第 2 / 2 页", { exact: true })).toBeVisible();
    const search = page.getByTestId("host-page-miniapp-contacts-search");
    await search.fill("同步后的");
    await expect(page.getByText("同步后的名称", { exact: true })).toBeVisible();
    await expect(page.getByText("第 2 / 2 页", { exact: true })).toHaveCount(0);
    await search.fill("tt_browser_002");
    await expect(page.getByText("同步后的名称", { exact: true })).toBeVisible();

    await page.getByRole("checkbox", { name: "全选当前页小程序联系人", exact: true }).click();
    const deleteSelected = page.getByTestId("host-page-miniapp-contacts-delete-selected");
    page.once("dialog", (dialog) => dialog.dismiss());
    await deleteSelected.click();
    await expect(page.getByText("同步后的名称", { exact: true })).toBeVisible();
    page.once("dialog", (dialog) => dialog.accept());
    await deleteSelected.click();
    await expect(page.getByText("已删除 1 个联系人", { exact: true })).toBeVisible();
    expect((await client.listMiniappContacts()).directory!.contacts).toHaveLength(10);

    await search.fill("");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(name).toBeVisible();
    await expect(save).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    if (process.env.PASEO_CAPTURE_DIR) {
      await page.screenshot({
        path: path.join(process.env.PASEO_CAPTURE_DIR, "miniapp-contacts-mobile.png"),
        fullPage: true,
      });
    }
    await page.reload();
    await expect(page.getByText("小程序联系人（10）", { exact: true })).toBeVisible();
    await page.getByTestId("host-page-miniapp-contacts-open").click();
    await expect(page.getByText("AppID：wx_page_0", { exact: true })).toBeVisible();
  } finally {
    await client.close();
  }
});
