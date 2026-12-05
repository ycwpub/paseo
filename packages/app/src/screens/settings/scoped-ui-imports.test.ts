import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const src = path.resolve(import.meta.dirname, "../..");
const directories = ["screens/settings", "projects", "memory", "desktop", "plugins/project"];
const files = [
  "screens/settings-screen.tsx",
  "screens/project-settings-screen.tsx",
  "agent-profiles/defaults/profile-default-settings.tsx",
  ...directories.flatMap((directory) =>
    readdirSync(path.join(src, directory), { recursive: true })
      .filter((entry): entry is string => typeof entry === "string")
      .filter((entry) => /\.tsx?$/.test(entry))
      .map((entry) => `${directory}/${entry}`),
  ),
];
const deletedPaths = new Set([
  "@/screens/settings/settings-section",
  "@/screens/settings/settings-group",
  "@/components/settings-textarea",
  "@/screens/settings/layout/layout-section",
  "@/screens/settings/providers-section",
  "@/provider-usage/settings-section",
  "@/provider-usage/use-provider-usage",
  "@/components/add-host-method-modal",
  "@/components/add-host-modal",
  "@/components/add-remote-ssh-host-modal",
  "@/desktop/browser/shortcuts",
]);

describe("scoped feature UI migration", () => {
  it("does not import deleted UI implementations, including test mocks", () => {
    const stale: string[] = [];
    for (const file of files.filter(
      (entry) => entry !== "screens/settings/scoped-ui-imports.test.ts",
    )) {
      const source = ts.createSourceFile(
        file,
        readFileSync(path.join(src, file), "utf8"),
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX,
      );
      function visit(node: ts.Node) {
        if (ts.isStringLiteral(node) && deletedPaths.has(node.text)) {
          stale.push(`${file}: ${node.text}`);
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
    expect(stale).toEqual([]);
  });

  it("resolves relative settings helper imports", () => {
    const missing: string[] = [];
    for (const file of files.filter((entry) => entry.startsWith("screens/settings"))) {
      const source = ts.createSourceFile(
        file,
        readFileSync(path.join(src, file), "utf8"),
        ts.ScriptTarget.Latest,
        true,
      );
      for (const statement of source.statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
          continue;
        }
        const specifier = statement.moduleSpecifier.text;
        if (!specifier.startsWith(".")) continue;
        const base = path.resolve(src, path.dirname(file), specifier);
        const extensions = ["", ".ts", ".tsx", ".web.ts", ".web.tsx", "/index.ts", "/index.tsx"];
        if (!extensions.some((extension) => existsSync(base + extension))) {
          missing.push(`${file}: ${specifier}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
