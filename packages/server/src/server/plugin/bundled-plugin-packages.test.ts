import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadPluginMarketplace } from "./plugin-marketplace.js";
import { loadPluginPackage } from "./plugin-package.js";

const marketplacePath = fileURLToPath(
  new URL("../../../../../.agents/plugins/marketplace.json", import.meta.url),
);

describe("bundled plugin packages", () => {
  it("exposes the generic HTTP service and Agent web app plugins", async () => {
    const marketplace = await loadPluginMarketplace(marketplacePath);
    const entries = new Map(marketplace.plugins.map((entry) => [entry.name, entry]));

    expect([...entries.keys()]).toEqual([
      "workflow-http-service",
      "agent-web-app",
      "byte-development",
      "byte-reconciliation",
      "bamboo-reconciliation-troubleshooter",
      "argos-alert-troubleshooter",
    ]);

    const httpEntry = entries.get("workflow-http-service");
    expect(httpEntry?.sourcePath).toBeDefined();
    const httpPlugin = await loadPluginPackage(httpEntry!.sourcePath!);
    expect(httpPlugin.httpServices).toEqual([
      expect.objectContaining({
        name: "processor",
        port: 0,
        path: "/process",
      }),
    ]);
    expect(httpPlugin.apps).toEqual([
      expect.objectContaining({
        id: "service-console",
        category: "Infrastructure",
        icon: "Webhook",
      }),
    ]);

    const appEntry = entries.get("agent-web-app");
    expect(appEntry?.sourcePath).toBeDefined();
    const appPlugin = await loadPluginPackage(appEntry!.sourcePath!);
    expect(appPlugin.apps).toEqual([
      expect.objectContaining({
        id: "web-app-builder",
        category: "Productivity",
        icon: "PanelsTopLeft",
      }),
    ]);

    const bambooEntry = entries.get("bamboo-reconciliation-troubleshooter");
    expect(bambooEntry?.sourcePath).toBeDefined();
    const bambooPlugin = await loadPluginPackage(bambooEntry!.sourcePath!);
    expect(bambooPlugin.apps).toEqual([
      expect.objectContaining({
        id: "bamboo-troubleshooter-console",
        category: "Finance",
        icon: "ScanSearch",
      }),
    ]);

    const argosEntry = entries.get("argos-alert-troubleshooter");
    expect(argosEntry?.sourcePath).toBeDefined();
    const argosPlugin = await loadPluginPackage(argosEntry!.sourcePath!);
    expect(argosPlugin.apps).toEqual([
      expect.objectContaining({
        id: "argos-troubleshooter-console",
        category: "Operations",
      }),
    ]);
  });
});
