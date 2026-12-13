import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import type { PersonaTransport } from "./rpc";

const state = vi.hoisted(() => ({
  connected: true,
  supported: true,
  push: vi.fn(),
  client: {
    supportsPersonaParity: vi.fn(),
    personaQuery: vi.fn<PersonaTransport["personaQuery"]>(),
    personaMutate: vi.fn<PersonaTransport["personaMutate"]>(),
  },
}));
vi.mock("expo-router", () => ({ useRouter: () => ({ push: state.push }) }));
vi.mock("@/navigation/host-route-context", () => ({ useHostRouteServerId: () => "host1" }));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: vi.fn(),
  useHosts: () => [],
  useHostRuntimeSnapshot: () => null,
  useHostRuntimeAgentDirectoryStatus: () => "ready",
  useHostRuntimeIsDirectoryLoading: () => false,
  useHostRuntimeConnectionStatus: () => "online",
  useHostRuntimeConnectionStatuses: () => [],
  useHostRuntimeLastError: () => null,
  useHostRuntimeHelloRejection: () => null,
  useHostRegistryStatus: () => "ready",
  useHostRegistryLoaded: () => true,
  useHostConfirmation: () => ({}),
  useHostMutations: () => ({}),
  getHostRuntimeConnectionStatusSince: () => null,
  isHostRuntimeConnected: () => state.connected,
  isHostRuntimeDirectoryLoading: () => false,
  hasConfiguredLocalDaemonOverride: () => false,
  readInitialDaemonConnectionHint: () => null,
  useHostRuntimeClient: () => state.client,
  useHostRuntimeIsConnected: () => state.connected,
}));
vi.mock("@/hooks/use-aggregated-agents", () => ({
  useAggregatedAgents: () => ({
    agents: [
      { id: "original", title: "主助手", serverId: "host1", pendingPermissionCount: 2 },
      { id: "wrong-host", title: "别的主机助手", serverId: "host2", pendingPermissionCount: 9 },
    ],
  }),
}));
beforeEach(() => {
  state.connected = true;
  state.supported = true;
  state.push.mockClear();
  state.client.personaQuery.mockReset().mockImplementation(async (_module, op) => {
    if (op === "capabilities") return { storage: true };
    return [];
  });
  state.client.supportsPersonaParity.mockImplementation(() => state.supported);
});
afterEach(cleanup);

async function mountRoute() {
  const { default: Route } = await import("../app/h/[serverId]/persona");
  render(<Route />);
}
test("disconnected host cannot issue Persona RPCs and returns to the unchanged workspace", async () => {
  state.connected = false;
  await mountRoute();
  await screen.findByText("主机未连接");
  await act(async () => userEvent.click(screen.getByRole("button", { name: "返回工作区" })));
  expect(state.client.personaQuery).not.toHaveBeenCalled();
  expect(state.push).toHaveBeenCalledWith({
    pathname: "/h/[serverId]",
    params: { serverId: "host1" },
  });
});
test("old daemon protocol is explicitly unsupported without issuing new operations", async () => {
  state.supported = false;
  await mountRoute();
  await screen.findByText(/此主机不支持 Persona/);
  expect(state.client.personaQuery).not.toHaveBeenCalled();
});
test("capability failure retries and original permission navigation stays on the selected host", async () => {
  state.client.personaQuery.mockRejectedValueOnce(
    Object.assign(new Error("主机权限不足"), { code: "FORBIDDEN" }),
  );
  await mountRoute();
  await screen.findByText(/FORBIDDEN.*主机权限不足/);
  await act(async () => userEvent.click(screen.getByRole("button", { name: "重试连接" })));
  await screen.findByText("待审批权限 2 项");
  expect(screen.queryByText("别的主机助手")).toBeNull();
  await act(async () =>
    userEvent.click(screen.getByRole("button", { name: "处理原会话待审批权限" })),
  );
  expect(state.push).toHaveBeenCalledWith({
    pathname: "/h/[serverId]/agent/[agentId]",
    params: { serverId: "host1", agentId: "original" },
  });
});
