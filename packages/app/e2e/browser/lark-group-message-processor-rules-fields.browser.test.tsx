import React, { useCallback, useState } from "react";
/* eslint-disable import/no-unassigned-import -- Preload real dynamic dependencies for Vite's scan. */
import "react-native-web/dist/exports/StyleSheet/compiler/createReactDOMStyle";
import "react-native-web/dist/exports/StyleSheet/preprocess";
import "hoist-non-react-statics";
import "invariant";
import "react/compiler-runtime";
/* eslint-enable import/no-unassigned-import */
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { page } from "vitest/browser";
import { afterEach, expect, test } from "vitest";
import { I18nextProvider } from "react-i18next";
import { i18n } from "@/i18n/i18next";
import {
  LarkGroupMessageProcessorCreateInputSchema,
  type LarkRuleTree,
} from "@getpaseo/protocol/messages";
import { LarkRuleTreeEditor } from "@/screens/settings/channels/lark-rule-tree-editor";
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

async function resolveUsers(): Promise<never> {
  throw new Error("Must not query Feishu");
}
async function resolveChats(): Promise<never> {
  throw new Error("Must not query Feishu");
}
const EMPTY_DIRECTORY = { users: [], chats: [] };

function RulesHarness({
  legacy = false,
  supported = true,
}: {
  legacy?: boolean;
  supported?: boolean;
}) {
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
        supportsRuleTrees: supported,
      });
      setSaved(JSON.stringify(input));
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, [form, supported]);
  const reload = useCallback(() => {
    if (saved) setForm(formFromProcessor({ ...JSON.parse(saved), id: "processor" }, []));
  }, [saved]);
  return (
    <I18nextProvider i18n={i18n}>
      <div data-testid="processor-rules-harness">
        <LarkGroupMessageProcessorRulesFields
          fields={form}
          appId="cli_test"
          directory={EMPTY_DIRECTORY}
          resolveDirectoryUsers={resolveUsers}
          resolveDirectoryChats={resolveChats}
          disabled={!supported}
          onChange={change}
        />
        <LarkGroupMessageProcessorPromptHelp />
        <button type="button" onClick={save}>
          保存规则
        </button>
        <button type="button" onClick={reload}>
          重新打开
        </button>
        <output role="alert">{error}</output>
        <pre data-testid="saved-payload">{saved}</pre>
      </div>
    </I18nextProvider>
  );
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
function mountHarness(legacy = false, supported = true) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() => root?.render(<RulesHarness legacy={legacy} supported={supported} />));
}
function savedPayload() {
  const text = document.querySelector('[data-testid="saved-payload"]')?.textContent ?? "";
  return text ? JSON.parse(text) : null;
}
const COLLAPSE_TREE: LarkRuleTree = {
  id: "root",
  type: "or",
  children: [
    {
      id: "branch",
      type: "and",
      children: [
        {
          id: "text",
          type: "leaf",
          scope: "message",
          rule: { id: "text-rule", type: "contains", value: "支付" },
        },
        {
          id: "regex",
          type: "leaf",
          scope: "message",
          rule: { id: "regex-rule", type: "regex", pattern: "失败|超时" },
        },
      ],
    },
    {
      id: "sibling",
      type: "leaf",
      scope: "message",
      rule: { id: "sibling-rule", type: "contains", value: "告警" },
    },
  ],
};

function CollapseHarness({
  initialTree = COLLAPSE_TREE,
  stage = "message",
  disabled = false,
}: {
  initialTree?: LarkRuleTree;
  stage?: "audience" | "message";
  disabled?: boolean;
}) {
  const [tree, setTree] = useState<LarkRuleTree | null>(initialTree);
  const replaceTree = useCallback(
    () => setTree({ ...initialTree, id: "replacement" }),
    [initialTree],
  );
  return (
    <I18nextProvider i18n={i18n}>
      <LarkRuleTreeEditor
        label="节点折叠验证"
        hint="点击节点上的按钮独立折叠或展开"
        stage={stage}
        tree={tree}
        disabled={disabled}
        onChange={setTree}
      />
      <button type="button" onClick={replaceTree}>
        替换规则树
      </button>
      <pre data-testid="current-tree" hidden>
        {JSON.stringify(tree)}
      </pre>
    </I18nextProvider>
  );
}

