import { useCallback, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { I18nextProvider } from "react-i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { i18n } from "@/i18n/i18next";
import type { LarkChannelBotStatus, LarkRuleTree } from "@getpaseo/protocol/messages";
import { LarkRuleTreeEditor } from "./lark-rule-tree-editor";
import type { LarkRuleFormTrees } from "./lark-rule-tree-form-model";
import {
  buildSubstituteModeInput,
  createSubstituteModeFormState,
} from "./lark-substitute-mode-form-model";
import {
  buildProcessorInput,
  formFromProcessor,
  validateProcessorForm,
} from "./lark-group-message-processor-form-model";

const messageLeaf: LarkRuleTree = {
  id: "message-leaf",
  type: "leaf",
  scope: "message",
  rule: { id: "regex-rule", type: "regex", pattern: "退款.*订单" },
};
const fixtures: {
  field: keyof LarkRuleFormTrees;
  stage: "audience" | "message";
  leaf: LarkRuleTree;
}[] = [
  {
    field: "audienceAllowTree",
    stage: "audience",
    leaf: {
      id: "conversation-leaf",
      type: "leaf",
      scope: "conversation",
      rule: { id: "conversation-rule", type: "python", script: "result = True" },
    },
  },
  {
    field: "audienceDenyTree",
    stage: "audience",
    leaf: {
      id: "user-leaf",
      type: "leaf",
      scope: "user",
      rule: { id: "user-rule", type: "all_users" },
    },
  },
  { field: "messageAllowTree", stage: "message", leaf: messageLeaf },
  {
    field: "messageDenyTree",
    stage: "message",
    leaf: {
      id: "python-leaf",
      type: "leaf",
      scope: "message",
      rule: { id: "python-rule", type: "python", script: "result = '退款' in value" },
    },
  },
];

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let current: LarkRuleTree | null = null;

beforeEach(async () => {
  await page.viewport(1100, 760);
});

afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function saveAndReload(owner: string, field: keyof LarkRuleFormTrees, tree: LarkRuleTree | null) {
  const trees = {
    audienceAllowTree: null,
    audienceDenyTree: null,
    messageAllowTree: null,
    messageDenyTree: null,
    [field]: tree,
  };
  const common = {
    name: "父节点验收",
    botId: "bot",
    provider: "codex",
    model: "gpt",
    cwd: "/repo",
    ...trees,
  };
  if (owner === "替身") {
    const form = { ...createSubstituteModeFormState(null, []), ...common };
    const saved = buildSubstituteModeInput({
      form,
      selectedBot: { id: "bot", appId: "app" } as LarkChannelBotStatus,
    });
    const stored = JSON.parse(
      JSON.stringify({ ...saved, id: "mode", createdAt: "2026-12-14", updatedAt: "2026-12-14" }),
    );
    return createSubstituteModeFormState(stored, [])[field] ?? null;
  }
  const form = { ...formFromProcessor(null, []), ...common };
  const saved = buildProcessorInput({
    form,
    ...validateProcessorForm(form, "existing"),
    cwd: form.cwd,
    projectId: null,
  });
  const stored = JSON.parse(
    JSON.stringify({ ...saved, id: "processor", createdAt: "2026-12-14", updatedAt: "2026-12-14" }),
  );
  return formFromProcessor(stored, [])[field] ?? null;
}

function mount(
  initial: LarkRuleTree,
  {
    stage = "message",
    disabled = false,
    owner = "替身",
    field = "messageAllowTree",
  }: {
    stage?: "audience" | "message";
    disabled?: boolean;
    owner?: string;
    field?: keyof LarkRuleFormTrees;
  } = {},
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Harness() {
    const [tree, setTree] = useState<LarkRuleTree | null>(initial);
    const [revision, setRevision] = useState(0);
    const save = useCallback(() => {
      setTree(saveAndReload(owner, field, tree));
      setRevision((value) => value + 1);
    }, [tree]);
    current = tree;
    return (
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <LarkRuleTreeEditor
            key={revision}
            label={`${owner}${field}`}
            hint="父节点验收"
            tree={tree}
            onChange={setTree}
            stage={stage}
            disabled={disabled}
          />
          <button type="button" onClick={save}>
            保存并重新打开
          </button>
          <output data-testid="reopen-count">{revision}</output>
        </I18nextProvider>
      </QueryClientProvider>
    );
  }
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() => root?.render(<Harness />));
}

