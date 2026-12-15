import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const screen = readFileSync(new URL("./settings-screen.tsx", import.meta.url), "utf8");

describe("integrated settings pages", () => {
  it("connects the consolidated chat and sidebar pages to their settings controls", () => {
    for (const component of [
      "ChatSection",
      "SendingSection",
      "TerminalSection",
      "SidebarNavSection",
    ]) {
      expect(screen).toContain(`<${component}`);
    }
    expect(screen).toContain('case "chat":');
    expect(screen).toContain('case "sidebar":');
  });

  it("keeps saved host and provider detail pages reachable", () => {
    expect(screen).toContain("<ClientHostsSection");
    expect(screen).toContain("<ClientHostDetailPage");
    expect(screen).toContain("<ProviderDetailPage");
  });

  it("keeps distinct settings entries visible without duplicate host entries", () => {
    const appEntries = screen.slice(
      screen.indexOf("const SIDEBAR_SECTION_ITEMS"),
      screen.indexOf("interface HostSectionItem"),
    );
    const hostEntries = screen.slice(
      screen.indexOf("const HOST_SECTION_ITEMS"),
      screen.indexOf("function renderHostSettingsContent"),
    );
    for (const section of ["hosts", "sidebar", "chat", "layout", "editor", "diagnostics"]) {
      expect(appEntries).toContain(`id: "${section}"`);
    }
    for (const section of [
      "voice",
      "devices",
      "agents",
      "connections",
      "host",
      "system-processes",
    ]) {
      expect(hostEntries).toContain(`id: "${section}"`);
    }
    for (const alias of ["agent-profiles", "daemon", "pair-device", "processes"]) {
      expect(hostEntries).not.toContain(`id: "${alias}"`);
      expect(screen).toContain(`case "${alias}":`);
    }
  });

  it("opens the legacy process entry on the merged management tab", () => {
    expect(screen).toContain(
      '<SystemProcessesScreen serverId={view.serverId} initialTab="managed" />',
    );
    expect(screen).not.toContain("<ProcessManagementScreen");
  });

  it("gives canonical host and provider detail pages their parent headers", () => {
    expect(screen).toContain('title: t("settings.sections.hosts")');
    expect(screen).toContain('title: t("settings.hostSections.providers")');
  });

  it("does not offer the removed legacy terminal implementation", () => {
    expect(screen).not.toContain("useLegacyTerminalRenderer");
    expect(screen).toContain("<DiagnosticsSection");
  });
});