function mountCollapseHarness(props: Parameters<typeof CollapseHarness>[0] = {}) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() => root?.render(<CollapseHarness {...props} />));
}

function currentTree() {
  return JSON.parse(document.querySelector('[data-testid="current-tree"]')?.textContent ?? "null");
}

afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

test("creates nested OR/AND, edits leaves, switches composites and reloads the same tree", async () => {
  await page.viewport(1280, 1500);
  mountHarness();
  for (const label of ["用户/群白名单", "用户/群黑名单", "消息白名单", "消息黑名单"]) {
    await expect.element(page.getByText(label, { exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: "新条件类型 (叶子)", exact: true }).nth(2).click();
  await page.getByRole("button", { name: "或", exact: true }).click();
  await page.getByRole("button", { name: "添加条件", exact: true }).nth(2).click();
  await expect.element(page.getByText("Python 脚本", { exact: true })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "保存规则", exact: true }).click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("至少需要一个子条件");
  await page.getByRole("button", { name: "子条件类型 (叶子)", exact: true }).click();
  await page.getByRole("button", { name: "且", exact: true }).click();
  await page.getByRole("button", { name: "添加子条件", exact: true }).click();
  await page.getByRole("button", { name: "添加子条件", exact: true }).nth(0).click();
  await expect
    .element(page.getByPlaceholder("例如：result = '结算' in value"))
    .toHaveValue("result = False");
  await page.getByRole("button", { name: "匹配方式 (Python 脚本)", exact: true }).click();
  await page.getByRole("button", { name: "包含", exact: true }).click();
  await page.getByPlaceholder("输入要匹配的文本").fill(" alert ");
  await page.getByRole("button", { name: "条件类型 (或)", exact: true }).click();
  await page.getByRole("button", { name: "且", exact: true }).click();
  await page.getByRole("button", { name: "保存规则", exact: true }).click();
  await expect.poll(savedPayload).toMatchObject({
    messageAllowTree: {
      type: "and",
      children: [
        {
          type: "and",
          children: [
            { type: "leaf", scope: "message", rule: { type: "contains", value: "alert" } },
          ],
        },
      ],
    },
    audienceAllowTree: null,
    audienceDenyTree: null,
    messageDenyTree: null,
    scan: { intervalMinutes: 15, lookbackMinutes: 120, excludeRecentMinutes: 20 },
  });
  expect(LarkGroupMessageProcessorCreateInputSchema.safeParse(savedPayload()).success).toBe(true);
  await page.getByRole("button", { name: "重新打开", exact: true }).click();
  await expect.element(page.getByPlaceholder("输入要匹配的文本")).toHaveValue("alert");
  await page.getByRole("button", { name: "删除条件", exact: true }).nth(2).click();
  await page.getByRole("button", { name: "保存规则", exact: true }).click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("至少需要一个子条件");
  await page.getByRole("button", { name: "删除条件", exact: true }).nth(0).click();
  await page.getByRole("button", { name: "保存规则", exact: true }).click();
  await expect.poll(savedPayload).toHaveProperty("messageAllowTree", null);
});

test("keeps audience and message scopes separate and reuses group-only leaf fields", async () => {
  mountHarness();
  await page.getByRole("button", { name: "添加条件", exact: true }).nth(0).click();
  await page.getByRole("button", { name: "会话范围类型 (Python 脚本)", exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: "私聊", exact: true }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "全部群", exact: true }).click();
  await page.getByRole("button", { name: "条件范围 (会话)", exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: "消息", exact: true }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "用户/机器人", exact: true }).click();
  await page
    .getByRole("button", { name: "用户/机器人范围类型 (Python 脚本)", exact: true })
    .click();
  await page.getByRole("button", { name: "用户名称", exact: true }).click();
  await page.getByPlaceholder("输入用户名称").fill("Allowed sender");
  await page.getByRole("button", { name: "添加条件", exact: true }).nth(1).click();
  await expect
    .element(page.getByRole("button", { name: "条件范围 (用户/机器人)", exact: true }))
    .toBeVisible();
  await page.getByRole("button", { name: "保存规则", exact: true }).click();
  await expect.poll(savedPayload).toMatchObject({
    audienceAllowTree: {
      type: "leaf",
      scope: "user",
      rule: { type: "user_name", name: "Allowed sender" },
    },
    messageAllowTree: {
      type: "leaf",
      scope: "message",
      rule: { type: "python", script: "result = False" },
    },
  });
});

