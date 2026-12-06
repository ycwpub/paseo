import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";

it("wires pending history into the gate and leaves the writable workspace behind its readiness guard", () => {
  const source = ts.createSourceFile(
    "workspace-screen.tsx",
    readFileSync(new URL("./workspace-screen.tsx", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const boundary = source.statements.find(
    (node): node is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(node) && node.name?.text === "WorkspaceScreenRouteBoundary",
  );
  expect(boundary?.body).toBeDefined();
  if (!boundary?.body) throw new Error("Missing workspace route boundary");
  const calls: ts.CallExpression[] = [];
  const contentGuards: ts.IfStatement[] = [];
  const historyProps: ts.PropertyAssignment[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) calls.push(node);
    if (ts.isIfStatement(node)) contentGuards.push(node);
    if (ts.isPropertyAssignment(node) && node.name.getText(source) === "archivedHistory") {
      historyProps.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(boundary.body);
  const historyResolver = calls.find(
    (node) => node.expression.getText(source) === "resolveArchivedWorkspaceHistoryAgentId",
  );
  expect(historyResolver?.arguments[0]?.getText(source)).toContain("target: pendingOpenTarget");
  expect(historyProps).toHaveLength(1);
  expect(historyProps[0]?.initializer.getText(source)).toContain("<ArchivedWorkspaceHistory");
  expect(historyProps[0]?.initializer.getText(source)).toContain("isRouteFocused={isRouteFocused}");
  const contentGuard = contentGuards.find((node) =>
    node.thenStatement.getText(source).includes("<WorkspaceScreenContent"),
  );
  expect(contentGuard?.expression.getText(source)).toBe(
    "shouldMountWorkspaceContent({ workspace, state: workspaceRouteState })",
  );
  expect(calls.some((node) => node.expression.getText(source).includes("consumePendingOpen"))).toBe(
    false,
  );
});
