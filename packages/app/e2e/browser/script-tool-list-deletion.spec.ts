import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { CustomCliToolsConfigSchema } from "@getpaseo/protocol/tools/cli-tool-catalog";
import { expect, test } from "../support/fixtures";
import { getServerId } from "../support/helpers/server-id";
import { buildSettingsHostSectionRoute } from "@/utils/host-feature-routes";

test("deletes scripts from list rows with confirmation, conflict feedback and physical registry updates", async ({
  page,
}, testInfo) => {
  const home = process.env.E2E_PASEO_HOME;
  if (!home) throw new Error("Isolated daemon home missing");
  const configPath = path.join(home, "tools.json");
  const bash = {
    id: "list-delete-bash",
    name: "Bash 列表删除验收",
    description: "隔离验收工具",
    type: "bash",
    code: "printf '{}\\n'",
    inputSchema: { type: "object", properties: {} },
    outputSchema: { type: "object" },
  };
  const python = {
    ...bash,
    id: "list-delete-python",
    name: "Python 列表删除验收",
    type: "python",
    code: "print('{}')",
  };
  const legacy = {
    id: "list-delete-legacy",
    name: "旧注册只读验收",
    description: "隔离验收旧工具",
    command: ["python3", "-c", "print('{}')"],
    requirements: [],
  };
  const registry = { tools: [bash, python, legacy] };
  const readRegistry = async () =>
    CustomCliToolsConfigSchema.parse(JSON.parse(await readFile(configPath, "utf8")));
  await writeFile(configPath, JSON.stringify(registry));
  await page.goto(buildSettingsHostSectionRoute(getServerId(), "tools"));
  const bashRow = page.getByTestId(`cli-tool-${bash.id}`);
  const pythonRow = page.getByTestId(`cli-tool-${python.id}`);
  const pythonDelete = pythonRow.getByRole("button", { name: `删除工具 ${python.name}` });
  await expect(pythonDelete).toBeVisible();
  await expect(bashRow.getByRole("button", { name: `删除工具 ${bash.name}` })).toBeVisible();
  await expect(
    page.getByTestId(`cli-tool-${legacy.id}`).getByRole("button", { name: /删除|编辑/ }),
  ).toHaveCount(0);
  await expect(
    page.getByTestId("cli-tool-pull-master").getByRole("button", { name: /删除|编辑/ }),
  ).toHaveCount(0);
  await testInfo.attach("list-delete-buttons", {
    body: await page.screenshot(),
    contentType: "image/png",
  });

  await pythonRow.getByRole("button", { name: `编辑 ${python.name}` }).click();
  await expect(page.getByTestId("script-tool-code")).toHaveValue(python.code);
  await expect(page.getByRole("button", { name: /删除工具/ })).toHaveCount(0);
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(pythonDelete).toBeVisible();

  let dialogPromise = page.waitForEvent("dialog");
  let clickPromise = pythonDelete.click();
  let dialog = await dialogPromise;
  expect(dialog.message()).toContain(python.id);
  await dialog.dismiss();
  await clickPromise;
  await expect(pythonDelete).toBeEnabled();
  expect(await readRegistry()).toEqual(registry);

  dialogPromise = page.waitForEvent("dialog");
  clickPromise = pythonDelete.click();
  dialog = await dialogPromise;
  const changedPython = { ...python, code: "print({'changed': True})" };
  const changedRegistry = { tools: [bash, changedPython, legacy] };
  await writeFile(configPath, JSON.stringify(changedRegistry));
  await dialog.accept();
  await clickPromise;
  await expect(pythonRow.getByText("工具删除冲突，请刷新后重试。")).toBeVisible();
  expect(await readRegistry()).toEqual(changedRegistry);

  dialogPromise = page.waitForEvent("dialog");
  clickPromise = pythonDelete.click();
  dialog = await dialogPromise;
  await dialog.accept();
  await clickPromise;
  await expect(pythonRow).toHaveCount(0);
  expect(await readRegistry()).toEqual({ tools: [bash, legacy] });
  await expect(bashRow).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  const bashDelete = bashRow.getByRole("button", { name: `删除工具 ${bash.name}` });
  await expect(bashDelete).toBeVisible();
  dialogPromise = page.waitForEvent("dialog");
  clickPromise = bashDelete.click();
  dialog = await dialogPromise;
  await dialog.accept();
  await clickPromise;
  await expect(bashRow).toHaveCount(0);
  const finalRegistry = await readRegistry();
  expect(finalRegistry).toEqual({ tools: [legacy] });
  await testInfo.attach("registry-after-list-deletion", {
    body: JSON.stringify(finalRegistry, null, 2),
    contentType: "application/json",
  });
});