test("edits raw-message values and matchers within nested message leaves", async () => {
  mountHarness();
  await page.getByRole("button", { name: "添加条件", exact: true }).nth(2).click();
  await page.getByRole("button", { name: "匹配方式 (Python 脚本)", exact: true }).click();
  await page.getByRole("button", { name: "不包含", exact: true }).click();
  await page.getByPlaceholder("输入要匹配的文本").fill("debug");
  await page.getByRole("button", { name: "取值方式 (消息正文)", exact: true }).click();
  await page.getByRole("button", { name: "原始消息字段", exact: true }).click();
  await page
    .getByPlaceholder("例如：message.content、message_content.text 或 message_text")
    .fill(" message_content.title ");
  await page.getByRole("button", { name: "匹配方式 (不包含)", exact: true }).click();
  await page.getByRole("button", { name: "完全相等", exact: true }).click();
  await page.getByPlaceholder("输入要匹配的文本").fill("目标字符串");
  await page.getByRole("button", { name: "保存规则", exact: true }).click();
  await expect.poll(savedPayload).toMatchObject({
    messageAllowTree: {
      scope: "message",
      rule: {
        type: "equals",
        value: "目标字符串",
        input: { type: "raw_message", path: "message_content.title" },
      },
    },
  });
});

test("migrates unrestricted legacy group scope on save and explicit deletion stays empty", async () => {
  mountHarness(true);
  await page.getByRole("button", { name: "保存规则", exact: true }).click();
  await expect.poll(savedPayload).toMatchObject({
    audienceAllowTree: { type: "or", children: [{ type: "and" }] },
    audienceDenyTree: null,
    messageAllowTree: null,
    messageDenyTree: null,
  });
  await page.getByRole("button", { name: "删除条件", exact: true }).nth(0).click();
  await page.getByRole("button", { name: "保存规则", exact: true }).click();
  await expect.poll(savedPayload).toHaveProperty("audienceAllowTree", null);
  await page.getByRole("button", { name: "重新打开", exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: "会话范围类型 (全部群)", exact: true }))
    .not.toBeInTheDocument();
});

test("blocks tree saving for an unsupported host", async () => {
  mountHarness(false, false);
  await expect
    .element(page.getByRole("button", { name: "添加条件", exact: true }).nth(0))
    .toBeDisabled();
  await page.getByRole("button", { name: "保存规则", exact: true }).click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("更新宿主");
  expect(savedPayload()).toBeNull();
});

test("shows invalid timezone feedback and allows saving after correction", async () => {
  mountHarness();
  await page.getByRole("button", { name: "添加时间段", exact: true }).click();
  await page.getByRole("textbox", { name: "开始时间", exact: true }).fill("09:00");
  await page.getByRole("textbox", { name: "结束时间", exact: true }).fill("18:00");
  await page.getByRole("textbox", { name: "时区", exact: true }).fill("Not/A_Timezone");
  await page.getByRole("button", { name: "保存规则", exact: true }).click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("请输入有效时区");
  expect(savedPayload()).toBeNull();
  await page.getByRole("textbox", { name: "时区", exact: true }).fill("UTC");
  await page.getByRole("button", { name: "保存规则", exact: true }).click();
  await expect.poll(savedPayload).toMatchObject({
    activeTimeRanges: [{ startTime: "09:00", endTime: "18:00", timezone: "UTC" }],
  });
});

