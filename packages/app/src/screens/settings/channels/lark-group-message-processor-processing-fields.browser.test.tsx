import { useCallback, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { page } from "vitest/browser";
import { afterEach, expect, test, vi } from "vitest";
import { I18nextProvider } from "react-i18next";
import { i18n } from "@/i18n/i18next";
import { useSessionStore } from "@/stores/session-store";
import {
  buildProcessorInput,
  formFromProcessor,
  validateProcessorForm,
  type ProcessorForm,
} from "./lark-group-message-processor-form-model";
import { LarkGroupMessageProcessorPromptHelp } from "./lark-group-message-processor-rules-fields";
import { LarkPromptSettingsFields } from "./lark-prompt-settings-fields";
import type { LarkPromptSettings } from "./lark-prompt-settings-form-model";
vi.mock("@/plugins/text-assist", () => ({ HostTextAssistControl: () => null }));

function noChange() {}

const storedBashResults = [0, 7, null].map((exitCode) => ({
  stdout: " output\n",
  stderr: " error\n",
  exitCode,
}));
const emptyBashResult = { stdout: "", stderr: "", exitCode: 0 };

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function mount(children: ReactNode) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() => root?.render(<I18nextProvider i18n={i18n}>{children}</I18nextProvider>));
}

afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  useSessionStore.getState().clearSession("processor-browser");
});

test("explains Bash literal replacement and no automatic group reply", async () => {
  mount(<LarkGroupMessageProcessorPromptHelp processingType="bash" />);
  await expect.element(page.getByText(/占位符不要额外包裹单引号或双引号/u)).toBeVisible();
  await expect.element(page.getByText(/不会自动发送到群/u)).toBeVisible();
});

test("switches type, preserves both drafts, rejects empty Bash and reopens saved script", async () => {
  const { LarkGroupMessageProcessorProcessingFields } =
    await import("./lark-group-message-processor-processing-fields");
  function Harness() {
    const [form, setForm] = useState<ProcessorForm>(() => ({
      ...formFromProcessor(null, []),
      name: "processor",
      botId: "bot",
      cwd: "/repo",
      provider: "",
    }));
    const [saved, setSaved] = useState("");
    const [error, setError] = useState("");
    const changeType = useCallback((processingType: ProcessorForm["processingType"]) => {
      setForm((current) => ({ ...current, processingType }));
    }, []);
    const changePrompt = useCallback((replyPrompt: string) => {
      setForm((current) => ({ ...current, replyPrompt }));
    }, []);
    const changeScript = useCallback((bashScript: string) => {
      setForm((current) => ({ ...current, bashScript }));
    }, []);
    const save = useCallback(() => {
      try {
        const input = buildProcessorInput({
          form,
          ...validateProcessorForm(form, "existing", true),
          cwd: form.cwd,
          projectId: "project",
        });
        setSaved(JSON.stringify(input));
        setForm(
          formFromProcessor(
            {
              ...input,
              id: "processor",
              createdAt: "2026-12-09",
              updatedAt: "2026-12-09",
            },
            [],
          ),
        );
        setError("");
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    }, [form]);
    return (
      <>
        <LarkGroupMessageProcessorProcessingFields
          form={form}
          supportsBash
          onTypeChange={changeType}
          onReplyPromptChange={changePrompt}
          onBashScriptChange={changeScript}
        />
        <button type="button" onClick={save}>
          Save Processor
        </button>
        <output role="alert">{error}</output>
        <pre data-testid="saved-processor">{saved}</pre>
      </>
    );
  }
  await page.viewport(1280, 1000);
  mount(<Harness />);
  await page.getByRole("textbox", { name: "回答提示词", exact: true }).fill("AI draft");
  await page.getByRole("button", { name: "处理类型 (AI处理)", exact: true }).click();
  await page.getByRole("button", { name: "Bash处理", exact: true }).click();
  await expect
    .element(page.getByRole("textbox", { name: "回答提示词", exact: true }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "Save Processor", exact: true }).click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("请输入 Bash 脚本");
  const script = "message={{message}}\nprintf '%s\\n' \"$message\"\n";
  await page.getByRole("textbox", { name: "Bash 脚本", exact: true }).fill(script);
  await page.getByRole("button", { name: "处理类型 (Bash处理)", exact: true }).click();
  await page.getByRole("button", { name: "AI处理", exact: true }).click();
  await expect
    .element(page.getByRole("textbox", { name: "回答提示词", exact: true }))
    .toHaveValue("AI draft");
  await page.getByRole("button", { name: "处理类型 (AI处理)", exact: true }).click();
  await page.getByRole("button", { name: "Bash处理", exact: true }).click();
  await expect
    .element(page.getByRole("textbox", { name: "Bash 脚本", exact: true }))
    .toHaveValue(script);
  await page.getByRole("button", { name: "Save Processor", exact: true }).click();
  await expect.element(page.getByRole("alert")).toBeEmptyDOMElement();
  expect(
    JSON.parse(document.querySelector('[data-testid="saved-processor"]')?.textContent ?? "{}"),
  ).toMatchObject({
    processingType: "bash",
    bashScript: script,
    replyPrompt: "AI draft",
    target: { provider: null },
  });
  await expect
    .element(page.getByRole("textbox", { name: "Bash 脚本", exact: true }))
    .toHaveValue(script);
});

test("offers only AI on old hosts with an upgrade hint", async () => {
  const { LarkGroupMessageProcessorProcessingFields } =
    await import("./lark-group-message-processor-processing-fields");
  mount(
    <LarkGroupMessageProcessorProcessingFields
      form={formFromProcessor(null, [])}
      supportsBash={false}
      onTypeChange={noChange}
      onReplyPromptChange={noChange}
      onBashScriptChange={noChange}
    />,
  );
  await expect.element(page.getByText("更新宿主后可使用 Bash 处理", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "处理类型 (AI处理)", exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: "Bash处理", exact: true }))
    .not.toBeInTheDocument();
});

