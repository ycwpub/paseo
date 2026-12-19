import React, { useEffect, useMemo, useState } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { ScrollView, useWindowDimensions } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import type {
  ArkConnection,
  ArkConnectionOperation,
  ArkConnectionResult,
} from "@getpaseo/protocol/ark-models";
import { i18n } from "@/i18n/i18next";
import { ApiProviderDetailPage } from "./api-provider-detail-page";
import { useArkSettingsView } from "./ark-settings-view";
import { ArkConnections } from "./ark-connections";
import { buildArkPageRoute } from "./ark-page-route";

const state = vi.hoisted(() => ({
  manage: vi.fn(),
  refresh: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  connections: {} as Record<string, ArkConnection>,
  navigate: undefined as undefined | ((route: string) => void),
  agentSupported: true,
  params: {} as Record<"apiPage" | "modelId" | "agent" | "create", string | undefined>,
}));
vi.mock("expo-router", () => ({
  router: { push: state.push, replace: state.replace, dismissTo: state.back },
  useLocalSearchParams: () => state.params,
}));
vi.mock("./provider-detail-page", () => ({ ProviderDetailPage: () => null }));
vi.mock("@/contexts/toast-api-context", async (original) => ({
  ...(await original<typeof import("@/contexts/toast-api-context")>()),
  useToast: () => ({ show: vi.fn(), error: vi.fn() }),
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_: string, feature: string) =>
    feature !== "modelAgentSettings" || state.agentSupported,
  useHostFeatureAvailability: () => true,
  useHostFeatureMap: (serverIds: readonly string[]) =>
    new Map(serverIds.map((serverId) => [serverId, true])),
  useHostFeatureAvailabilityMap: (serverIds: readonly string[]) =>
    new Map(serverIds.map((serverId) => [serverId, true])),
  hostSupportsFeature: () => true,
  selectHostFeature: () => true,
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({
    config: { providers: {}, arkConnections: state.connections },
    isLoading: false,
  }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ refresh: state.refresh }),
}));
vi.mock("@/runtime/host-runtime", () => ({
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
  useHostRuntimeClient: () => ({ manageArkConnection: state.manage }),
  useHostRuntimeIsConnected: () => true,
  useHosts: () => [{ serverId: "isolated", label: "测试主机" }],
}));

const connection: ArkConnection = {
  id: "ark-stable",
  providerType: "ark",
  providerName: "团队 API",
  endpoint: "model-a",
  api_key: "TEAM_KEY",
  base_url: "https://example.com/v1",
  wire_api: "messages",
  agents: ["claude"],
  addTerminal: false,
  defaultModelId: "local-a",
  models: {
    "local-a": {
      endpoint: "model-a",
      name: "推理模型",
      metadata: { model: "doubao-seed-code-preview" },
      agents: ["claude"],
    },
    "local-b": { endpoint: "model-b", name: "代码模型", agents: [] },
  },
};
const result: ArkConnectionResult = {
  connections: {},
  providerIds: [],
  saved: true,
  diagnostic: {
    credential: { envVar: "TEAM_KEY", status: "available" },
    agents: [],
    warnings: [],
    verified: false,
  },
};
const contentStyle = { padding: 24 };

