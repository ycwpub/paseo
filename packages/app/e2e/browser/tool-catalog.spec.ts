import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { getServerId } from "../support/helpers/server-id";
import { buildSettingsHostSectionRoute } from "@/utils/host-feature-routes";

test("shows the real Host tool catalog and refreshes custom registrations", async ({ page }) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const home = process.env.E2E_PASEO_HOME;
  if (!home) throw new Error("Isolated daemon home missing");
  const configPath = path.join(home, "tools.json");
  await writeFile(
    configPath,
    JSON.stringify({
      tools: [
        {
          id: "print-summary",
          name: "打印汇总",
          description: "统计当前目录",
          command: ["python3", "/tmp/summary.py"],
          requirements: ["Python 3"],
        },
      ],
    }),
  );
  await page.goto(buildSettingsHostSectionRoute(getServerId(), "tools"));
  await expect(page.getByText("pull-master", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("打印汇总", { exact: true })).toBeVisible();
  const search = page.getByPlaceholder("搜索名称、说明或命令");
  await search.fill("print-summary");
  await expect(page.getByText("打印汇总", { exact: true })).toBeVisible();
  await expect(page.getByText("pull-master", { exact: true })).toHaveCount(0);
  await search.fill("missing-tool");
  await expect(page.getByText("没有符合搜索和来源筛选的工具。")).toBeVisible();
  await search.fill("");
  await page.getByRole("button", { name: "自定义", exact: true }).click();
  await expect(page.getByText("打印汇总", { exact: true })).toBeVisible();
  await expect(page.getByText("pull-master", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "复制 打印汇总 的调用命令", exact: true }).click();
  await expect(page.getByText("已复制", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "paseo tool print-summary",
  );
  await page.getByRole("button", { name: "全部", exact: true }).click();
  await writeFile(configPath, "{");
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await expect(page.getByText("自定义工具配置错误", { exact: true })).toBeVisible();
  await expect(page.getByText("pull-master", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("打印汇总", { exact: true })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByText("pull-master", { exact: true }).first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await writeFile(configPath, '{"tools":[]}');
});
