import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { expect, test } from "vitest";
import type { MessagePayload } from "./types";

// Check the real composer wiring without mocking the entire workspace/voice runtime.
const source = ts.createSourceFile(
  "index.tsx",
  readFileSync(new URL("./index.tsx", import.meta.url), "utf8"),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const props = new Map<string, ts.Expression>();
function visit(node: ts.Node) {
  if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(source) === "StableMessageInput") {
    for (const attribute of node.attributes.properties) {
      if (
        ts.isJsxAttribute(attribute) &&
        attribute.initializer &&
        ts.isJsxExpression(attribute.initializer) &&
        attribute.initializer.expression
      ) {
        props.set(attribute.name.getText(source), attribute.initializer.expression);
      }
    }
  }
  ts.forEachChild(node, visit);
}
visit(source);

function inputProp(name: string, context: Record<string, unknown>): unknown {
  const expression = props.get(name);
  if (!expression) throw new Error(`Missing StableMessageInput prop: ${name}`);
  return runInNewContext(`(${expression.getText(source)})`, context);
}

test.each([
  { isEditing: true, busy: false },
  { isEditing: false, busy: true },
  { isEditing: true, busy: true },
])("relay edit blocks the clearing queue path: %j", ({ isEditing, busy }) => {
  const handleQueue = (_payload: MessagePayload) => {};
  const context = {
    larkQueue: { isEditing, blocksSubmit: isEditing || busy },
    handleQueue,
    activeSendBehavior: "queue",
    submitBehavior: "clear",
  };
  expect(inputProp("onQueue", context)).toBeUndefined();
  expect(inputProp("preserveHeightOnSubmit", context)).toBe(true);
  if (isEditing) expect(inputProp("defaultSendBehavior", context)).toBe("steer");
});

test.each(["interrupt", "steer", "queue"])(
  "ordinary messages retain their queue callback and %s send behavior",
  (activeSendBehavior) => {
    const handleQueue = (_payload: MessagePayload) => {};
    const context = {
      larkQueue: { isEditing: false, blocksSubmit: false },
      handleQueue,
      activeSendBehavior,
      submitBehavior: "clear",
    };
    expect(inputProp("onQueue", context)).toBe(handleQueue);
    expect(inputProp("defaultSendBehavior", context)).toBe(activeSendBehavior);
    expect(inputProp("preserveHeightOnSubmit", context)).toBe(false);
  },
);
