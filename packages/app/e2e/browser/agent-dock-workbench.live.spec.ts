import { readFile } from "node:fs/promises";
import path from "node:path";
import { test, expect } from "@playwright/test";
import { buildSeededHost } from "../support/helpers/daemon-registry";

test("real workbench navigation, board persistence, and global companion overlay", async ({
  page,
}, testInfo) => {
  const root = path.resolve(__dirname, "../../../..");
  const sandbox = JSON.parse(
    await readFile(path.join(root, ".dev/agent-dock-sandbox/sandbox.json"), "utf8"),
  );
  const origin = `http://127.0.0.1:${sandbox.port}`;
  expect(process.env.PASEO_WORKBENCH_URL).toBe(origin);
  expect(sandbox.port).not.toBe(6767);
  const serverId = (await readFile(path.join(sandbox.home, "server-id"), "utf8")).trim();
  const host = buildSeededHost({
    serverId,
    endpoint: `127.0.0.1:${sandbox.port}`,
    nowIso: new Date().toISOString(),
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const diagnostics: string[] = [];
  page.on("console", (message) => diagnostics.push(`${message.type()}: ${message.text()}`));
  page.on("websocket", (socket) => {
    diagnostics.push(`websocket: ${socket.url()}`);
    socket.on("socketerror", (error) => diagnostics.push(`socketerror: ${error}`));
  });
  await page.route(/:(6767|6768)\b/, (route) => route.abort());
  await page.routeWebSocket(/:(6767|6768)\b/, (ws) =>
    ws.close({ code: 1008, reason: "Use the isolated sandbox" }),
  );
  await page.addInitScript(
    ({ host: seededHost }) => {
      if (!localStorage.getItem("@paseo:daemon-registry"))
        localStorage.setItem("@paseo:daemon-registry", JSON.stringify([seededHost]));
      localStorage.setItem(
        "@paseo:onboarding",
        JSON.stringify({ completedAt: new Date(0).toISOString() }),
      );
      localStorage.setItem("@paseo:app-settings", JSON.stringify({ chatDisplay: "full" }));
    },
    { host },
  );
  await page.goto("/");
  // Exercise the normal first-use consent gate; never seed execution bypass.
  const approval = page.getByTestId("plugin-execution-approval");
  await expect(approval).toBeVisible();
  await expect(approval.getByTestId("plugin-execution-approval-plugin")).toContainText(
    "agent-dock-workbench",
  );
  await approval.getByTestId("plugin-execution-approval-allow").click();
  await expect(approval).toBeHidden();
  await expect(page.getByRole("button", { name: "协作工作台", exact: true })).toBeVisible();
  const companion = page
    .getByTestId("pet-float")
    .getByRole("button", { name: /^与伙伴 .+ 对话$/ });
  await expect(companion).toBeVisible();
  await page.getByRole("button", { name: "协作工作台", exact: true }).click();
  const sections = [
    ["主会话与督办", "宠物素材"],
    ["看板", "任务看板"],
    ["消息 Router", "消息源与路由"],
    ["通知", "通知规则与通道"],
    ["重启恢复", "断点恢复审计"],
    ["文本、主题与导出", "创作与轨迹"],
    ["飞书渠道", "Lark Channels"],
    ["运行工具", "最近轮次 · TTFT / TPS"],
  ];
  for (const [tab, content] of sections) {
    await page.getByRole("tab", { name: tab, exact: true }).click();
    await expect(page.getByText(content, { exact: true }).filter({ visible: true })).toBeVisible();
    await expect(page.getByRole("tab", { name: tab, exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(companion).toBeVisible();
  }
  await page.getByRole("tab", { name: "看板", exact: true }).click();
  const boardName = `Browser acceptance ${Date.now()}`;
  await page.getByRole("textbox", { name: "看板名称", exact: true }).fill(boardName);
  await page.getByRole("button", { name: "新建看板", exact: true }).click();
  await expect(page.getByRole("button", { name: boardName, exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: boardName, exact: true })).toBeVisible();
  await page.getByRole("button", { name: boardName, exact: true }).click();
  await page.getByRole("button", { name: "删除看板", exact: true }).click();
  await page.getByRole("button", { name: "确认删除看板", exact: true }).click();
  await expect(page.getByRole("button", { name: boardName, exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "首页", exact: true }).click();
  await expect(companion).toBeVisible();
  await expect(page.getByRole("tab", { name: "看板", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "协作工作台", exact: true }).click();
  await expect(companion).toBeVisible();
  await testInfo.attach("workbench", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
  await testInfo.attach("page-errors", {
    body: JSON.stringify(errors),
    contentType: "application/json",
  });
  expect(errors).toEqual([]);
  await testInfo.attach("browser-diagnostics", {
    body: JSON.stringify({ errors, diagnostics }),
    contentType: "application/json",
  });
});
