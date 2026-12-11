import React, { useCallback, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { page } from "vitest/browser";
import { afterEach, expect, test, vi } from "vitest";
import { LarkBotAnswerEvaluationToggle } from "@/screens/settings/channels/lark-bot-answer-evaluation-toggle";
import { AutoArchiveFields } from "@/projects/config/auto-archive-fields";
import type { AutoArchiveDraft } from "@/projects/config/project-auto-archive";

function mountRetention() {
  function Editor() {
    const [value, setValue] = useState<AutoArchiveDraft>({ enabled: false, days: "1" });
    return (
      <AutoArchiveFields value={value} onChange={setValue} taskPolicy policyOwner="本机器人" />
    );
  }
  container = document.createElement("div");
  container.setAttribute("data-testid", "bot-retention-preview");
  Object.assign(container.style, { width: "350px", padding: "16px", background: "#fff" });
  document.body.append(container);
  root = createRoot(container);
  flushSync(() => root?.render(<Editor />));
}

test("bot retention mutually excludes archive and delete and preserves days when disabled", async () => {
  mountRetention();
  const archive = page.getByRole("checkbox", { name: "自动归档", exact: true });
  const remove = page.getByRole("checkbox", { name: "自动删除", exact: true });
  const days = page.getByRole("textbox", { name: "归档 / 删除时间（天）" });
  await expect.element(days).toHaveValue("1");
  await expect.element(archive).toHaveAttribute("aria-checked", "false");
  await archive.click();
  await expect.element(archive).toHaveAttribute("aria-checked", "true");
  await days.fill("0");
  await remove.click();
  await expect.element(archive).toHaveAttribute("aria-checked", "false");
  await expect.element(remove).toHaveAttribute("aria-checked", "true");
  await expect.element(days).toHaveValue("0");
  await page
    .getByTestId("bot-retention-preview")
    .screenshot({ path: "/Users/bytedance/paseo/lark-bot-retention-20261211.png" });
  await remove.click();
  await expect.element(remove).toHaveAttribute("aria-checked", "false");
  await expect.element(days).toHaveValue("0");
  await expect.element(page.getByText(/本机器人/)).toBeVisible();
});

test("bot retention displays validation for negative and fractional days", async () => {
  mountRetention();
  const days = page.getByRole("textbox", { name: "归档 / 删除时间（天）" });
  await days.fill("-1");
  await expect.element(page.getByText("归档 / 删除时间必须是非负整数")).toBeVisible();
  await days.fill("0.5");
  await expect.element(page.getByText("归档 / 删除时间必须是非负整数")).toBeVisible();
  await days.fill("3");
  await expect.element(page.getByText("归档 / 删除时间必须是非负整数")).not.toBeInTheDocument();
});

let root: Root | undefined;
let container: HTMLDivElement | undefined;
const changed = vi.fn();

function mount(supported = true, initialValue = false, disabled = false) {
  function Editor() {
    const [enabled, setEnabled] = useState(initialValue);
    const onChange = useCallback((value: boolean) => {
      setEnabled(value);
      changed(value);
    }, []);
    return (
      <LarkBotAnswerEvaluationToggle
        enabled={enabled}
        supported={supported}
        disabled={disabled}
        onChange={onChange}
      />
    );
  }
  container = document.createElement("div");
  container.setAttribute("data-testid", "bot-evaluation-preview");
  Object.assign(container.style, { width: "350px", padding: "16px", background: "#fff" });
  document.body.append(container);
  root = createRoot(container);
  flushSync(() => root?.render(<Editor />));
}

afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
  changed.mockClear();
});

test("default-off bot switch toggles on and off with scope hint visible on narrow screens", async () => {
  mount();
  const toggle = page.getByRole("switch", { name: "发送评价按钮" });
  await expect.element(toggle).toHaveAttribute("aria-checked", "false");
  await expect.element(page.getByText(/仅控制直接 @ 机器人的回答/)).toBeVisible();
  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-checked", "true");
  expect(changed).toHaveBeenLastCalledWith(true);
  await page
    .getByTestId("bot-evaluation-preview")
    .screenshot({ path: "/Users/bytedance/paseo/lark-bot-evaluation-toggle-20261211.png" });
  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-checked", "false");
  expect(changed).toHaveBeenLastCalledWith(false);
});

test("unsupported host shows an upgrade hint and disables the switch", async () => {
  mount(false);
  await expect.element(page.getByText("请更新主机端以设置机器人回答评价。")).toBeVisible();
  await expect
    .element(page.getByRole("switch", { name: "发送评价按钮" }))
    .toHaveAttribute("aria-disabled", "true");
  expect(changed).not.toHaveBeenCalled();
});

test("saved enabled bot preference remains enabled while saving disables editing", async () => {
  mount(true, true, true);
  const toggle = page.getByRole("switch", { name: "发送评价按钮" });
  await expect.element(toggle).toHaveAttribute("aria-checked", "true");
  await expect.element(toggle).toHaveAttribute("aria-disabled", "true");
});
