import React, { useCallback, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { page } from "vitest/browser";
import { afterEach, expect, test, vi } from "vitest";
import { LarkCommandProcessingFields } from "./lark-command-processing-fields";
import {
  buildLarkCommandInput,
  createLarkCommandForm,
  type LarkCommandForm,
} from "./lark-command-form";
vi.mock("@/plugins/text-assist", () => ({ HostTextAssistControl: () => null }));
let root: Root | null = null;
let container: HTMLDivElement | null = null;
afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
});
function mount(supportsBash: boolean) {
  function Harness() {
    const [form, setForm] = useState<LarkCommandForm>(() => ({
      ...createLarkCommandForm(null, "bot"),
      name: "报告",
      command: "/report",
    }));
    const [error, setError] = useState("");
    const [saved, setSaved] = useState("");
    const changeType = useCallback(
      (processingType: LarkCommandForm["processingType"]) =>
        setForm((current) => ({ ...current, processingType })),
      [],
    );
    const changePrompt = useCallback(
      (prompt: string) => setForm((current) => ({ ...current, prompt })),
      [],
    );
    const changeScript = useCallback(
      (bashScript: string) => setForm((current) => ({ ...current, bashScript })),
      [],
    );
    const save = useCallback(() => {
      try {
        setSaved(JSON.stringify(buildLarkCommandInput(form, null)));
        setError("");
      } catch (cause) {
        setError(String(cause));
      }
    }, [form]);
    return (
      <>
        <LarkCommandProcessingFields
          form={form}
          supportsBash={supportsBash}
          onTypeChange={changeType}
          onPromptChange={changePrompt}
          onBashScriptChange={changeScript}
        />
        <button type="button" onClick={save}>
          保存草稿
        </button>
        <output role="alert">{error}</output>
        <pre data-testid="saved">{saved}</pre>
      </>
    );
  }
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  flushSync(() => root!.render(<Harness />));
}
test.each([350, 1280])(
  "switches AI/Bash at width %i, preserves drafts and validates the script",
  async (width) => {
    await page.viewport(width, 1000);
    mount(true);
    await page.getByRole("textbox", { name: "自定义提示词", exact: true }).fill("AI draft");
    await page.getByRole("button", { name: "处理类型 (AI处理)", exact: true }).click();
    await page.getByRole("button", { name: "Bash处理", exact: true }).click();
    await page.getByRole("button", { name: "保存草稿", exact: true }).click();
    await expect.element(page.getByRole("alert")).toHaveTextContent("请输入 Bash 脚本");
    await page
      .getByRole("textbox", { name: "Bash 脚本", exact: true })
      .fill("printf '%s' {{message_text}}");
    await page.getByRole("button", { name: "保存草稿", exact: true }).click();
    await expect.element(page.getByTestId("saved")).toHaveTextContent('"processingType":"bash"');
    await page.getByRole("button", { name: "处理类型 (Bash处理)", exact: true }).click();
    await page.getByRole("button", { name: "AI处理", exact: true }).click();
    await expect
      .element(page.getByRole("textbox", { name: "自定义提示词", exact: true }))
      .toHaveValue("AI draft");
  },
);
test("old hosts expose only AI and show the Bash upgrade hint", async () => {
  mount(false);
  await expect.element(page.getByText("更新宿主后可使用 Bash 处理")).toBeVisible();
  await page.getByRole("button", { name: "处理类型 (AI处理)", exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: "Bash处理", exact: true }))
    .not.toBeInTheDocument();
});
