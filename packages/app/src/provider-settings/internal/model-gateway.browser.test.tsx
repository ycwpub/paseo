import React, { act, useCallback, useState } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { ArkConnectionSchema } from "@getpaseo/protocol/ark-models";
import { ModelGatewayPanel } from "./model-gateway-panel";
import { ModelProxyFields } from "./model-proxy-fields";
import { initialArkProviderValues } from "./ark-provider-form";
const fixture = vi.hoisted(() => ({
  request: vi.fn(),
  supported: true,
  connected: true,
  config: { arkConnections: {} as Record<string, unknown> },
}));
const client = { requestModelGateway: fixture.request };
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: () => fixture.supported,
  useHostFeatureAvailability: () => fixture.supported,
  useHostFeatureMap: () => new Map(),
  useHostFeatureAvailabilityMap: () => new Map(),
  hostSupportsFeature: () => fixture.supported,
  selectHostFeature: () => fixture.supported,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => client,
  useHostRuntimeIsConnected: () => fixture.connected,
  getHostRuntimeStore: () => null,
  useHostRuntimeConnectionStatus: () => "connected",
  useHostRuntimeConnectionStatuses: () => ({}),
  useHostRuntimeSnapshot: () => null,
  useHostRuntimeLastError: () => null,
  useHostRuntimeHelloRejection: () => null,
  useHostRuntimeIsDirectoryLoading: () => false,
  useHostRegistryStatus: () => "ready",
  useHostRegistryLoaded: () => true,
  useHostConfirmation: () => null,
  useHostMutations: () => ({}),
  useHostRuntimeAgentDirectoryStatus: () => "ready",
  getHostRuntimeConnectionStatusSince: () => null,
  useHosts: () => [],
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: fixture.config }),
}));
vi.mock("@/plugins/text-assist", () => ({ HostTextAssistControl: () => null }));
const provider = ArkConnectionSchema.parse({
  id: "ark-example",
  providerName: "Provider A",
  api_key: "MODEL_KEY",
  base_url: "https://provider.example/v1",
  endpoint: "model",
  agents: ["claude"],
});
const absent = {
  stage: "absent",
  port: undefined,
  providerIds: [],
  running: false,
  supported: true,
  directory: "/independent",
};
function mount(element: React.ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <SafeAreaProvider>{element}</SafeAreaProvider>
    </QueryClientProvider>,
  );
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await page.viewport(1100, 1500);
  vi.clearAllMocks();
  fixture.supported = true;
  fixture.connected = true;
  fixture.config = { arkConnections: { [provider.id]: provider } };
  fixture.request.mockResolvedValue({ result: absent, error: null });
});
afterEach(cleanup);
it("installs selected providers at the chosen port and surfaces background progress", async () => {
  mount(<ModelGatewayPanel serverId="test" />);
  await page.getByRole("button", { name: "管理代理" }).click();
  await waitFor(() => expect(fixture.request).toHaveBeenCalledWith({ type: "status" }));
  await page.getByTestId("model-gateway-port").fill("4600");
  await page.getByRole("checkbox", { name: "Provider A" }).click();
  fixture.request.mockImplementation(async (action) => ({
    result:
      action.type === "install"
        ? { ...absent, stage: "python", port: 4600, providerIds: [provider.id] }
        : absent,
    error: null,
  }));
  await page.getByTestId("model-gateway-install").click();
  await waitFor(() =>
    expect(fixture.request).toHaveBeenCalledWith({
      type: "install",
      port: 4600,
      providerIds: [provider.id],
    }),
  );
  expect(screen.getByText(/准备 Python 环境/)).toBeTruthy();
  expect(
    (screen.getByTestId("model-gateway-install") as HTMLElement).getAttribute("aria-disabled"),
  ).toBe("true");
  await page.screenshot({ path: "/tmp/paseo-model-gateway-install.png", fullPage: true });
});
it("restores saved installation inputs and sends start/stop through the host", async () => {
  fixture.request.mockResolvedValue({
    result: { ...absent, stage: "ready", port: 4500, providerIds: [provider.id] },
    error: null,
  });
  mount(<ModelGatewayPanel serverId="test" />);
  await page.getByRole("button", { name: "管理代理" }).click();
  await waitFor(() =>
    expect((screen.getByTestId("model-gateway-port") as HTMLInputElement).value).toBe("4500"),
  );
  await page.getByRole("button", { name: "启动", exact: true }).click();
  await waitFor(() => expect(fixture.request).toHaveBeenCalledWith({ type: "start" }));
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await waitFor(() => expect(fixture.request).toHaveBeenCalledWith({ type: "stop" }));
});
it("gates unsupported hosts without sending unknown actions", async () => {
  fixture.supported = false;
  mount(<ModelGatewayPanel serverId="test" />);
  await page.getByRole("button", { name: "管理代理" }).click();
  expect(screen.getByText(/当前主机需要升级/)).toBeTruthy();
  expect(fixture.request).not.toHaveBeenCalled();
});
function ExternalFields() {
  const [values, setValues] = useState({
    ...initialArkProviderValues(provider),
    proxyMode: "external" as const,
  });
  const change = useCallback(
    (key: string, value: unknown) => setValues((previous) => ({ ...previous, [key]: value })),
    [],
  );
  return <ModelProxyFields values={values} change={change} serverId="test" disabled={false} />;
}
it("accepts an external IP/domain address and a separate gateway key", async () => {
  mount(<ExternalFields />);
  await page.getByTestId("model-proxy-url").fill("https://gateway.example:8443/api/v1");
  await page.getByTestId("model-proxy-key").fill("EXTERNAL_GATEWAY_KEY");
  expect((screen.getByTestId("model-proxy-url") as HTMLInputElement).value).toBe(
    "https://gateway.example:8443/api/v1",
  );
  expect((screen.getByTestId("model-proxy-key") as HTMLInputElement).value).toBe(
    "EXTERNAL_GATEWAY_KEY",
  );
  await page.screenshot({ path: "/tmp/paseo-model-gateway-external.png", fullPage: true });
});

function HostSwitcher() {
  const [host, setHost] = useState("old");
  const switchHost = useCallback(() => setHost("new"), []);
  return (
    <>
      <button type="button" onClick={switchHost}>
        切换主机
      </button>
      <ModelGatewayPanel serverId={host} />
    </>
  );
}
it("ignores a late status response after switching to a different host", async () => {
  let finish!: (value: unknown) => void;
  fixture.request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  fixture.request.mockResolvedValue({ result: { ...absent, directory: "/new-host" }, error: null });
  mount(<HostSwitcher />);
  await act(async () => {
    await page.getByRole("button", { name: "管理代理" }).click();
  });
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  await act(async () => {
    await page.getByRole("button", { name: "切换主机" }).click();
  });
  await act(async () => {
    await page.getByRole("button", { name: "管理代理" }).click();
  });
  await waitFor(() => expect(screen.getByText("独立目录：/new-host")).toBeTruthy());
  await act(async () => {
    finish({ result: { ...absent, directory: "/stale-host" }, error: null });
  });
  expect(screen.queryByText("独立目录：/stale-host")).toBeNull();
  expect(screen.getByText("独立目录：/new-host")).toBeTruthy();
});