test("keeps custom extraction visible while hiding prompt-only switches for Bash", async () => {
  const store = useSessionStore.getState();
  store.initializeSession("processor-browser", null);
  store.updateSessionServerInfo("processor-browser", {
    serverId: "processor-browser",
    hostname: null,
    version: null,
    features: { larkPromptSettings: true },
  });
  function Harness() {
    const [settings, setSettings] = useState(formFromProcessor(null, []));
    const changeSettings = useCallback((next: LarkPromptSettings) => {
      setSettings((current) => ({ ...current, ...next }));
    }, []);
    return (
      <LarkPromptSettingsFields
        serverId="processor-browser"
        settings={settings}
        showPromptInputs={false}
        onChange={changeSettings}
      />
    );
  }
  mount(<Harness />);
  await expect.element(page.getByText("携带当前消息", { exact: true })).not.toBeInTheDocument();
  await expect
    .element(page.getByText("携带 lark_invocation_context", { exact: true }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "添加提示词变量", exact: true }).click();
  await expect.element(page.getByRole("textbox", { name: "变量名 1", exact: true })).toBeVisible();
});

test.each(storedBashResults)(
  "renders stored Bash stdout, stderr and exit code $exitCode as logs",
  async (result) => {
    const { LarkGroupMessageProcessorBashResult } =
      await import("./lark-group-message-processor-bash-result");
    mount(<LarkGroupMessageProcessorBashResult result={result} />);
    await expect
      .element(
        page.getByText(result.exitCode === null ? "退出码：未取得" : `退出码：${result.exitCode}`, {
          exact: true,
        }),
      )
      .toBeVisible();
    expect(document.querySelector('[data-testid="lark-group-processor-stdout"]')?.textContent).toBe(
      " output\n",
    );
    expect(document.querySelector('[data-testid="lark-group-processor-stderr"]')?.textContent).toBe(
      " error\n",
    );
  },
);

test("labels empty stdout and stderr instead of treating them as missing results", async () => {
  const { LarkGroupMessageProcessorBashResult } =
    await import("./lark-group-message-processor-bash-result");
  mount(<LarkGroupMessageProcessorBashResult result={emptyBashResult} />);
  await expect.element(page.getByText("退出码：0", { exact: true })).toBeVisible();
  expect(document.querySelector('[data-testid="lark-group-processor-stdout"]')?.textContent).toBe(
    "（空）",
  );
  expect(document.querySelector('[data-testid="lark-group-processor-stderr"]')?.textContent).toBe(
    "（空）",
  );
});
