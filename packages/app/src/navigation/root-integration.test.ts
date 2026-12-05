import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const root = readFileSync(new URL("../app/_layout.tsx", import.meta.url), "utf8");
const explorer = readFileSync(
  new URL("../components/compact-explorer-sidebar.tsx", import.meta.url),
  "utf8",
);
const tree = ts.createSourceFile(
  "_layout.tsx",
  root,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const imports = tree.statements.filter(ts.isImportDeclaration);
const importedFrom = (name: string) =>
  imports
    .find((node) => {
      const bindings = node.importClause?.namedBindings;
      return (
        bindings &&
        ts.isNamedImports(bindings) &&
        bindings.elements.some((item) => item.name.text === name)
      );
    })
    ?.moduleSpecifier.getText(tree)
    .slice(1, -1);

describe("root integration ownership", () => {
  it("uses the canonical keyboard provider and shortcut pipeline", () => {
    expect(importedFrom("KeyboardShiftProvider")).toBe("@/keyboard/shift");
    expect(importedFrom("useKeyboardShortcuts")).toBe("@/keyboard/use-shortcuts");
    expect(root.match(/<KeyboardShiftProvider>/g)).toHaveLength(1);
    expect(explorer).toContain('from "@/keyboard/shift"');
    expect(explorer).not.toContain("@/hooks/keyboard-shift-policy");
    expect(explorer).not.toContain("state.explorerTab");
    expect(explorer).not.toContain("setExplorerTabForCheckout");
    expect(explorer).toContain("selectExplorerSidebarPaneId");
    expect(explorer).toContain('"task-summary": { kind: "task_summary" }');
  });

  it("hands notification taps and startup blocking to notification-open", () => {
    expect(importedFrom("NotificationOpenRouter")).toBe("@/notification-open/react");
    expect(root).toContain('startupBlocked={startupBlocker.kind !== "none"}');
    expect(root).not.toContain("addNotificationResponseReceivedListener");
    expect(root).not.toContain("notification-routing");
    expect(root).toContain("void ensureOsNotificationPermission()");
  });

  it("keeps the feature shell integrations while moving explorer opening to its owner", () => {
    expect(importedFrom("WorkspaceExplorerOpenGesture")).toBe(
      "@/mobile-panels/explorer-open-gesture",
    );
    expect(root).not.toContain("CompactExplorerSidebarHost");
    for (const component of [
      "AppDiagnosticHost",
      "PermissionAuthorizationMonitor",
      "DesktopPluginContentHost",
      "PluginAppPanelHost",
      "PluginCatalogSync",
      "ProviderSettingsHost",
      "CommandCenterRootActions",
      "CommandCenterWorkspaceActions",
      "PluginCommandCenterActions",
      "WorktreeSetupCalloutSource",
      "DesktopWindowNameDialog",
    ]) {
      expect(root).toContain(`<${component}`);
    }
    expect(root).toContain("startDesktopManagedDaemonRecovery");
    expect(root).toContain("ensureApplicationPanelsRegistered()");
  });

  it("leaves router recovery and navigator appearance lifetime with their owners", () => {
    expect(root).not.toContain("<RootErrorBoundary");
    expect(root).not.toContain("<AppearanceStyleBoundary>{children}</AppearanceStyleBoundary>");
    expect(root).toContain('["h/[serverId]"] as const');
    expect(root).toContain("nestedNavigatorScreens={ROOT_STACK_NESTED_NAVIGATOR_SCREENS}");
  });
});
