import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import type { ArkConnection, ArkConnectionResult } from "@getpaseo/protocol/ark-models";
import { i18n } from "@/i18n/i18next";
import { daemonConfigQueryKey } from "@/data/daemon-config";
import { ArkConnectionSheet } from "./ark-connection-sheet";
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

function openSheet(connection?: ArkConnection) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const saved = vi.fn();
  const close = vi.fn();
  const sheet = (visible: boolean) => (
    <QueryClientProvider client={client}>
      <SafeAreaProvider>
        <ArkConnectionSheet
          serverId="isolated"
          visible={visible}
          connection={connection}
          onClose={close}
          onSaved={saved}
        />
      </SafeAreaProvider>
    </QueryClientProvider>
  );
  const view = render(sheet(true));
  fireEvent.change(screen.getByTestId("ark-endpoint"), { target: { value: "ep-browser" } });
  fireEvent.change(screen.getByTestId("ark-api_key"), {
    target: { value: "PASEO_ARK_BROWSER_KEY" },
  });
  return { ...view, client, saved, close, sheet };
}

const catalogHeader = { title: "Provider catalog" };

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
  await expect.element(page.getByTestId("ark-endpoint")).toBeVisible();
  await act(async () => {
    await page.getByTestId("ark-endpoint").fill("ep-nested");
  });
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(screen.queryByTestId("ark-endpoint")).toBeNull());
  await expect.element(page.getByTestId("provider-catalog-add-ark")).toBeVisible();
  expect(close).not.toHaveBeenCalled();
});

it("renders actual controls and submits a host check without claiming a model test", async () => {
  state.manage.mockResolvedValue({
    ...result,
    diagnostic: { ...result.diagnostic, verified: false, model: undefined },
  });
  openSheet();
  expect(screen.getByTestId("ark-connection-sheet")).toBeTruthy();
  expect(screen.getByText("Current host: Isolated Ark host")).toBeTruthy();
  expect((screen.getByTestId("ark-base_url") as HTMLInputElement).value).toBe(
    "https://ark-cn-beijing.bytedance.net/api/v3",
  );
  expect(screen.getByTestId("ark-wire_api").textContent).toContain("responses");
  expect(screen.getByTestId("ark-agent-codex").getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByTestId("ark-agent-claude"));
  fireEvent.click(screen.getByTestId("ark-terminal"));
  fireEvent.click(screen.getByTestId("ark-check"));
  await waitFor(() => expect(screen.getByTestId("ark-diagnostic")).toBeTruthy());
  expect(state.manage).toHaveBeenCalledWith({
    action: "check",
    connection: expect.objectContaining({
      endpoint: "ep-browser",
      api_key: "PASEO_ARK_BROWSER_KEY",
      wire_api: "responses",
      agents: ["codex", "claude"],
      addTerminal: true,
    }),
  });
  expect(screen.getByText("Model not tested")).toBeTruthy();
  expect(screen.queryByText("Model test passed")).toBeNull();
  expect(state.refresh).not.toHaveBeenCalled();
});

it("localizes real model diagnostics in Chinese and invalidates them on input changes", async () => {
  await i18n.changeLanguage("zh-CN");
  openSheet();
  fireEvent.click(screen.getByTestId("ark-test"));
  await waitFor(() => expect(screen.getByText("模型测试通过")).toBeTruthy());
  const diagnostic = screen.getByTestId("ark-diagnostic").textContent;
  expect(diagnostic).toContain("智能体运行时尚未验证");
  expect(diagnostic).toContain("本地预算，非已验证容量");
  expect(diagnostic).not.toContain("native tool execution");
  fireEvent.change(screen.getByTestId("ark-endpoint"), { target: { value: "ep-edited" } });
  expect(screen.queryByTestId("ark-diagnostic")).toBeNull();
  expect((screen.getByTestId("ark-api_key") as HTMLInputElement).value).toBe(
    "PASEO_ARK_BROWSER_KEY",
  );
});

