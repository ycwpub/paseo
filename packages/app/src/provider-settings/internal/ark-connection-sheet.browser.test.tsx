import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import type { ArkConnection, ArkConnectionResult } from "@getpaseo/protocol/ark-models";
import { i18n } from "@/i18n/i18next";
import { daemonConfigQueryKey } from "@/data/daemon-config";
import { ArkProviderSheet } from "./ark-provider-sheet";
import { ArkModelSheet } from "./ark-model-sheet";
import { ArkCatalogEntry } from "./ark-catalog-entry";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";

vi.mock("@/contexts/toast-api-context", async (original) => ({
  ...(await original<typeof import("@/contexts/toast-api-context")>()),
  useToast: () => ({ show: vi.fn(), error: vi.fn() }),
}));

const state = vi.hoisted(() => ({ manage: vi.fn(), refresh: vi.fn() }));
vi.mock("@/runtime/host-features", async (original) => ({
  ...(await original<typeof import("@/runtime/host-features")>()),
  useHostFeature: () => true,
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: { providers: {}, arkConnections: {} }, patchConfig: vi.fn() }),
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
  useHosts: () => [{ serverId: "isolated", label: "Isolated Ark host" }],
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ refresh: state.refresh }),
}));

const result: ArkConnectionResult = {
  connections: {},
  providerIds: [],
  saved: false,
  diagnostic: {
    credential: { envVar: "PASEO_ARK_BROWSER_KEY", status: "available" },
    agents: [{ agent: "codex", status: "available" }],
    warnings: [
      "Agent CLI runtime and native tool execution must be verified separately.",
      "Using a conservative 128,000 token local budget; upstream context capacity is unverified.",
    ],
    verified: true,
    model: { model: "ep-browser", contextWindow: 128000, source: "local" },
  },
};

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await page.viewport(1100, 1600);
  vi.clearAllMocks();
  state.manage.mockResolvedValue(result);
  state.refresh.mockResolvedValue(undefined);
  await i18n.changeLanguage("en");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function openProviderSheet(connection?: ArkConnection) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const saved = vi.fn();
  const close = vi.fn();
  const view = render(
    <QueryClientProvider client={client}>
      <SafeAreaProvider>
        <ArkProviderSheet
          serverId="isolated"
          visible
          connection={connection}
          onClose={close}
          onSaved={saved}
        />
      </SafeAreaProvider>
    </QueryClientProvider>,
  );
  if (!connection)
    fireEvent.change(screen.getByTestId("ark-api_key"), {
      target: { value: "PASEO_ARK_BROWSER_KEY" },
    });
  return { ...view, client, saved, close };
}

function openModelSheet(connection: ArkConnection, modelId?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const saved = vi.fn();
  const close = vi.fn();
  const view = render(
    <QueryClientProvider client={client}>
      <SafeAreaProvider>
        <ArkModelSheet
          serverId="isolated"
          visible
          connection={connection}
          modelId={modelId}
          onClose={close}
          onSaved={saved}
        />
      </SafeAreaProvider>
    </QueryClientProvider>,
  );
  return { ...view, client, saved, close };
}

const catalogHeader = { title: "Provider catalog" };
const providerConnection: ArkConnection = {
  id: "ark-stable",
  endpoint: "ep-browser",
  api_key: "PASEO_ARK_BROWSER_KEY",
  base_url: "http://localhost:18884/v3",
  wire_api: "messages",
  agents: ["claude", "traecli"],
  addTerminal: true,
  defaultModelId: "local-browser",
  models: {
    "local-browser": { endpoint: "ep-browser", name: "Existing team model", agents: ["claude"] },
  },
};

it("opens above the real provider catalog and returns there on Escape", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const close = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <SafeAreaProvider>
        <AdaptiveModalSheet visible header={catalogHeader} onClose={close} testID="catalog-parent">
          <ArkCatalogEntry host="isolated" add={vi.fn()} close={close} busy={null} />
        </AdaptiveModalSheet>
      </SafeAreaProvider>
    </QueryClientProvider>,
  );
  await act(async () => {
    await page.getByTestId("provider-catalog-add-ark").click();
  });
  await expect.element(page.getByTestId("ark-api_key")).toBeVisible();
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(screen.queryByTestId("ark-api_key")).toBeNull());
  await expect.element(page.getByTestId("provider-catalog-add-ark")).toBeVisible();
  expect(close).not.toHaveBeenCalled();
});

it("renders provider controls and submits a host check without claiming a model test", async () => {
  state.manage.mockResolvedValue({
    ...result,
    diagnostic: { ...result.diagnostic, verified: false, model: undefined },
  });
  openProviderSheet();
  expect(screen.getByTestId("ark-provider-sheet")).toBeTruthy();
  expect(screen.getByText("Current host: Isolated Ark host")).toBeTruthy();
  expect((screen.getByTestId("ark-base_url") as HTMLInputElement).value).toBe(
    "https://ark-cn-beijing.bytedance.net/api/v3",
  );
  expect(screen.getByTestId("ark-wire_api").textContent).toContain("responses");
  fireEvent.click(screen.getByTestId("ark-terminal"));
  fireEvent.click(screen.getByTestId("ark-check"));
  await waitFor(() => expect(screen.getByTestId("ark-diagnostic")).toBeTruthy());
  expect(state.manage).toHaveBeenCalledWith({
    action: "check",
    connection: expect.objectContaining({
      api_key: "PASEO_ARK_BROWSER_KEY",
      wire_api: "responses",
      addTerminal: true,
    }),
  });
  expect(screen.getByText("Model not tested")).toBeTruthy();
  expect(state.refresh).not.toHaveBeenCalled();
});

