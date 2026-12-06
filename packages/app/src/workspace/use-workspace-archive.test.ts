import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";

it("retains archived tabs in both committed-undo and legacy archive paths", () => {
  const source = ts.createSourceFile(
    "use-workspace-archive.ts",
    readFileSync(new URL("./use-workspace-archive.ts", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const calls: string[] = [];
  const commits: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) calls.push(node.expression.getText(source));
    if (ts.isPropertyAssignment(node) && node.name.getText(source) === "onArchiveCommitted") {
      commits.push(node.initializer.getText(source));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(calls).not.toContain("useWorkspaceLayoutStore.getState().purgeWorkspace");
  expect(calls).toContain("useWorkspaceLayoutStore.getState().retainArchivedWorkspaceTabs");
  expect(calls.filter((call) => call === "retainArchivedWorkspaceTabs")).toHaveLength(2);
  expect(commits).toEqual(["() => retainArchivedWorkspaceTabs(workspace)"]);
});
