import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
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

function Harness() {
  const [input, setInput] = useState<LarkMessageRuleInput>({
    type: "raw_message",
    path: "message.content",
  });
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
  expect(input.value).toBe("message.content");
  expect(input.placeholder).toBe("例如：message.content、message_content.text 或 message_text");
  expect(container.textContent).toContain("message_content.text");
  expect(container.textContent).not.toContain("body.content.text");
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  const rawMessage = { content: '{"text":"结算报警"}' };
  for (const [path, expected] of [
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