test("opens a parent type dialog before changing the tree", async () => {
  mount(messageLeaf);
  await expect
    .element(page.getByRole("button", { name: "父节点类型 (或)", exact: true }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "添加父节点", exact: true }).click();
  expect(current).toEqual(messageLeaf);
  await expect.element(page.getByTestId("lark-rule-parent-dialog")).toBeVisible();
  await expect
    .element(
      page.getByTestId("lark-rule-parent-dialog").getByRole("button", { name: "且", exact: true }),
    )
    .toBeVisible();
  await expect
    .element(
      page.getByTestId("lark-rule-parent-dialog").getByRole("button", { name: "或", exact: true }),
    )
    .toBeVisible();
});

test("canceling parent creation preserves edited content and collapse state", async () => {
  mount(messageLeaf);
  await page.getByPlaceholder("例如：^研发.*问题$").fill("保留编辑.*内容");
  await page.getByTestId(`lark-rule-toggle-${messageLeaf.id}`).click();
  const edited = current;
  await page.getByRole("button", { name: "添加父节点", exact: true }).click();
  await page
    .getByTestId("lark-rule-parent-dialog")
    .getByRole("button", { name: "取消", exact: true })
    .click();
  expect(current).toEqual(edited);
  await expect.element(page.getByTestId("lark-rule-parent-dialog")).not.toBeInTheDocument();
  await expect.element(page.getByTestId(`lark-rule-body-${messageLeaf.id}`)).not.toBeVisible();
});

