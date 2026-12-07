import React, { useCallback, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { page } from "vitest/browser";
import { afterEach, expect, test } from "vitest";
import { I18nextProvider } from "react-i18next";
import { i18n } from "@/i18n/i18next";
import type { LarkDirectory } from "@getpaseo/protocol/messages";
import { LarkGroupMessageProcessorCreateInputSchema } from "@getpaseo/protocol/messages";
import {
  buildProcessorInput,
  formFromProcessor,
  validateProcessorForm,
  type ProcessorRuleFields,
} from "@/screens/settings/channels/lark-group-message-processor-form-model";
import {
  LarkGroupMessageProcessorPromptHelp,
  LarkGroupMessageProcessorRulesFields,
} from "@/screens/settings/channels/lark-group-message-processor-rules-fields";

const directory: LarkDirectory = {
  users: [],
  chats: [],
};

async function resolveUsers(): Promise<never> {
  throw new Error("This rendering test must not query Feishu");
}
async function resolveChats(): Promise<never> {
  throw new Error("This rendering test must not query Feishu");
}

function RulesHarness({ legacy = false }: { legacy?: boolean }) {
  const [form, setForm] = useState(() => {
    const initial = {
      ...formFromProcessor(null, []),
      name: "Focused processor",
      botId: "bot-1",
      provider: "codex",
      cwd: "/repo",
      scanIntervalMinutes: "15",
      scanLookbackMinutes: "120",
      scanExcludeRecentMinutes: "20",
    };
    if (legacy) {
      delete initial.audienceAllowRuleGroups;
      delete initial.audienceDenyRuleGroups;
      delete initial.messageAllowlist;
      delete initial.messageDenylist;
      delete initial.activeTimeRanges;
    }
    return initial;
  });
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");
  const change = useCallback((fields: ProcessorRuleFields) => {
    setForm((current) => ({ ...current, ...fields }));
  }, []);
  const save = useCallback(() => {
    try {
      const input = buildProcessorInput({
        form,
        ...validateProcessorForm(form, "existing"),
        cwd: form.cwd,
        projectId: "project-1",
      });
      setSaved(JSON.stringify(input));
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, [form]);
  return (
    <I18nextProvider i18n={i18n}>
      <div data-testid="processor-rules-harness">
        <LarkGroupMessageProcessorRulesFields
          fields={form}
          appId="cli_test"
          directory={directory}
          resolveDirectoryUsers={resolveUsers}
          resolveDirectoryChats={resolveChats}
          disabled={false}
          onChange={change}
        />
        <LarkGroupMessageProcessorPromptHelp />
        <button type="button" onClick={save}>
          Save Scope
        </button>
        <output role="alert">{error}</output>
        <pre data-testid="saved-payload">{saved}</pre>
      </div>
    </I18nextProvider>
  );
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function mountHarness(legacy = false) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() => root?.render(<RulesHarness legacy={legacy} />));
}

function savedPayload() {
  const text = document.querySelector('[data-testid="saved-payload"]')?.textContent ?? "";
  return text ? JSON.parse(text) : null;
}

afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

test("renders group-only lists and time controls and saves their scope without changing scan fields", async () => {
  await page.viewport(1280, 900);
  mountHarness();

  await expect.element(page.getByText("用户/群白名单", { exact: true })).toBeVisible();
  await expect.element(page.getByText("用户/群黑名单", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "添加名单", exact: true }).nth(0).click();
  await page.getByRole("button", { name: "会话范围类型 (群)", exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: "私聊", exact: true }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "机器人", exact: true }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "全部群", exact: true }).click();

  await page.getByRole("button", { name: "用户/机器人范围类型 (全部用户)", exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: "机器人 app_id", exact: true }))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "全部机器人", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "全部用户", exact: true }).click();

  await page.getByRole("button", { name: "添加名单", exact: true }).nth(1).click();
  await page.getByRole("button", { name: "会话范围类型 (群)", exact: true }).click();
  await page.getByRole("button", { name: "全部群", exact: true }).click();
  await page
    .getByRole("button", { name: "用户/机器人范围类型 (全部用户)", exact: true })
    .nth(1)
    .click();
  await page.getByRole("button", { name: "用户名称", exact: true }).click();
  await page.getByPlaceholder("输入用户名称").fill("Blocked sender");

  await page.getByRole("button", { name: "添加规则", exact: true }).nth(0).click();
  await page.getByPlaceholder("AI 描述 1，例如：研发和代码问题").fill("研发问题");
  await page.getByRole("button", { name: "添加规则", exact: true }).nth(1).click();
  await page.getByPlaceholder("AI 描述 1，例如：研发和代码问题").nth(1).fill("人事问题");
  await page.getByRole("button", { name: "添加时间段", exact: true }).click();
  await page.getByPlaceholder("09:00").fill("22:00");
  await page.getByPlaceholder("18:00").fill("06:00");
  await page.getByRole("button", { name: /^星期/u }).click();
  await page.getByRole("button", { name: "周日", exact: true }).click();
  await page.getByRole("button", { name: "周六", exact: true }).click();
  await page.getByRole("button", { name: /^星期/u }).click();
  await page.getByRole("button", { name: "Save Scope", exact: true }).click();

  await expect.poll(savedPayload).toMatchObject({
    name: "Focused processor",
    botId: "bot-1",
    scan: { enabled: true, intervalMinutes: 15, lookbackMinutes: 120, excludeRecentMinutes: 20 },
    target: { cwd: "/repo", projectId: "project-1", provider: "codex" },
    audienceAllowRuleGroups: [
      { conversationRules: [{ type: "all_groups" }], userRules: [{ type: "all_users" }] },
    ],
    audienceDenyRuleGroups: [
      {
        conversationRules: [{ type: "all_groups" }],
        userRules: [{ type: "user_name", name: "Blocked sender" }],
      },
    ],
    messageAllowlist: [{ type: "ai", description: "研发问题" }],
    messageDenylist: [{ type: "ai", description: "人事问题" }],
    activeTimeRanges: [
      {
        weekdays: [1, 2, 3, 4, 5],
        startTime: "22:00",
        endTime: "06:00",
        timezone: "Asia/Shanghai",
      },
    ],
  });
  await page.viewport(1280, 2200);
  await page.getByTestId("processor-rules-harness").screenshot({
    path: "/tmp/paseo-group-processor-rules-ui.png",
  });
});