function Harness({ initial }: { initial: string }) {
  const [location, setLocation] = useState(initial);
  const { height } = useWindowDimensions();
  const scrollStyle = useMemo(() => ({ height, width: "100%" as const }), [height]);
  useEffect(() => {
    state.navigate = setLocation;
    return () => {
      state.navigate = undefined;
    };
  }, []);
  const url = new URL(location, "http://localhost");
  const provider = url.pathname.split("/")[5];
  state.params = {
    apiPage: url.searchParams.get("apiPage") ?? undefined,
    modelId: url.searchParams.get("modelId") ?? undefined,
    agent: url.searchParams.get("agent") ?? undefined,
    create: url.searchParams.get("create") ?? undefined,
  };
  const view = useArkSettingsView({
    kind: "provider",
    serverId: "isolated",
    providerId: provider ? decodeURIComponent(provider) : "",
  });
  return (
    <ScrollView style={scrollStyle} contentContainerStyle={contentStyle}>
      {provider ? (
        <ApiProviderDetailPage
          key={location}
          serverId="isolated"
          provider={decodeURIComponent(provider)}
          apiPage={view.kind === "provider" ? view.apiPage : undefined}
          onBack={state.back}
        />
      ) : (
        <ArkConnections serverId="isolated" />
      )}
    </ScrollView>
  );
}
function mount(initial: string = buildArkPageRoute("isolated", connection.id)) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SafeAreaProvider>
        <Harness initial={initial} />
      </SafeAreaProvider>
    </QueryClientProvider>,
  );
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await page.viewport(1100, 900);
  await i18n.changeLanguage("zh-CN");
  vi.clearAllMocks();
  state.agentSupported = true;
  state.connections = { [connection.id]: structuredClone(connection) };
  state.refresh.mockResolvedValue(undefined);
  for (const navigate of [state.push, state.replace, state.back])
    navigate.mockImplementation((route) => state.navigate?.(route));
  state.manage.mockImplementation(async (operation: ArkConnectionOperation) => {
    if (operation.action === "save") {
      const next = {
        ...operation.connection!,
        id: operation.connection!.id ?? "ark-created",
      } as ArkConnection;
      state.connections = { ...state.connections, [next.id]: next };
      return { ...result, connectionId: next.id, connections: state.connections };
    }
    if (operation.action === "remove-agent") {
      const next = structuredClone(state.connections[operation.connectionId!]);
      const model = next.models![operation.modelId!];
      model.agents = model.agents!.filter((agent) => agent !== operation.agent);
      if (model.agentSettings) delete model.agentSettings[operation.agent!];
      state.connections = { ...state.connections, [next.id]: next };
      return { ...result, connectionId: next.id, connections: state.connections };
    }
    return { ...result, saved: false };
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("renders two independent sections and navigates provider → model → Agent without editor dialogs", async () => {
  mount();
  const identity = within(screen.getByTestId("ark-model-identity-local-a"));
  expect(identity.getByText("Endpoint 接入点：model-a")).toBeVisible();
  expect(identity.getByText("模型名称（API 返回）：doubao-seed-code-preview")).toBeVisible();
  expect(identity.getByText("展示名：推理模型")).toBeVisible();
  expect(
    within(screen.getByTestId("ark-model-identity-local-b")).getByText(
      "模型名称（API 返回）：尚未获取，请测试模型后查看。",
    ),
  ).toBeVisible();
  expect(
    screen.getByTestId("ark-provider-sheet").contains(screen.getByTestId("ark-page-models")),
  ).toBe(false);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByTestId("model-proxy-mode")).toBeNull();
  await page.getByTestId("edit-model-local-a").click();
  await expect.element(page.getByTestId("ark-page-agents")).toBeVisible();
  expect(
    screen.getByTestId("ark-model-sheet").contains(screen.getByTestId("ark-page-agents")),
  ).toBe(false);
  expect(screen.queryByTestId("ark-provider-sheet")).toBeNull();
  await page.screenshot({ path: "/tmp/paseo-api-model-page-wide.png", fullPage: true });
  await page.getByTestId("ark-edit-agent-claude").click();
  await expect.element(page.getByTestId("model-proxy-mode")).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
  await page.screenshot({ path: "/tmp/paseo-api-agent-page-wide.png", fullPage: true });
  await page.getByTestId("ark-terminal").click();
  await page.getByTestId("ark-save").click();
  await expect.element(page.getByTestId("ark-page-agents")).toBeVisible();
  expect(
    state.connections[connection.id].models!["local-a"].agentSettings?.claude?.addTerminal,
  ).toBe(true);
  expect(state.connections[connection.id].models!["local-b"]).toEqual(
    connection.models!["local-b"],
  );
  await page.getByTestId("ark-page-back").click();
  await expect.element(page.getByTestId("ark-page-models")).toBeVisible();
  await page.viewport(1100, 1050);
  await page.screenshot({ path: "/tmp/paseo-api-provider-page-wide.png", fullPage: true });
});
it("shows saved gateway aliases as missing API names until a model test returns its identity", async () => {
  const model = state.connections[connection.id].models!["local-a"];
  model.metadata = {
    model: connection.id + "/" + model.endpoint,
    source: "response",
  };
  model.name = "DeepSeek 展示名";
  mount();
  const identity = within(screen.getByTestId("ark-model-identity-local-a"));
  expect(identity.getByText("模型名称（API 返回）：尚未获取，请测试模型后查看。")).toBeVisible();
  expect(identity.getByText("展示名：DeepSeek 展示名")).toBeVisible();
  expect(state.manage).not.toHaveBeenCalled();
  await page.getByTestId("edit-model-local-a").click();
  expect(screen.getByTestId("ark-metadata-model").textContent).toBe("尚未获取，请测试模型后查看。");
  state.manage.mockResolvedValueOnce({
    ...result,
    saved: false,
    diagnostic: {
      ...result.diagnostic!,
      verified: true,
      model: { model: "deepseek-v4-1-flash-260910", source: "response" },
    },
  });
  await page.getByTestId("ark-test").click();
  await expect
    .element(page.getByTestId("ark-metadata-model"))
    .toHaveTextContent("deepseek-v4-1-flash-260910");
});

it("creates provider and model on routes with real saved identities", async () => {
  mount("/settings/hosts/isolated/providers");
  await page.getByTestId("ark-connections-add").click();
  await expect.element(page.getByTestId("ark-api_key")).toBeVisible();
  expect(screen.getByTestId("ark-add-model-new").getAttribute("aria-disabled")).toBe("true");
  await page.getByTestId("ark-api_key").fill("TEAM_KEY");
  await page.getByTestId("ark-providerName").fill("新提供方");
  await page.getByTestId("ark-save").click();
  await expect.element(page.getByTestId("ark-add-model-ark-created")).toBeVisible();
  expect(state.replace).toHaveBeenCalledWith(buildArkPageRoute("isolated", "ark-created"));
  await page.getByTestId("ark-add-model-ark-created").click();
  await page.getByTestId("ark-endpoint").fill("new-model");
  await page.getByTestId("ark-save").click();
  await expect.element(page.getByTestId("ark-add-agent")).toBeVisible();
  expect(state.replace).toHaveBeenLastCalledWith(
    buildArkPageRoute("isolated", "ark-created", { kind: "model", modelId: "new-model" }),
  );
  await page.getByTestId("ark-add-agent").click();
  expect(screen.getByTestId("ark-terminal").getAttribute("aria-checked")).toBe("false");
});
it("deletes only one Agent through confirmation and refreshes its list", async () => {
  mount(buildArkPageRoute("isolated", connection.id, { kind: "model", modelId: "local-a" }));
  await page.getByTestId("ark-delete-agent-claude").click();
  await page.getByTestId("management-delete-confirm").click();
  await waitFor(() => expect(screen.queryByTestId("ark-agent-row-claude")).toBeNull());
  expect(state.connections[connection.id].models!["local-a"].agents).toEqual([]);
  expect(state.connections[connection.id].models!["local-b"]).toEqual(
    connection.models!["local-b"],
  );
  expect(state.refresh).toHaveBeenCalledOnce();
});
it("preserves edited fields on save failure and renders unavailable selections without creation", async () => {
  state.manage.mockRejectedValueOnce(new Error("Ark connection changed on disk; reload and retry"));
  const view = mount();
  await page.getByTestId("ark-providerName").fill("未保存名称");
  await page.getByTestId("ark-save").click();
  await expect.element(page.getByTestId("ark-error")).toBeVisible();
  expect((screen.getByTestId("ark-providerName") as HTMLInputElement).value).toBe("未保存名称");
  expect(state.replace).not.toHaveBeenCalled();
  view.unmount();
  mount(buildArkPageRoute("isolated", connection.id, { kind: "model", modelId: "deleted" }));
  await expect.element(page.getByTestId("ark-page-notice")).toBeVisible();
  expect(screen.queryByTestId("ark-endpoint")).toBeNull();
});
it("fits a narrow screen and gates older Agent hosts", async () => {
  await page.viewport(390, 844);
  state.connections[connection.id].models!["local-a"].endpoint =
    "ep-20261214193227-fjkqw-with-a-long-endpoint-identifier";
  state.connections[connection.id].models!["local-b"].name = undefined;
  mount();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  const identity = within(screen.getByTestId("ark-model-identity-local-b"));
  expect(identity.getByText("展示名：未设置")).toBeVisible();
  await expect.element(page.getByTestId("ark-page-models")).toBeVisible();
  await page.viewport(390, 1200);
  await page.screenshot({ path: "/tmp/paseo-api-provider-page-narrow.png", fullPage: true });
  await page.viewport(390, 844);
  await page.getByTestId("edit-model-local-a").click();
  await expect.element(page.getByTestId("ark-page-agents")).toBeVisible();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  await page.getByTestId("ark-edit-agent-claude").click();
  await expect.element(page.getByTestId("model-proxy-mode")).toBeVisible();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  cleanup();
  state.agentSupported = false;
  mount(buildArkPageRoute("isolated", connection.id, { kind: "model", modelId: "local-a" }));
  expect(screen.getByTestId("ark-add-agent").getAttribute("aria-disabled")).toBe("true");
  expect(state.manage).not.toHaveBeenCalled();
});
