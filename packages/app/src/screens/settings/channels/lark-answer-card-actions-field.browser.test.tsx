import React, { useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { page } from "vitest/browser";
import { afterEach, expect, test, vi } from "vitest";
import { resolveLarkAnswerCardActions } from "@getpaseo/protocol/channel/lark/answer-card-actions";
import { LarkAnswerCardActionsField } from "./lark-answer-card-actions-field";
vi.mock("@/plugins/text-assist", () => ({ HostTextAssistControl: () => null }));
let root: Root;
let container: HTMLDivElement;
function mount(supported = true, disabled = false) {
  function Editor() {
    const [actions, setActions] = useState(resolveLarkAnswerCardActions());
    return (
      <>
        <LarkAnswerCardActionsField
          value={actions}
          onChange={setActions}
          supported={supported}
          disabled={disabled}
        />
        <pre data-testid="actions">{JSON.stringify(actions)}</pre>
      </>
    );
  }
  container = document.createElement("div");
  Object.assign(container.style, { width: "700px", padding: "16px" });
  document.body.append(container);
  root = createRoot(container);
  flushSync(() => root.render(<Editor />));
}
afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
});
test("edits names and links, reorders, deletes and restores defaults", async () => {
  await page.viewport(760, 1100);
  mount();
  await page.getByRole("textbox", { name: "按钮 1 名称", exact: true }).fill("已解决");
  await page.getByRole("button", { name: "恢复默认", exact: true }).click();
  await expect
    .element(page.getByRole("textbox", { name: "按钮 1 名称", exact: true }))
    .toHaveValue("满意");
  await page.getByRole("button", { name: "添加外部链接", exact: true }).click();
  await page.getByRole("textbox", { name: "按钮 4 名称", exact: true }).fill("查看文档");
  await page
    .getByRole("textbox", { name: "按钮 4 链接", exact: true })
    .fill("https://example.com/docs");
  await page.getByRole("button", { name: "上移按钮 4", exact: true }).click();
  await expect
    .element(page.getByRole("textbox", { name: "按钮 3 名称", exact: true }))
    .toHaveValue("查看文档");
  await expect.element(page.getByTestId("actions")).toHaveTextContent("https://example.com/docs");
  await page.screenshot({
    path: "/Users/bytedance/.cache/paseo-bot-answer-buttons-20261216/editor-custom.png",
  });
  await page.screenshot({
    path: "/Users/bytedance/.cache/paseo-bot-answer-buttons-20261216/editor-custom.png",
  });
  await page.getByRole("button", { name: "删除按钮 4", exact: true }).click();
  await page.getByRole("button", { name: "清空按钮", exact: true }).click();
  await expect
    .element(page.getByText("未配置按钮，将使用普通消息回答。", { exact: true }))
    .toBeVisible();
  await page.getByRole("button", { name: "恢复默认", exact: true }).click();
  await expect
    .element(page.getByRole("textbox", { name: "按钮 1 名称", exact: true }))
    .toHaveValue("满意");
  await page.screenshot({
    path: "/Users/bytedance/.cache/paseo-bot-answer-buttons-20261216/editor.png",
  });
});
test.each([
  [false, false],
  [true, true],
])("disables editing for capability=%s saving=%s", async (supported, disabled) => {
  mount(supported, disabled);
  await expect
    .element(page.getByRole("button", { name: "添加外部链接", exact: true }))
    .toHaveAttribute("aria-disabled", "true");
  if (!supported)
    await expect
      .element(page.getByText("请更新主机端后自定义回答按钮。", { exact: true }))
      .toBeVisible();
});
