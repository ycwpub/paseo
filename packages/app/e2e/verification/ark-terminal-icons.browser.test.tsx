import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { View, Text } from "react-native";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { getTerminalProfileIcon } from "@/components/ark-terminal-profile-icon";
import { DropdownMenu, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { WorkspaceNewTabMenuContent } from "../../src/screens/workspace/workspace-new-tab-menu";
import { i18n } from "@/i18n/i18next";

const agents = ["codex", "claude", "traecli"] as const;
const labels = ["Codex · ark", "Claude Code · ark · deepseek-v4-1-flash", "TRAE CLI · ark"];
const profiles = agents.map((agent, index) => ({
  id: `ark-team-${agent}-terminal`,
  name: labels[index],
  command: "node",
  arkConnectionId: "ark-team",
}));
const menuStyle = { padding: 24 };
const panePanelKinds = ["terminal"] as const;

vi.mock("@/workspace-tabs/launcher", () => ({
  useWorkspaceTabLaunchCatalog: () => [
    {
      id: "terminal-profiles",
      label: "终端配置",
      items: profiles.map((profile) => ({
        id: `terminal-profile:${profile.id}`,
        label: profile.name,
        terminalIconKey: getTerminalProfileIcon(profile),
        disabled: false,
        panelKind: "terminal",
        launch: vi.fn(),
      })),
    },
  ],
}));
vi.mock("@/hooks/use-shortcut-keys", () => ({ useShortcutKeys: () => null }));

afterEach(cleanup);

it("renders provider artwork for previously saved Node-wrapped Ark terminal menu entries", async () => {
  await i18n.changeLanguage("zh-CN");
  for (const [index, profile] of profiles.entries())
    expect(getTerminalProfileIcon(profile)).toBe(agents[index]);
  await page.viewport(780, 460);
  render(
    <View style={menuStyle}>
      <DropdownMenu>
        <DropdownMenuTrigger testID="open-ark-terminals">
          <Text>新建终端</Text>
        </DropdownMenuTrigger>
        <WorkspaceNewTabMenuContent
          serverId="isolated"
          purpose="primary"
          host="main"
          panePanelKinds={panePanelKinds}
        />
      </DropdownMenu>
    </View>,
  );
  await page.getByTestId("open-ark-terminals").click();
  for (const [index, profile] of profiles.entries()) {
    const row = page.getByTestId(`workspace-new-tab-menu-terminal-profile:${profile.id}`);
    await expect.element(row).toBeVisible();
    const icon = screen
      .getByTestId(`workspace-new-tab-menu-terminal-profile:${profile.id}`)
      .querySelector("svg");
    expect(icon).not.toBeNull();
    expect(icon?.getAttribute("width")).toBe("14");
    expect(icon?.querySelector("path")).not.toBeNull();
    expect(getTerminalProfileIcon(profile)).toBe(agents[index]);
  }
  await page.screenshot({ path: "/tmp/paseo-ark-terminal-icons.png", fullPage: true });
});
