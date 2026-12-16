import React, { useState } from "react";
import { cleanup, render } from "@testing-library/react";
import { page } from "vitest/browser";
import { afterEach, expect, test } from "vitest";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { LarkReplyMode } from "@getpaseo/protocol/channel/lark/reply-mode";
import { LarkReplyModeField } from "@/screens/settings/channels/lark-reply-mode-field";

let container: HTMLDivElement | undefined;
function mount(supported = true, disabled = false) {
  function Editor() {
    const [value, setValue] = useState<LarkReplyMode>("thread");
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
  render(
    <SafeAreaProvider>
      <Editor />
    </SafeAreaProvider>,
    { container },
  );
}
afterEach(() => {
  cleanup();
  container?.remove();
});

test("reply dropdown switches all three modes and shows source-topic restriction on narrow screens", async () => {
  await page.viewport(390, 844);
  mount();
  await page.getByRole("button", { name: "回复方式 (话题回复)", exact: true }).click();
  await page.getByRole("button", { name: "直接回复", exact: true }).click();
  await page.getByRole("button", { name: "回复方式 (直接回复)", exact: true }).click();
  await page.getByRole("button", { name: "引用回复", exact: true }).click();
  await page.getByRole("button", { name: "回复方式 (引用回复)", exact: true }).click();
  await page.getByRole("button", { name: "话题回复", exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: "回复方式 (话题回复)", exact: true }))
    .toBeVisible();
  await expect.element(page.getByText(/原消息已在话题内时/)).toBeVisible();
  await page.screenshot({ path: "/private/tmp/paseo-lark-reply-mode-browser.png" });
});
test.each([
  { supported: false, disabled: false },
  { supported: true, disabled: true },
])(
  "unsupported hosts and saving disable the reply dropdown: %j",
  async ({ supported, disabled }) => {
    mount(supported, disabled);
    await expect
      .element(page.getByRole("button", { name: "回复方式 (话题回复)", exact: true }))
      .toBeDisabled();
  },
);
