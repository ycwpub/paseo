import React, { useCallback, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { page } from "vitest/browser";
import { afterEach, expect, test, vi } from "vitest";
import { LarkVoiceMessageField } from "./lark-voice-message-field";
import { LarkBotAnswerEvaluationToggle } from "./lark-bot-answer-evaluation-toggle";
import { LarkTaskAnswerEvaluationField } from "./lark-task-answer-evaluation-field";

// These controls do not use text assist, whose behavior has a separate browser suite.
vi.mock("@/plugins/text-assist", () => ({ HostTextAssistControl: () => null }));

let root: Root | undefined;
let container: HTMLDivElement | undefined;
function mount(bot = true, supported = true, initialVoice = false, saving = false) {
  function Editor() {
    const [voice, setVoice] = useState(initialVoice);
    const [evaluation, setEvaluation] = useState(false);
    const toggleVoice = useCallback(() => setVoice((current) => !current), []);
    const toggleEvaluation = useCallback(() => setEvaluation((current) => !current), []);
    return (
      <>
        {bot ? (
          <LarkBotAnswerEvaluationToggle
            enabled={evaluation}
            supported
            disabled={saving}
            onChange={setEvaluation}
          />
        ) : (
          <LarkTaskAnswerEvaluationField
            checked={evaluation}
            onToggle={toggleEvaluation}
            supported
            isSaving={saving}
          />
        )}
        <LarkVoiceMessageField
          checked={voice}
          onToggle={toggleVoice}
          supported={supported}
          isSaving={saving}
          bot={bot}
        />
      </>
    );
  }
  container = document.createElement("div");
  container.setAttribute("data-testid", "voice-message-preview");
  Object.assign(container.style, { width: "350px", padding: "16px", background: "white" });
  document.body.append(container);
  root = createRoot(container);
  flushSync(() => root!.render(<Editor />));
}
afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
});

test.each([true, false])(
  "voice defaults off and toggles independently of evaluation (bot=%s)",
  async (bot) => {
    mount(bot);
    const voice = page.getByRole(bot ? "switch" : "checkbox", {
      name: "发送语音消息",
      exact: true,
    });
    const evaluation = page.getByRole(bot ? "switch" : "checkbox", {
      name: bot ? "发送评价按钮" : "回答完成后生成评价卡片",
      exact: true,
    });
    await expect.element(voice).toHaveAttribute("aria-checked", "false");
    await voice.click();
    await expect.element(voice).toHaveAttribute("aria-checked", "true");
    await expect.element(evaluation).toHaveAttribute("aria-checked", "false");
    await evaluation.click();
    await voice.click();
    await expect.element(voice).toHaveAttribute("aria-checked", "false");
    await expect.element(evaluation).toHaveAttribute("aria-checked", "true");
    await expect.element(page.getByText(/与评价设置独立/)).toBeVisible();
    if (bot)
      await page
        .getByTestId("voice-message-preview")
        .screenshot({ path: "/Users/bytedance/paseo/lark-voice-message-toggle-20261212.png" });
  },
);

test.each([true, false])(
  "old hosts disable voice editing with an upgrade hint (bot=%s)",
  async (bot) => {
    mount(bot, false);
    await expect.element(page.getByText("请更新主机端以设置自动语音消息。")).toBeVisible();
    await expect
      .element(page.getByRole(bot ? "switch" : "checkbox", { name: "发送语音消息", exact: true }))
      .toHaveAttribute("aria-disabled", "true");
  },
);

test("saved voice preference stays enabled while saving disables editing", async () => {
  mount(true, true, true, true);
  const voice = page.getByRole("switch", { name: "发送语音消息" });
  await expect.element(voice).toHaveAttribute("aria-checked", "true");
  await expect.element(voice).toHaveAttribute("aria-disabled", "true");
});
