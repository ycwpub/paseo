import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";

it("mounts the client execution approval host once outside per-host and route content", () => {
  const source = readFileSync(new URL("../../app/_layout.tsx", import.meta.url), "utf8");
  const tree = ts.createSourceFile(
    "_layout.tsx",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const mounts: ts.JsxSelfClosingElement[] = [];
  function visit(node: ts.Node) {
    if (
      ts.isJsxSelfClosingElement(node) &&
      node.tagName.getText(tree) === "PluginExecutionApprovalSheet"
    ) {
      mounts.push(node);
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);

  expect(mounts).toHaveLength(1);
  const mount = mounts[0]!;
  expect(mount.attributes.properties).toHaveLength(0);
  let owner: ts.Node = mount;
  while (owner.parent && !ts.isFunctionDeclaration(owner)) owner = owner.parent;
  expect(ts.isFunctionDeclaration(owner) ? owner.name?.text : null).toBe("AppContainer");
  expect(source).toContain('from "@/plugins/execution-approval/sheet"');
});
