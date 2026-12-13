import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
const state = vi.hoisted(() => ({ pathname: "/h/current/workspace/w1", push: vi.fn() }));
vi.mock("expo-router", () => ({ router: { push: state.push }, usePathname: () => state.pathname }));
vi.mock("@/runtime/host-runtime", () => ({ useHosts: () => [{ serverId: "fallback" }] }));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useActiveWorkspaceSelection: () => ({ serverId: "last-workspace" }),
}));
afterEach(cleanup);
test("sidebar entry opens the current host without changing workspace restoration", async () => {
  const { SidebarPersonaRow } = await import("./sidebar-entry");
  const before = vi.fn();
  render(<SidebarPersonaRow onBeforeNavigate={before} />);
  fireEvent.click(screen.getByRole("button", { name: "个人助手" }));
  expect(before).toHaveBeenCalledOnce();
  expect(state.push).toHaveBeenCalledWith({
    pathname: "/h/[serverId]/persona",
    params: { serverId: "current" },
  });
});
