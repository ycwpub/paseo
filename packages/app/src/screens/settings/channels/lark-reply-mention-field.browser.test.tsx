import React, { useCallback, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { page } from "vitest/browser";
import { afterEach, expect, test, vi } from "vitest";
import { LarkReplyMentionField } from "./lark-reply-mention-field";
import { createSubstituteModeFormState } from "./lark-substitute-mode-form-model";
import { formFromProcessor } from "./lark-group-message-processor-form-model";

vi.mock("@/plugins/text-assist", () => ({ HostTextAssistControl: () => null }));

let root: Root | undefined;
let container: HTMLDivElement | undefined;
function mount(
  kind: "bot" | "substitute" | "group",
  supported = true,
  saved?: boolean,
  saving = false,
) {
  let defaultValue = true;
  if (kind === "substitute")
    defaultValue = createSubstituteModeFormState(null, []).replyMentionSender;
  if (kind === "group") defaultValue = formFromProcessor(null, []).replyMentionSender;
  function Editor() {
    const [checked, setChecked] = useState(saved ?? defaultValue);
    const toggle = useCallback(() => setChecked((value) => !value), []);
    return (
      <LarkReplyMentionField
        checked={checked}
        onToggle={toggle}
        supported={supported}
        isSaving={saving}
        bot={kind === "bot"}
      />
    );
  }
  container = document.createElement("div");
  container.setAttribute("data-testid", "reply-mention-preview");
  Object.assign(container.style, { width: "350px", padding: "16px", background: "white" });
  document.body.append(container);
  root = createRoot(container);
  flushSync(() => root!.render(<Editor />));
}
afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
});

test.each(["bot", "substitute", "group"] as const)(
  "%s defaults checked, turns off and back on",
  async (kind) => {
    mount(kind);
    const toggle = page.getByRole(kind === "bot" ? "switch" : "checkbox", {
      name: "回答时 @ 消息发送方",
      exact: true,
    });
    await expect.element(toggle).toHaveAttribute("aria-checked", "true");
    await toggle.click();
    await expect.element(toggle).toHaveAttribute("aria-checked", "false");
    await page
      .getByTestId("reply-mention-preview")
      .screenshot({ path: `/Users/bytedance/paseo/lark-reply-mention-${kind}-20261212.png` });
    await toggle.click();
    await expect.element(toggle).toHaveAttribute("aria-checked", "true");
  },
);

test.each(["bot", "substitute", "group"] as const)(
  "%s disables editing on old hosts",
  async (kind) => {
    mount(kind, false);
    await expect.element(page.getByText("请更新主机端以设置回答时 @ 消息发送方。")).toBeVisible();
    await expect
      .element(
        page.getByRole(kind === "bot" ? "switch" : "checkbox", {
          name: "回答时 @ 消息发送方",
          exact: true,
        }),
      )
      .toHaveAttribute("aria-disabled", "true");
  },
);

test.each(["bot", "substitute", "group"] as const)(
  "%s keeps saved unchecked while saving",
  async (kind) => {
    mount(kind, true, false, true);
    const toggle = page.getByRole(kind === "bot" ? "switch" : "checkbox", {
      name: "回答时 @ 消息发送方",
      exact: true,
    });
    await expect.element(toggle).toHaveAttribute("aria-checked", "false");
    await expect.element(toggle).toHaveAttribute("aria-disabled", "true");
  },
);