test("configures extracted message values, switches matchers, and saves both lists", async () => {
  await page.viewport(1280, 1100);
  mountHarness();
  await page.getByRole("button", { name: "添加规则", exact: true }).nth(0).click();
  await page.getByRole("button", { name: "匹配方式 (AI 语义)", exact: true }).click();
  await page.getByRole("button", { name: "正则表达式", exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: "取值方式 (消息正文)", exact: true }))
    .toBeVisible();
  await page.getByRole("button", { name: "取值方式 (消息正文)", exact: true }).click();
  await page.getByRole("button", { name: "原始消息字段", exact: true }).click();
  await expect.element(page.getByText("取值路径", { exact: true })).toBeVisible();
  await expect
    .element(page.getByPlaceholder("例如：message.content、message_content.text 或 message_text"))
    .toHaveValue("message_content");
  await expect.element(page.getByText(/字段缺失或不是字符串时不命中/u)).toBeVisible();
  await page
    .getByPlaceholder("例如：message.content、message_content.text 或 message_text")
    .fill(" message_content.title ");
  await page.getByRole("button", { name: "匹配方式 (正则表达式)", exact: true }).click();
  await page.getByRole("button", { name: "完全相等", exact: true }).click();
  await expect
    .element(page.getByPlaceholder("例如：message.content、message_content.text 或 message_text"))
    .toHaveValue(" message_content.title ");
  await page.getByPlaceholder("输入要匹配的文本").fill("目标字符串");

  await page.getByRole("button", { name: "添加规则", exact: true }).nth(1).click();
  await page.getByRole("button", { name: "匹配方式 (AI 语义)", exact: true }).click();
  await page.getByRole("button", { name: "包含", exact: true }).click();
  await page.getByRole("button", { name: "取值方式 (消息正文)", exact: true }).click();
  await page.getByRole("button", { name: "原始消息字段", exact: true }).click();
  await expect
    .element(
      page.getByPlaceholder("例如：message.content、message_content.text 或 message_text").nth(1),
    )
    .toHaveValue("message_content");
  await page.getByPlaceholder("输入要匹配的文本").nth(1).fill("blocked");
  await page.getByRole("button", { name: "Save Scope", exact: true }).click();

  await expect.poll(savedPayload).toMatchObject({
    messageAllowlist: [
      {
        type: "equals",
        value: "目标字符串",
        input: { type: "raw_message", path: "message_content.title" },
      },
    ],
    messageDenylist: [
      {
        type: "contains",
        value: "blocked",
        input: { type: "raw_message", path: "message_content" },
      },
    ],
  });
  expect(
    LarkGroupMessageProcessorCreateInputSchema.parse(savedPayload()).messageAllowlist?.[0],
  ).toMatchObject({
    input: { type: "raw_message", path: "message_content.title" },
  });
  await page.screenshot({ path: "/tmp/paseo-message-path-prefix-input.png", fullPage: true });
});

