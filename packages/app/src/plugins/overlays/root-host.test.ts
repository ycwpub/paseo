import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";

it("mounts overlays once at the persistent app root, outside route and sidebar hosts", () => {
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
    if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(tree) === "PluginOverlays") {
      mounts.push(node);
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  expect(mounts).toHaveLength(1);
  let owner: ts.Node = mounts[0]!;
  while (owner.parent && !ts.isFunctionDeclaration(owner)) owner = owner.parent;
  expect(ts.isFunctionDeclaration(owner) ? owner.name?.text : null).toBe("AppContainer");
  expect(source.indexOf("<PluginOverlays />")).toBeLessThan(
    source.indexOf("<FloatingPanelPortalHost />"),
  );
});
