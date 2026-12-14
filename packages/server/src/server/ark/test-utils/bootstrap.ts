import { readFile } from "node:fs/promises";
import ts from "typescript";
import type { AgentManager } from "../../agent/agent-manager.js";

// Execute the production callback without booting unrelated daemon services.
export async function launchFactory(bindings: Record<string, unknown>) {
  const source = ts.createSourceFile(
    "bootstrap.ts",
    await readFile(new URL("../../bootstrap.ts", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  let call: ts.Node | undefined;
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "setProjectToolAuditLaunchContextFactory"
    )
      call = node;
    else ts.forEachChild(node, visit);
  };
  visit(source);
  if (!call) throw new Error("Production launch callback missing");
  const compiled = ts.transpileModule(call.getText(source), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
  type Factory = Parameters<AgentManager["setProjectToolAuditLaunchContextFactory"]>[0];
  let factory!: Factory;
  new Function(...Object.keys(bindings), "agentManager", compiled)(...Object.values(bindings), {
    setProjectToolAuditLaunchContextFactory(value: Factory) {
      factory = value;
    },
  });
  return factory;
}