test("keeps legacy lists absent on save until the user explicitly enables a list", async () => {
  mountHarness(true);
  await page.getByRole("button", { name: "Save Scope", exact: true }).click();
  await expect.poll(savedPayload).not.toHaveProperty("audienceAllowRuleGroups");
  await expect.poll(savedPayload).not.toHaveProperty("activeTimeRanges");
  await page.getByRole("button", { name: "启用用户/群白名单", exact: true }).click();
  await page.getByRole("button", { name: "Save Scope", exact: true }).click();
  await expect.poll(savedPayload).toHaveProperty("audienceAllowRuleGroups", []);
  await expect.poll(savedPayload).not.toHaveProperty("audienceDenyRuleGroups");
  await expect.poll(savedPayload).not.toHaveProperty("messageAllowlist");
});

test("selects not_contains for both lists and saves matching text and extraction input", async () => {
  await page.viewport(1280, 1200);
  mountHarness();
  for (const index of [0, 1]) {
    await page.getByRole("button", { name: "添加规则", exact: true }).nth(index).click();
    await page.getByRole("button", { name: "匹配方式 (AI 语义)", exact: true }).click();
    await expect.element(page.getByRole("button", { name: "包含", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "不包含", exact: true }).click();
    await expect
      .element(page.getByRole("button", { name: "匹配方式 (不包含)", exact: true }).nth(index))
      .toBeVisible();
    await page
      .getByPlaceholder("输入要匹配的文本")
      .nth(index)
      .fill(index === 0 ? "debug" : "approved");
    await page.getByRole("button", { name: "取值方式 (消息正文)", exact: true }).click();
    await page.getByRole("button", { name: "原始消息字段", exact: true }).click();
    await page
      .getByPlaceholder("例如：message.content、message_content.text 或 message_text")
      .nth(index)
      .fill("message_content.text");
  }
  await page.getByRole("button", { name: "Save Scope", exact: true }).click();
  await expect.poll(savedPayload).toMatchObject({
    messageAllowlist: [
      {
        type: "not_contains",
        value: "debug",
        input: { type: "raw_message", path: "message_content.text" },
      },
    ],
    messageDenylist: [
      {
        type: "not_contains",
        value: "approved",
        input: { type: "raw_message", path: "message_content.text" },
      },
    ],
  });
  expect(LarkGroupMessageProcessorCreateInputSchema.parse(savedPayload())).toMatchObject({
    messageAllowlist: [{ type: "not_contains" }],
    messageDenylist: [{ type: "not_contains" }],
  });
  await page.screenshot({
    path: "/tmp/paseo-lark-not-contains.png",
    fullPage: true,
  });
});

test("shows invalid timezone feedback and allows saving after correction", async () => {
  mountHarness();
  await page.getByRole("button", { name: "添加时间段", exact: true }).click();
  await page.getByRole("textbox", { name: "开始时间", exact: true }).fill("09:00");
  await page.getByRole("textbox", { name: "结束时间", exact: true }).fill("18:00");
  await page.getByRole("textbox", { name: "时区", exact: true }).fill("Not/A_Timezone");
  await page.getByRole("button", { name: "Save Scope", exact: true }).click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("请输入有效时区");
  expect(savedPayload()).toBeNull();
  await page.getByRole("textbox", { name: "时区", exact: true }).fill("UTC");
  await page.getByRole("button", { name: "Save Scope", exact: true }).click();
  await expect.poll(savedPayload).toMatchObject({
    activeTimeRanges: [{ startTime: "09:00", endTime: "18:00", timezone: "UTC" }],
  });
});
