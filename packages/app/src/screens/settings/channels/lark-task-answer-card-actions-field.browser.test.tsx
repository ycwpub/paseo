/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Test harness interaction callbacks. */
import { useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { page } from "vitest/browser";
import { afterEach, expect, test, vi } from "vitest";
import type { LarkAnswerCardAction } from "@getpaseo/protocol/channel/lark/answer-card-actions";
import { LarkTaskAnswerCardActionsField } from "./lark-task-answer-card-actions-field";
vi.mock("@/plugins/text-assist", () => ({ HostTextAssistControl: () => null }));
let root: Root;
let container: HTMLDivElement;
const bot = [
  { id: "docs", label: "机器人文档", type: "link" as const, url: "https://example.com/bot" },
];
function mount(supported = true) {
  function Editor() {
    const [actions, setActions] = useState<LarkAnswerCardAction[] | null>(null);
    const [personal, setPersonal] = useState(false);
    const [bash, setBash] = useState(false);
    const [revision, setRevision] = useState(0);
    const [saved, setSaved] = useState<LarkAnswerCardAction[] | null>(null);
    return (
      <>
        <LarkTaskAnswerCardActionsField
          key={revision}
          value={actions}
          onChange={setActions}
          botActions={bot}
          supported={supported}
          personal={personal}
          bash={bash}
          evaluationEnabled
        />
        <button type="button" onClick={() => setPersonal(!personal)}>
          切换身份
        </button>
        <button type="button" onClick={() => setBash(!bash)}>
          切换 AI/Bash
        </button>
        <button type="button" onClick={() => setSaved(structuredClone(actions))}>
          保存任务
        </button>
        <button
          type="button"
          onClick={() => {
            setActions(saved);
            setRevision(revision + 1);
          }}
        >
          重新打开
        </button>
        <pre data-testid="saved">{JSON.stringify(saved)}</pre>
      </>
    );
  }
  container = document.createElement("div");
  Object.assign(container.style, { maxWidth: "700px", padding: "16px" });
  document.body.append(container);
  root = createRoot(container);
  flushSync(() => root.render(<Editor />));
}
afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
});
test("customizes, preserves drafts, saves empty and restores inheritance at narrow width", async () => {
  await page.viewport(350, 1000);
  mount();
  await expect.element(page.getByText("沿用发送机器人：机器人文档", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "本任务自定义", exact: true }).click();
  await page.getByRole("textbox", { name: "按钮 1 名称", exact: true }).fill("任务文档");
  await page
    .getByRole("textbox", { name: "按钮 1 链接", exact: true })
    .fill("https://example.com/task");
  await page.getByRole("button", { name: "沿用发送机器人", exact: true }).click();
  await page.getByRole("button", { name: "本任务自定义", exact: true }).click();
  await expect
    .element(page.getByRole("textbox", { name: "按钮 1 名称", exact: true }))
    .toHaveValue("任务文档");
  for (const label of ["切换身份", "切换 AI/Bash"]) {
    await page.getByRole("button", { name: label, exact: true }).click();
    await expect
      .element(page.getByRole("button", { name: "清空按钮", exact: true }))
      .toHaveAttribute("aria-disabled", "true");
    await page.getByRole("button", { name: label, exact: true }).click();
  }
  await page.getByRole("button", { name: "保存任务", exact: true }).click();
  await page.getByRole("button", { name: "重新打开", exact: true }).click();
  await expect
    .element(page.getByRole("textbox", { name: "按钮 1 名称", exact: true }))
    .toHaveValue("任务文档");
  await page.getByRole("button", { name: "清空按钮", exact: true }).click();
  await page.getByRole("button", { name: "保存任务", exact: true }).click();
  await expect.element(page.getByTestId("saved")).toHaveTextContent("[]");
  await page.getByRole("button", { name: "重新打开", exact: true }).click();
  await expect
    .element(page.getByText("本任务独立配置：无按钮，使用普通消息", { exact: true }))
    .toBeVisible();
  await page.getByRole("button", { name: "恢复默认", exact: true }).click();
  await expect
    .element(page.getByRole("textbox", { name: "按钮 1 名称", exact: true }))
    .toHaveValue("满意");
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(350);
  await page.getByRole("button", { name: "沿用发送机器人", exact: true }).click();
  await page.getByRole("button", { name: "保存任务", exact: true }).click();
  await expect.element(page.getByTestId("saved")).toHaveTextContent("null");
});
test("old hosts disable task customization", async () => {
  mount(false);
  await expect
    .element(page.getByRole("button", { name: "本任务自定义", exact: true }))
    .toHaveAttribute("aria-disabled", "true");
});
