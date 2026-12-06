import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { page } from "vitest/browser";
import {
  LarkMessageRuleInputSchema,
  resolveLarkMessageRuleInput,
  type LarkMessageRuleInput,
} from "@getpaseo/protocol/messages";
import { LarkMessageRuleInputField } from "./lark-message-rule-input-field";
import { I18nextProvider } from "react-i18next";
import { i18n } from "@/i18n/i18next";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let current: LarkMessageRuleInput;
const textInput: LarkMessageRuleInput = { type: "message_text" };

function Harness({
  initialInput = { type: "raw_message", path: "message_content" },
}: {
  initialInput?: LarkMessageRuleInput;
}) {
  const [input, setInput] = useState<LarkMessageRuleInput>(initialInput);
  current = input;
  return (
    <I18nextProvider i18n={i18n}>
      <LarkMessageRuleInputField input={input} disabled={false} onChange={setInput} />
    </I18nextProvider>
  );
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

test("edits supported formats in the real field and rejects bare content/body roots", () => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<Harness />));
  const input = container.querySelector<HTMLInputElement>("input");
  if (!input) throw new Error("Expected extraction path input");
  expect(input.value).toBe("message_content");
  expect(input.placeholder).toBe("例如：message.content、message_content.text 或 message_text");
  expect(container.textContent).toContain("message_content.text");
  expect(container.textContent).not.toContain("body.content.text");
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  const rawMessage = { content: '{"text":"结算报警"}' };
  for (const [path, expected] of [
    ["message_content", rawMessage.content],
    ["message.content", rawMessage.content],
    ["message_content.text", "结算报警"],
    ["message_text", "正文"],
    ["content.text", null],
    ["body.content.text", null],
  ] as const) {
    act(() => {
      setter.call(input, path);
      input.dispatchEvent(new InputEvent("input", { bubbles: true, data: path }));
    });
    expect(current).toEqual({ type: "raw_message", path });
    expect(LarkMessageRuleInputSchema.safeParse(current).success).toBe(expected !== null);
    expect(resolveLarkMessageRuleInput({ input: current, text: "正文", rawMessage })).toBe(
      expected,
    );
  }
});

test("selecting raw message fields defaults to a valid message_content path", async () => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<Harness initialInput={textInput} />));
  await act(async () => {
    await page.getByRole("button", { name: "取值方式 (消息正文)" }).click();
  });
  await act(async () => {
    await page.getByRole("button", { name: "原始消息字段", exact: true }).click();
  });
  expect(container.querySelector<HTMLInputElement>("input")?.value).toBe("message_content");
  expect(current).toEqual({ type: "raw_message", path: "message_content" });
  expect(LarkMessageRuleInputSchema.safeParse(current).success).toBe(true);
  const content = '{"title":"bamboo","text":"第一行\\n第二行"}';
  expect(
    resolveLarkMessageRuleInput({
      input: current,
      text: "消息正文",
      rawMessage: { content },
    }),
  ).toBe(content);
});