it("localizes provider diagnostics in Chinese and invalidates them on input changes", async () => {
  await i18n.changeLanguage("zh-CN");
  openProviderSheet();
  fireEvent.click(screen.getByTestId("ark-check"));
  await waitFor(() => expect(screen.getByText("模型测试通过")).toBeTruthy());
  expect(screen.getByTestId("ark-diagnostic").textContent).toContain("本地预算，非已验证容量");
  expect(screen.getByTestId("ark-diagnostic").textContent).not.toContain("native tool execution");
  fireEvent.change(screen.getByTestId("ark-providerName"), { target: { value: "edited" } });
  expect(screen.queryByTestId("ark-diagnostic")).toBeNull();
});

it("refreshes daemon settings and providers after saving a provider", async () => {
  state.manage.mockResolvedValue({ ...result, saved: true, providerIds: ["ark-stable-codex"] });
  const view = openProviderSheet();
  const invalidate = vi.spyOn(view.client, "invalidateQueries");
  fireEvent.click(screen.getByTestId("ark-save"));
  await waitFor(() => expect(view.saved).toHaveBeenCalledOnce());
  expect(invalidate).toHaveBeenCalledWith({ queryKey: daemonConfigQueryKey("isolated") });
  expect(state.refresh).toHaveBeenCalledOnce();
});

it("prefills an existing provider and saves its stable id through actual controls", async () => {
  state.manage.mockResolvedValue({ ...result, saved: true });
  openProviderSheet(providerConnection);
  expect(screen.getByText("Edit Ark provider")).toBeTruthy();
  expect(screen.getByText("ark-stable")).toBeTruthy();
  expect(screen.getByTestId("ark-wire_api").textContent).toContain("messages");
  fireEvent.click(screen.getByTestId("ark-save"));
  await waitFor(() => expect(state.refresh).toHaveBeenCalledOnce());
  expect(state.manage).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "save",
      connection: expect.objectContaining({
        id: "ark-stable",
        wire_api: "messages",
        api_key: "PASEO_ARK_BROWSER_KEY",
      }),
    }),
  );
});

it("renders a localized disk conflict and preserves the edited provider inputs", async () => {
  state.manage.mockRejectedValue(new Error("Ark connection changed on disk; reload and retry"));
  const { saved } = openProviderSheet();
  fireEvent.change(screen.getByTestId("ark-providerName"), { target: { value: "Keep this name" } });
  fireEvent.click(screen.getByTestId("ark-save"));
  await waitFor(() =>
    expect(screen.getByTestId("ark-error").textContent).toContain(
      "The connection or its managed entries changed. Reload settings and retry.",
    ),
  );
  expect((screen.getByTestId("ark-api_key") as HTMLInputElement).value).toBe(
    "PASEO_ARK_BROWSER_KEY",
  );
  expect((screen.getByTestId("ark-providerName") as HTMLInputElement).value).toBe("Keep this name");
  expect(saved).not.toHaveBeenCalled();
  await new Promise((resolve) => window.setTimeout(resolve, 250));
  await page.screenshot({ path: "/tmp/paseo-ark-provider-sheet-conflict.png", fullPage: true });
});

it("renders model controls and tests the model", async () => {
  openModelSheet(providerConnection);
  expect(screen.getByTestId("ark-model-sheet")).toBeTruthy();
  expect((screen.getByTestId("ark-endpoint") as HTMLInputElement).value).toBe("ep-browser");
  expect(screen.getByTestId("ark-agent-claude").getAttribute("aria-checked")).toBe("true");
  fireEvent.change(screen.getByTestId("ark-endpoint"), { target: { value: "ep-browser" } });
  fireEvent.click(screen.getByTestId("ark-test"));
  await waitFor(() => expect(screen.getByTestId("ark-diagnostic")).toBeTruthy());
  expect(state.manage).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "test",
      connection: expect.objectContaining({ id: "ark-stable" }),
    }),
  );
  expect(state.refresh).not.toHaveBeenCalled();
});

it("prefills an existing model and saves its stable id through actual controls", async () => {
  state.manage.mockResolvedValue({ ...result, saved: true });
  openModelSheet(providerConnection, "local-browser");
  expect(screen.getByText("Edit Ark model")).toBeTruthy();
  expect((screen.getByTestId("ark-name") as HTMLInputElement).value).toBe("Existing team model");
  fireEvent.click(screen.getByTestId("ark-save"));
  await waitFor(() => expect(state.refresh).toHaveBeenCalledOnce());
  expect(state.manage).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "save",
      connection: expect.objectContaining({
        id: "ark-stable",
        defaultModelId: "local-browser",
      }),
    }),
  );
});