test("collapses nodes independently and preserves edits and nested collapse state", async () => {
  await page.viewport(1280, 1500);
  mountCollapseHarness();
  await expect
    .element(page.getByTestId("lark-rule-toggle-root"))
    .toHaveAttribute("aria-expanded", "true");
  await page.getByPlaceholder("输入要匹配的文本").nth(0).fill("支付失败");
  const edited = currentTree();
  await page.getByTestId("lark-rule-toggle-text").click();
  await expect
    .element(page.getByTestId("lark-rule-summary-text"))
    .toHaveTextContent("包含：支付失败");
  await expect.element(page.getByTestId("lark-rule-body-text")).not.toBeVisible();
  await expect.element(page.getByTestId("lark-rule-body-regex")).toBeVisible();
  await expect.element(page.getByTestId("lark-rule-body-sibling")).toBeVisible();
  await page.getByTestId("lark-rule-toggle-branch").click();
  await expect
    .element(page.getByTestId("lark-rule-summary-branch"))
    .toHaveTextContent("且 · 2 个子条件");
  await expect.element(page.getByTestId("lark-rule-body-branch")).not.toBeVisible();
  await page.screenshot({
    path: "/tmp/paseo-lark-rule-node-collapse-evidence-20261211/rule-node-collapse-wide.png",
    fullPage: true,
  });
  await page.getByTestId("lark-rule-toggle-root").click();
  await expect
    .element(page.getByTestId("lark-rule-summary-root"))
    .toHaveTextContent("或 · 2 个子条件");
  await page.getByTestId("lark-rule-toggle-root").click();
  await expect
    .element(page.getByTestId("lark-rule-toggle-branch"))
    .toHaveAttribute("aria-expanded", "false");
  await page.getByTestId("lark-rule-toggle-branch").click();
  await expect
    .element(page.getByTestId("lark-rule-toggle-text"))
    .toHaveAttribute("aria-expanded", "false");
  await page.getByTestId("lark-rule-toggle-text").click();
  await expect.element(page.getByPlaceholder("输入要匹配的文本").nth(0)).toHaveValue("支付失败");
  expect(currentTree()).toEqual(edited);
  await page.getByTestId("lark-rule-toggle-regex").click();
  await expect
    .element(page.getByTestId("lark-rule-summary-regex"))
    .toHaveTextContent("正则表达式：失败|超时");
});

test("allows collapsing disabled rules and resets view state for a replacement tree", async () => {
  await page.viewport(390, 844);
  mountCollapseHarness({ disabled: true });
  await expect
    .element(page.getByRole("button", { name: "删除条件", exact: true }).nth(0))
    .toBeDisabled();
  await expect.element(page.getByTestId("lark-rule-toggle-root")).not.toBeDisabled();
  await page.getByTestId("lark-rule-toggle-branch").click();
  await page.getByTestId("lark-rule-toggle-root").click();
  await expect.element(page.getByTestId("lark-rule-body-root")).not.toBeVisible();
  expect(currentTree()).toEqual(COLLAPSE_TREE);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  await page.screenshot({
    path: "/tmp/paseo-lark-rule-node-collapse-evidence-20261211/rule-node-collapse-narrow.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "替换规则树", exact: true }).click();
  await expect
    .element(page.getByTestId("lark-rule-toggle-replacement"))
    .toHaveAttribute("aria-expanded", "true");
  await expect
    .element(page.getByTestId("lark-rule-toggle-branch"))
    .toHaveAttribute("aria-expanded", "true");
});

test("summarizes audience leaves while preserving their stored rules", async () => {
  mountCollapseHarness({
    stage: "audience",
    initialTree: {
      id: "audience",
      type: "or",
      children: [
        {
          id: "group",
          type: "leaf",
          scope: "conversation",
          rule: { id: "group-rule", type: "all_groups" },
        },
        {
          id: "sender",
          type: "leaf",
          scope: "user",
          rule: { id: "sender-rule", type: "user_name", name: "袁昌旺", openId: null, email: null },
        },
        {
          id: "script",
          type: "leaf",
          scope: "user",
          rule: { id: "script-rule", type: "python", script: "result = False" },
        },
      ],
    },
  });
  const original = currentTree();
  for (const [id, summary] of [
    ["group", "全部群"],
    ["sender", "用户名称：袁昌旺"],
    ["script", "Python 脚本：result = False"],
  ]) {
    await page.getByTestId(`lark-rule-toggle-${id}`).click();
    await expect.element(page.getByTestId(`lark-rule-summary-${id}`)).toHaveTextContent(summary);
  }
  expect(currentTree()).toEqual(original);
});
