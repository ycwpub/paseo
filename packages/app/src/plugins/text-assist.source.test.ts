import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, test } from "vitest";

const root = new URL("../../../../", import.meta.url);
function source(path: string) {
  return ts.createSourceFile(
    path,
    readFileSync(new URL(path, root), "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
}
function visit(file: ts.SourceFile, match: (node: ts.Node) => boolean) {
  const found: ts.Node[] = [];
  function walk(node: ts.Node) {
    if (match(node)) found.push(node);
    ts.forEachChild(node, walk);
  }
  walk(file);
  return found;
}

const nativeBindings: Record<string, string[]> = {
  "agent-profiles/settings/agent-profile-form-fields.tsx": [
    "systemPromptAssist",
    "profileNotesAssist",
    "profileNameAssist",
  ],
  "components/schedules/schedule-form-sheet.tsx": ["scheduleNameAssist", "schedulePromptAssist"],
  "components/rename-modal.tsx": ["renameAssist"],
  "workspace-rename/internal/modal.tsx": ["workspaceTitleAssist"],
  "screens/settings/agents/instruction-templates-section.tsx": [
    "templateNameAssist",
    "templateDescriptionAssist",
    "templateContentAssist",
  ],
  "screens/settings/assistants/assistants-section.tsx": [
    "assistantNameAssist",
    "assistantDescriptionAssist",
    "assistantPromptAssist",
  ],
  "screens/settings/host-page.tsx": ["systemPromptAssist"],
  "screens/settings/channels/lark-group-message-processor-editor.tsx": ["processorNameAssist"],
  "screens/settings/channels/lark-group-message-processor-processing-fields.tsx": [
    "replyPromptAssist",
  ],
  "screens/settings/channels/lark-prompt-settings-fields.tsx": ["variableRegexAssist"],
  "screens/settings/channels/lark-reminder-section.tsx": [
    "reminderNameAssist",
    "reminderMessageAssist",
  ],
  "screens/settings/channels/lark-substitute-mode-editor.tsx": [
    "substituteNameAssist",
    "replyDisclosureAssist",
    "substitutePromptAssist",
  ],
  "screens/settings/channels/lark-substitute-rule-list-editor.tsx": [
    "rulePromptAssist",
    "ruleRegexAssist",
  ],
};
test("every mapped native editor binds assistance to its editable input, not a playground", () => {
  for (const [path, bindings] of Object.entries(nativeBindings)) {
    const file = source(`packages/app/src/${path}`);
    const inputs = visit(
      file,
      (node) =>
        (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) &&
        ["FormTextInput", "AdaptiveRenameModal"].includes(node.tagName.getText(file)),
    );
    for (const binding of bindings) {
      const input = inputs.find((node) =>
        (node as ts.JsxSelfClosingElement).attributes.properties.some(
          (prop) =>
            ts.isJsxAttribute(prop) &&
            prop.name.getText(file) === "textAssist" &&
            prop.initializer?.getText(file) === `{${binding}}`,
        ),
      ) as ts.JsxSelfClosingElement | undefined;
      expect(input, `${path}: ${binding}`).toBeDefined();
      const callback =
        input?.tagName.getText(file) === "AdaptiveRenameModal" ? "onSubmit" : "onChangeText";
      expect(
        input?.attributes.properties.some(
          (prop) => ts.isJsxAttribute(prop) && prop.name.getText(file) === callback,
        ),
        path,
      ).toBe(true);
    }
  }
  const composer = source("packages/app/src/composer/index.tsx");
  const control = visit(
    composer,
    (node) =>
      ts.isJsxSelfClosingElement(node) && node.tagName.getText(composer) === "ComposerTextAssist",
  )[0] as ts.JsxSelfClosingElement;
  expect(control.attributes.properties.map((prop) => prop.getText(composer))).toEqual(
    expect.arrayContaining([
      "text={textSource}",
      "onChangeText={replaceUserInput}",
      "serverId={serverId}",
    ]),
  );
  const user = source("packages/app/src/screens/settings/channels/lark-user-mode-editor.tsx");
  expect(
    visit(user, (node) => ts.isJsxAttribute(node) && node.name.getText(user) === "textAssist"),
  ).toHaveLength(1);
  const tabs = source("packages/app/src/screens/workspace/use-workspace-tab-rename.tsx");
  expect(
    visit(tabs, (node) => ts.isJsxAttribute(node) && node.name.getText(tabs) === "textAssist").map(
      (node) => node.getText(tabs),
    ),
  ).toContain("textAssist={tabTitleAssist}");
});

test("workbench assists authored board and companion text but not IDs or configuration JSON", () => {
  const fields: Record<string, string[]> = {
    boards: ["看板名称", "看板说明", "卡片标题", "用户笔记", "指令"],
    companion: [
      "伙伴昵称",
      "任务或侧聊标题",
      "任务说明与返工意见",
      "验收条件（每行一项）",
      "侧聊消息",
      "草稿正文",
    ],
  };
  for (const [panel, labels] of Object.entries(fields)) {
    const file = source(`plugins/agent-dock-workbench/client/${panel}.tsx`);
    const assisted = visit(
      file,
      (node) =>
        ts.isCallExpression(node) &&
        node.expression.getText(file) === "field" &&
        node.arguments.length === 5,
    ).map((node) => ((node as ts.CallExpression).arguments[0] as ts.StringLiteral).text);
    expect(assisted.sort(), panel).toEqual(labels.sort());
    expect(
      visit(
        file,
        (node) =>
          ts.isJsxSelfClosingElement(node) && node.tagName.getText(file) === "TextAssistField",
      ),
    ).toHaveLength(1);
  }
});

test("read-only messages and run-history views do not mount assistance", () => {
  for (const path of [
    "components/message.tsx",
    "components/schedules/schedule-run-history-sheet.tsx",
    "screens/workspace/archived-workspace-history.tsx",
  ]) {
    const file = source(`packages/app/src/${path}`);
    const assist = visit(
      file,
      (node) =>
        (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
        /TextAssist/.test(node.tagName.getText(file)),
    );
    expect(assist, fileURLToPath(new URL(`packages/app/src/${path}`, root))).toHaveLength(0);
  }
});
