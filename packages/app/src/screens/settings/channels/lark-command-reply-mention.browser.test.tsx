import React, { useCallback, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { page } from "vitest/browser";
import { afterEach, expect, test, vi } from "vitest";
import { LarkReplyMentionField } from "./lark-reply-mention-field";
import { LarkCommandReplySignatureField } from "./lark-command-reply-signature-field";
import { buildLarkCommandInput, openLarkCommandForm } from "./lark-command-form";

vi.mock("@/plugins/text-assist", () => ({ HostTextAssistControl: () => null }));
let root: Root | undefined;
let container: HTMLDivElement | undefined;
afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
});

test("saving disables the reply checkbox without changing the saved opt-out", async () => {
  const toggle = vi.fn();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  flushSync(() =>
    root!.render(<LarkReplyMentionField checked={false} onToggle={toggle} supported isSaving />),
  );
  const checkbox = page.getByRole("checkbox", { name: "回答时 @ 消息发送方", exact: true });
  await expect.element(checkbox).toHaveAttribute("aria-checked", "false");
  await expect.element(checkbox).toHaveAttribute("aria-disabled", "true");
  expect(toggle).not.toHaveBeenCalled();
});

test.each([
  ["bot-inherit", 350],
  ["bot-inherit", 720],
  ["bot-custom", 350],
  ["bot-custom", 720],
  ["user", 350],
  ["user", 720],
] as const)("%s checkbox works at width %s and preserves opt-out", async (kind, width) => {
  const target = {
    kind: "workspace" as const,
    cwd: "/project",
    projectId: "project",
    workspaceId: null,
  };
  const bots = [{ id: "bot", target, replyMentionSender: false }];
  const model = openLarkCommandForm({
    config: null,
    botId: "bot",
    bots,
    identity:
      kind === "user" ? { type: "user", accountId: "account" } : { type: "bot", botId: "bot" },
  });
  if (kind === "bot-custom") model.setTargetMode("custom");
  model.setField("name", "日报");
  model.setField("command", "/report");
  if (kind === "user") model.setProject("/project", { label: "项目" }, "project");
  function Editor() {
    const { form } = useSyncExternalStore(model.subscribe, model.getState, model.getState);
    const toggle = useCallback(
      () =>
        model.setField("replyMentionSender", model.getState().form.replyMentionSender === false),
      [],
    );
    const signature = useCallback((value: string) => model.setField("replySignature", value), []);
    return (
      <>
        <LarkReplyMentionField
          checked={form.replyMentionSender !== false}
          onToggle={toggle}
          supported
          isSaving={false}
        />
        <LarkCommandReplySignatureField
          value={form.replySignature}
          onChange={signature}
          disabled={false}
        />
      </>
    );
  }
  container = document.createElement("div");
  container.setAttribute("data-testid", "command-mention-preview");
  Object.assign(container.style, {
    width: `${width}px`,
    padding: "16px",
    background: "white",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "12px",
  });
  document.body.append(container);
  root = createRoot(container);
  flushSync(() => root!.render(<Editor />));
  const checkbox = page.getByRole("checkbox", { name: "回答时 @ 消息发送方", exact: true });
  await expect.element(checkbox).toHaveAttribute("aria-checked", "true");
  const signature = page.getByRole("textbox", { name: "回答提示", exact: true });
  await expect.element(signature).toHaveValue("【机器人代答】");
  await page.getByTestId("command-mention-preview").screenshot({
    path: `/Users/bytedance/paseo/lark-command-reply-signature-${kind}-${width}-20261215.png`,
  });
  await signature.fill("【值班助手】");
  await expect.element(signature).toHaveValue("【值班助手】");
  await checkbox.click();
  await expect.element(checkbox).toHaveAttribute("aria-checked", "false");
  const saved = buildLarkCommandInput(model.getState().form, "project");
  expect(saved.replyMentionSender).toBe(false);
  expect(saved.replySignature).toBe("【值班助手】");
  const reopened = openLarkCommandForm({
    config: { ...saved, id: "saved", createdAt: "now", updatedAt: "now" },
    botId: "bot",
    bots,
  });
  expect(reopened.getState().form.replyMentionSender).toBe(false);
  expect(reopened.getState().form.replySignature).toBe("【值班助手】");
  await signature.fill("");
  expect(buildLarkCommandInput(model.getState().form, "project").replySignature).toBe("");
  await checkbox.click();
  await expect.element(checkbox).toHaveAttribute("aria-checked", "true");
  reopened.close();
  model.close();
});
