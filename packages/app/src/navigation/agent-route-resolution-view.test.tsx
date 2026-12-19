// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { AgentRouteResolutionView } from "./agent-route-resolution-view";

vi.mock("@/components/headers/menu-header", () => ({
  MenuHeader: () => <div data-testid="menu-header" />,
}));
vi.mock("@/hosts/host-refusal-alert", () => ({
  HostRefusalEmptyState: () => null,
}));

beforeEach(async () => {
  await i18n.changeLanguage("zh-CN");
});
afterEach(cleanup);

const OFFLINE_WAITING_RESOLUTION = {
  kind: "waitingForHost" as const,
  connectionStatus: "offline" as const,
};

it("keeps the menu shell and cached-session entry visible while waiting for an offline host", () => {
  render(
    <AgentRouteResolutionView
      serverId="host-a"
      resolution={OFFLINE_WAITING_RESOLUTION}
      hostName="Laptop"
      lastHostError={null}
      onRetry={vi.fn()}
      onManageHost={vi.fn()}
      onOpenSessions={vi.fn()}
      onBack={vi.fn()}
    />,
  );

  expect(screen.getByTestId("menu-header")).toBeTruthy();
  expect(screen.getByTestId("agent-route-waiting-for-host")).toBeTruthy();
  expect(screen.getByTestId("agent-cached-sessions-action")).toBeTruthy();
});
