import React, { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { page } from "vitest/browser";
import { afterEach, expect, test } from "vitest";
import { LarkReplyModeField } from "@/screens/settings/channels/lark-reply-mode-field";

let root: Root | undefined;
let container: HTMLDivElement | undefined;
function mount(supported = true, disabled = false) {
  function Editor() {
    const [value, setValue] = useState<"thread" | "direct">("thread");
    return (
      <LarkReplyModeField
        value={value}
        onChange={setValue}
        supported={supported}
        disabled={disabled}
      />
    );
  }
  container = document.createElement("div");
  Object.assign(container.style, { width: "350px", padding: "16px", background: "#fff" });
  document.body.append(container);
  root = createRoot(container);
  flushSync(() => root?.render(<Editor />));
}
afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
});

test("reply buttons default to topic, switch both ways and show source-topic restriction on narrow screens", async () => {
  mount();
  const thread = page.getByRole("button", { name: "话题回复", exact: true });
  const direct = page.getByRole("button", { name: "直接回复", exact: true });
  await expect.element(thread).toHaveAttribute("aria-selected", "true");
  await direct.click();
  await expect.element(direct).toHaveAttribute("aria-selected", "true");
  await expect.element(thread).toHaveAttribute("aria-selected", "false");
  await thread.click();
  await expect.element(thread).toHaveAttribute("aria-selected", "true");
  await expect.element(page.getByText(/原消息已在话题内时/)).toBeVisible();
  await page.screenshot({ path: "/private/tmp/paseo-lark-reply-mode-browser.png" });
});
test.each([
  { supported: false, disabled: false },
  { supported: true, disabled: true },
])(
  "unsupported hosts and saving disable both reply buttons: %j",
  async ({ supported, disabled }) => {
    mount(supported, disabled);
    await expect
      .element(page.getByRole("button", { name: "直接回复", exact: true }))
      .toBeDisabled();
    await expect
      .element(page.getByRole("button", { name: "话题回复", exact: true }))
      .toBeDisabled();
  },
);