test("Escape closes the parent dialog without modifying the tree", async () => {
  mount(messageLeaf);
  await page.getByRole("button", { name: "添加父节点", exact: true }).click();
  await expect.element(page.getByTestId("lark-rule-parent-dialog")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  expect(current).toEqual(messageLeaf);
  await expect.element(page.getByTestId("lark-rule-parent-dialog")).not.toBeInTheDocument();
});

test("reopening the dialog wraps only the newly selected nested leaf", async () => {
  const sibling = {
    ...messageLeaf,
    id: "sibling",
    rule: { ...messageLeaf.rule, id: "sibling-rule" },
  };
  mount({ id: "root", type: "or", children: [messageLeaf, sibling] });
  await page.getByRole("button", { name: "添加父节点", exact: true }).first().click();
  await page
    .getByTestId("lark-rule-parent-dialog")
    .getByRole("button", { name: "取消", exact: true })
    .click();
  await page.getByRole("button", { name: "添加父节点", exact: true }).last().click();
  await page
    .getByTestId("lark-rule-parent-dialog")
    .getByRole("button", { name: "且", exact: true })
    .click();
  expect(current).toMatchObject({
    id: "root",
    type: "or",
    children: [messageLeaf, { type: "and", children: [sibling] }],
  });
  await expect.element(page.getByTestId("lark-rule-parent-dialog")).not.toBeInTheDocument();
});

for (const owner of ["替身", "群消息处理器"]) {
  for (const { field, stage, leaf } of fixtures) {
    test(`${owner} wraps and reopens ${field} without losing the leaf`, async () => {
      mount(leaf, { owner, field, stage });
      const type = field.includes("Deny") ? "and" : "or";
      await page.getByRole("button", { name: "添加父节点", exact: true }).click();
      expect(current).toEqual(leaf);
      await page
        .getByTestId("lark-rule-parent-dialog")
        .getByRole("button", { name: type === "and" ? "且" : "或", exact: true })
        .click();
      await expect.element(page.getByTestId("lark-rule-parent-dialog")).not.toBeInTheDocument();
      expect(current).toMatchObject({ type, children: [leaf] });
      expect(current?.id).not.toBe(leaf.id);
      expect(Object.keys(current!).sort()).toEqual(["children", "id", "type"]);
      await expect.element(page.getByTestId(`lark-rule-body-${leaf.id}`)).toBeVisible();
      const wrapped = current;
      await page.getByRole("button", { name: "保存并重新打开", exact: true }).click();
      await expect.element(page.getByTestId("reopen-count")).toHaveTextContent("1");
      expect(current).toEqual(wrapped);
      await expect.element(page.getByTestId(`lark-rule-body-${leaf.id}`)).toBeVisible();
    });
  }
}

test("wraps an edited nested leaf while retaining its collapse and adjacent nodes", async () => {
  const sibling = {
    ...messageLeaf,
    id: "sibling",
    rule: { id: "sibling-rule", type: "regex" as const, pattern: "保留" },
  };
  mount({ id: "root", type: "and", children: [messageLeaf, sibling] });
  await page
    .getByTestId(`lark-rule-body-${messageLeaf.id}`)
    .getByPlaceholder("例如：^研发.*问题$")
    .fill("新的.*表达式");
  await page.getByTestId(`lark-rule-toggle-${messageLeaf.id}`).click();
  await page.getByTestId("lark-rule-toggle-sibling").click();
  await page.getByRole("button", { name: "添加父节点", exact: true }).first().click();
  await page
    .getByTestId("lark-rule-parent-dialog")
    .getByRole("button", { name: "或", exact: true })
    .click();
  expect(current).toMatchObject({
    id: "root",
    type: "and",
    children: [
      {
        type: "or",
        children: [{ ...messageLeaf, rule: { ...messageLeaf.rule, pattern: "新的.*表达式" } }],
      },
      sibling,
    ],
  });
  await expect.element(page.getByTestId(`lark-rule-body-${messageLeaf.id}`)).not.toBeVisible();
  await expect.element(page.getByTestId("lark-rule-body-sibling")).not.toBeVisible();
  const parent = current?.type !== "leaf" ? current?.children[0] : null;
  await expect.element(page.getByTestId(`lark-rule-body-${parent?.id}`)).toBeVisible();
  await page.getByTestId(`lark-rule-toggle-${messageLeaf.id}`).click();
  await expect
    .element(
      page.getByTestId(`lark-rule-body-${messageLeaf.id}`).getByPlaceholder("例如：^研发.*问题$"),
    )
    .toHaveValue("新的.*表达式");
  await page
    .getByTestId(`lark-rule-body-${parent?.id}`)
    .getByRole("button", { name: "添加子条件", exact: true })
    .click();
  expect(
    current?.type !== "leaf" &&
      current?.children[0].type !== "leaf" &&
      current?.children[0].children,
  ).toHaveLength(2);
});

test("preserves a collapsed root AI leaf under an expanded parent", async () => {
  const leaf: LarkRuleTree = {
    id: "ai-leaf",
    type: "leaf",
    scope: "message",
    rule: { id: "ai-rule", type: "ai", description: "结算问题" },
  };
  mount(leaf);
  await page.getByTestId("lark-rule-toggle-ai-leaf").click();
  await page.getByRole("button", { name: "添加父节点", exact: true }).click();
  await page
    .getByTestId("lark-rule-parent-dialog")
    .getByRole("button", { name: "或", exact: true })
    .click();
  expect(current).toMatchObject({ type: "or", children: [leaf] });
  await expect.element(page.getByTestId("lark-rule-body-ai-leaf")).not.toBeVisible();
  await expect.element(page.getByTestId(`lark-rule-body-${current?.id}`)).toBeVisible();
  await page.getByTestId("lark-rule-toggle-ai-leaf").click();
  await expect
    .element(page.getByPlaceholder("AI 描述 1，例如：研发和代码问题"))
    .toHaveValue("结算问题");
});

test("disables parent creation when editing is disabled", async () => {
  mount(messageLeaf, { disabled: true });
  await expect
    .element(page.getByRole("button", { name: "添加父节点", exact: true }))
    .toBeDisabled();
});

test("disables parent creation at the maximum depth", async () => {
  let tree: LarkRuleTree = messageLeaf;
  for (let depth = 1; depth < 8; depth++)
    tree = { id: `depth-${depth}`, type: "and", children: [tree] };
  mount(tree);
  await expect
    .element(page.getByRole("button", { name: "添加父节点", exact: true }))
    .toBeDisabled();
});

test("disables parent creation when the tree already has 128 nodes", async () => {
  mount({
    id: "root",
    type: "or",
    children: Array.from({ length: 127 }, (_, index) => ({
      ...messageLeaf,
      id: `leaf-${index}`,
      rule: { ...messageLeaf.rule, id: `rule-${index}` },
    })),
  });
  await expect
    .element(page.getByRole("button", { name: "添加父节点", exact: true }).first())
    .toBeDisabled();
  await expect
    .element(page.getByRole("button", { name: "添加父节点", exact: true }).last())
    .toBeDisabled();
});
