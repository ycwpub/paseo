import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";

it("keeps archive cleanup separate from destructive workspace removal", () => {
  const source = ts.createSourceFile(
    "sidebar-workspace-bulk-archive.tsx",
    readFileSync(new URL("./sidebar-workspace-bulk-archive.tsx", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const callbacks = new Map<string, string[]>();
  const collectCalls = (node: ts.Node, names: string[]): void => {
    if (ts.isCallExpression(node)) names.push(node.expression.getText(source));
    ts.forEachChild(node, (child) => collectCalls(child, names));
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      ["archiveSelected", "removeSelected"].includes(node.name.text) &&
      node.initializer
    ) {
      const calls: string[] = [];
      collectCalls(node.initializer, calls);
      callbacks.set(node.name.text, calls);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(callbacks.get("archiveSelected")).toContain(
    "useWorkspaceLayoutStore.getState().retainArchivedWorkspaceTabs",
  );
  expect(callbacks.get("archiveSelected")).not.toContain(
    "useWorkspaceLayoutStore.getState().purgeWorkspace",
  );
  expect(callbacks.get("removeSelected")).toContain(
    "useWorkspaceLayoutStore.getState().purgeWorkspace",
  );
  expect(callbacks.get("removeSelected")).not.toContain(
    "useWorkspaceLayoutStore.getState().retainArchivedWorkspaceTabs",
  );
});
