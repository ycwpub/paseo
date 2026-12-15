import React, { useCallback, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { page } from "vitest/browser";
import { afterEach, expect, test, vi } from "vitest";
import { LarkProgressMessagesToggle } from "@/screens/settings/channels/lark-progress-messages-toggle";

let root: Root | undefined;
let container: HTMLDivElement | undefined;
const changed = vi.fn();
function mount(supported = true, initial = false, disabled = false) {
  function Editor() {
    const [enabled, setEnabled] = useState(initial);
    const onChange = useCallback((value: boolean) => {
      setEnabled(value);
      changed(value);
    }, []);
    return (
      <LarkProgressMessagesToggle
        enabled={enabled}
        supported={supported}
        disabled={disabled}
        onChange={onChange}
      />
    );
  }
  container = document.createElement("div");
  container.style.width = "350px";
  document.body.append(container);
  root = createRoot(container);
  flushSync(() => root?.render(<Editor />));
}
afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
  changed.mockClear();
});
test("defaults off and toggles both ways on a narrow screen with clear final-answer behavior", async () => {
  mount();
  const toggle = page.getByRole("switch", { name: "发送过程/思考信息" });
  await expect.element(toggle).toHaveAttribute("aria-checked", "false");
  await expect.element(page.getByText(/关闭时仅发送最终结果/)).toBeVisible();
  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-checked", "true");
  expect(changed).toHaveBeenLastCalledWith(true);
  await toggle.screenshot({
    path: "/Users/bytedance/paseo/lark-progress-messages-toggle-20261215.png",
  });
  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-checked", "false");
  expect(changed).toHaveBeenLastCalledWith(false);
});
test("unsupported hosts disable editing and explain the required upgrade", async () => {
  mount(false);
  await expect
    .element(page.getByRole("switch", { name: "发送过程/思考信息" }))
    .toHaveAttribute("aria-disabled", "true");
  await expect.element(page.getByText("请更新主机端以设置过程信息发送。")).toBeVisible();
  expect(changed).not.toHaveBeenCalled();
});
test("restores the saved preference and disables editing while saving", async () => {
  mount(true, true, true);
  const toggle = page.getByRole("switch", { name: "发送过程/思考信息" });
  await expect.element(toggle).toHaveAttribute("aria-checked", "true");
  await expect.element(toggle).toHaveAttribute("aria-disabled", "true");
});