it("refreshes daemon settings and providers after saving from the real sheet", async () => {
  state.manage.mockResolvedValue({ ...result, saved: true, providerIds: ["ark-codex"] });
  const { client, saved } = openSheet();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  fireEvent.click(screen.getByTestId("ark-save"));
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(invalidate).toHaveBeenCalledWith({ queryKey: daemonConfigQueryKey("isolated") });
  expect(state.refresh).toHaveBeenCalledOnce();
  expect(saved).toHaveBeenCalledWith(expect.objectContaining({ saved: true }));
});

it("removes the portal and ignores a model test completing after dismissal", async () => {
  let resolve: (value: ArkConnectionResult) => void = () => {};
  state.manage.mockImplementation(
    () =>
      new Promise<ArkConnectionResult>((done) => {
        resolve = done;
      }),
  );
  const view = openSheet();
  fireEvent.click(screen.getByTestId("ark-test"));
  await waitFor(() => expect(state.manage).toHaveBeenCalledOnce());
  view.rerender(view.sheet(false));
  expect(screen.queryByTestId("ark-connection-sheet")).toBeNull();
  await act(async () => resolve(result));
  expect(screen.queryByTestId("ark-diagnostic")).toBeNull();
  expect(view.saved).not.toHaveBeenCalled();
  view.rerender(view.sheet(true));
  expect((screen.getByTestId("ark-endpoint") as HTMLInputElement).value).toBe("");
  expect(screen.queryByTestId("ark-diagnostic")).toBeNull();
});

it("prefills an existing connection and saves its stable id through actual controls", async () => {
  state.manage.mockResolvedValue({ ...result, saved: true });
  openSheet({
    id: "ark-stable",
    endpoint: "ep-browser",
    api_key: "PASEO_ARK_BROWSER_KEY",
    base_url: "http://localhost:18884/v3",
    wire_api: "messages",
    agents: ["claude", "traecli"],
    addTerminal: true,
    name: "Existing team model",
    contextWindow: 64000,
  });
  expect(screen.getByText("Edit Ark connection")).toBeTruthy();
  expect(screen.getByTestId("ark-wire_api").textContent).toContain("messages");
  expect((screen.getByTestId("ark-name") as HTMLInputElement).value).toBe("Existing team model");
  expect((screen.getByTestId("ark-contextWindow") as HTMLInputElement).value).toBe("64000");
  expect(screen.getByTestId("ark-agent-claude").getAttribute("aria-checked")).toBe("true");
  expect(screen.getByTestId("ark-agent-codex").getAttribute("aria-checked")).toBe("false");
  fireEvent.click(screen.getByTestId("ark-save"));
  await waitFor(() => expect(state.refresh).toHaveBeenCalledOnce());
  expect(state.manage).toHaveBeenCalledWith({
    action: "save",
    connection: expect.objectContaining({
      id: "ark-stable",
      wire_api: "messages",
      agents: ["claude", "traecli"],
      addTerminal: true,
      contextWindow: 64000,
    }),
  });
});

it("renders a localized disk conflict and preserves the edited inputs", async () => {
  state.manage.mockRejectedValue(new Error("Ark connection changed on disk; reload and retry"));
  const { saved } = openSheet();
  fireEvent.change(screen.getByTestId("ark-name"), { target: { value: "Keep this name" } });
  fireEvent.click(screen.getByTestId("ark-save"));
  await waitFor(() =>
    expect(screen.getByTestId("ark-error").textContent).toContain(
      "The connection or its managed entries changed. Reload settings and retry.",
    ),
  );
  expect((screen.getByTestId("ark-endpoint") as HTMLInputElement).value).toBe("ep-browser");
  expect((screen.getByTestId("ark-api_key") as HTMLInputElement).value).toBe(
    "PASEO_ARK_BROWSER_KEY",
  );
  expect((screen.getByTestId("ark-name") as HTMLInputElement).value).toBe("Keep this name");
  expect(saved).not.toHaveBeenCalled();
  await new Promise((resolve) => window.setTimeout(resolve, 250));
  await page.screenshot({ path: "/tmp/paseo-ark-ui-sheet-conflict.png", fullPage: true });
});
