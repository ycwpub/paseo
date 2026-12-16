import { useCallback, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { page } from "vitest/browser";
import { afterEach, expect, test, vi } from "vitest";
import type { LarkChannelBotStatus } from "@getpaseo/protocol/messages";
import { useSessionStore } from "@/stores/session-store";
import { LarkTaskResponseFields } from "./lark-task-response-fields";
import { LarkBotPromptSettingsFields, useLarkBotPromptSettings } from "./lark-bot-prompt-settings";
vi.mock("@/plugins/text-assist", () => ({ HostTextAssistControl: () => null }));
let root: Root | null = null;
let container: HTMLDivElement | null = null;
afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
  useSessionStore.getState().clearSession("capabilities");
});
function mount(element: React.ReactNode) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  flushSync(() => root!.render(element));
}
function feature(supported: boolean) {
  const store = useSessionStore.getState();
  store.initializeSession("capabilities", null);
  store.updateSessionServerInfo("capabilities", {
    serverId: "capabilities",
    hostname: null,
    version: null,
    features: { larkPromptSettings: supported, larkActiveTaskPromptSettings: supported },
  });
}
test.each(["bot", "substitute", "group", "command"])(
  "%s shared response controls toggle independently and disable while saving",
  async (kind) => {
    await page.viewport(350, 1000);
    function Harness() {
      const [voice, setVoice] = useState(false);
      const [evaluation, setEvaluation] = useState(false);
      const [mention, setMention] = useState(true);
      const [saving, setSaving] = useState(false);
      const toggleVoice = useCallback(() => setVoice((value) => !value), []);
      const toggleEvaluation = useCallback(() => setEvaluation((value) => !value), []);
      const toggleMention = useCallback(() => setMention((value) => !value), []);
      const save = useCallback(() => setSaving(true), []);
      return (
        <>
          <LarkTaskResponseFields
            bot={kind === "bot"}
            disabled={saving}
            voiceEnabled={voice}
            onVoiceToggle={toggleVoice}
            evaluationEnabled={evaluation}
            onEvaluationToggle={toggleEvaluation}
            mentionEnabled={mention}
            onMentionToggle={toggleMention}
          />
          <button type="button" onClick={save}>
            开始保存
          </button>
          <output>{JSON.stringify({ voice, evaluation, mention })}</output>
        </>
      );
    }
    mount(<Harness />);
    const evalLabel = kind === "bot" ? "发送评价按钮" : "回答完成后生成评价卡片";
    const role = kind === "bot" ? "switch" : "checkbox";
    await page.getByRole(role, { name: evalLabel, exact: true }).click();
    await expect
      .element(page.getByRole(role, { name: "发送语音消息", exact: true }))
      .toHaveAttribute("aria-checked", "false");
    await page.getByRole(role, { name: "发送语音消息", exact: true }).click();
    await page.getByRole(role, { name: "回答时 @ 消息发送方", exact: true }).click();
    await expect.element(page.getByRole("status")).toHaveTextContent('"mention":false');
    await page.getByRole("button", { name: "开始保存", exact: true }).click();
    await expect
      .element(page.getByRole(role, { name: "发送语音消息", exact: true }))
      .toHaveAttribute("aria-disabled", "true");
  },
);
test("bot prompt editing preserves opt-outs and resets on bot selection and new form", async () => {
  feature(true);
  const first = {
    id: "first",
    customPrompt: "First",
    includeCurrentMessage: false,
    promptVariables: [],
  } as unknown as LarkChannelBotStatus;
  const second = {
    id: "second",
    customPrompt: "Second",
    promptVariables: [],
  } as unknown as LarkChannelBotStatus;
  function Harness() {
    const [bot, setBot] = useState(first);
    const [creating, setCreating] = useState(false);
    const [saved, setSaved] = useState("");
    const state = useLarkBotPromptSettings("capabilities", bot, creating);
    const save = useCallback(() => setSaved(JSON.stringify(state.input())), [state]);
    const select = useCallback(() => setBot(second), []);
    const create = useCallback(() => {
      state.reset();
      setCreating(true);
    }, [state]);
    return (
      <>
        <LarkBotPromptSettingsFields
          key={bot.id + creating}
          serverId="capabilities"
          state={state}
          disabled={false}
        />
        <button type="button" onClick={save}>
          保存机器人
        </button>
        <button type="button" onClick={select}>
          选择第二个机器人
        </button>
        <button type="button" onClick={create}>
          新建机器人
        </button>
        <pre data-testid="saved-bot">{saved}</pre>
      </>
    );
  }
  mount(<Harness />);
  await expect
    .element(page.getByRole("textbox", { name: "自定义提示词", exact: true }))
    .toHaveValue("First");
  await page
    .getByRole("textbox", { name: "自定义提示词", exact: true })
    .fill("Use {{message_text}}");
  await page.getByRole("switch", { name: "携带 lark_invocation_context", exact: true }).click();
  await page.getByRole("button", { name: "保存机器人", exact: true }).click();
  await expect
    .element(page.getByTestId("saved-bot"))
    .toHaveTextContent('"includeCurrentMessage":false');
  await expect
    .element(page.getByTestId("saved-bot"))
    .toHaveTextContent('"includeInvocationContext":false');
  await page.getByRole("button", { name: "选择第二个机器人", exact: true }).click();
  await expect
    .element(page.getByRole("textbox", { name: "自定义提示词", exact: true }))
    .toHaveValue("Second");
  await page.getByRole("button", { name: "新建机器人", exact: true }).click();
  await expect
    .element(page.getByRole("textbox", { name: "自定义提示词", exact: true }))
    .toHaveValue("");
  await expect
    .element(page.getByRole("switch", { name: "携带当前消息", exact: true }))
    .toHaveAttribute("aria-checked", "true");
});
test("old host hides unsupported bot prompt editing and sends no new settings", async () => {
  feature(false);
  function Harness() {
    const state = useLarkBotPromptSettings("capabilities", null, false);
    return (
      <>
        <LarkBotPromptSettingsFields serverId="capabilities" state={state} disabled={false} />
        <pre data-testid="input">{JSON.stringify(state.input())}</pre>
      </>
    );
  }
  mount(<Harness />);
  await expect.element(page.getByText("更新宿主后可配置机器人提示词和变量")).toBeVisible();
  await expect.element(page.getByTestId("input")).toHaveTextContent("{}");
});
