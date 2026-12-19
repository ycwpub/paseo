import React, { act, useEffect, useState } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import { i18n } from "@/i18n/i18next";
import { ArkConnections } from "./ark-connections";
import { ArkProviderPage } from "./ark-provider-page";
import { buildArkPageRoute, parseArkPageParams } from "./ark-page-route";
import { ArkModelSheet } from "./ark-model-sheet";
import { ManagedProviderModels as ProviderModels } from "./managed-provider-models";
import type { ProviderEntry } from "./provider-config";
import { ModelPickerItemRow } from "@/components/model-browser-panes";
import { MODEL_PICKER_ROW_HEIGHT } from "@/components/model-browser";
import { ManagedProviderActions } from "./managed-provider-actions";
import {
  ManagementDeleteSheet,
  ManagementNameSheet,
  type ManagementDeleteTarget,
} from "./management-sheets";

const state = vi.hoisted(() => ({
  manage: vi.fn(),
  refresh: vi.fn(),
  patch: vi.fn(),
  toastError: vi.fn(),
  supported: true,
  entries: [] as ProviderEntry[],
  config: {
    providers: {} as Record<
      string,
      {
        excludedModels?: string[];
        modelLabels?: Record<string, string>;
        additionalModels?: { id: string; label: string }[];
      }
    >,
    arkConnections: {} as Record<string, ArkConnection>,
  },
}));
const navigation = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  dismissTo: vi.fn(),
  navigate: undefined as ((route: string) => void) | undefined,
}));
vi.mock("expo-router", () => ({
  router: {
    push: navigation.push,
    replace: navigation.replace,
    dismissTo: navigation.dismissTo,
  },
}));
vi.mock("@/runtime/host-features", async (original) => ({
  ...(await original<typeof import("@/runtime/host-features")>()),
  useHostFeature: () => state.supported,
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
  useHosts: () => [{ serverId: "test", label: "Test host" }],
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: state.config, patchConfig: state.patch }),
}));
vi.mock("@/plugins/text-assist", () => ({ HostTextAssistControl: () => null }));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ refresh: state.refresh, entries: state.entries }),
}));
vi.mock("@/contexts/toast-api-context", async (original) => ({
  ...(await original<typeof import("@/contexts/toast-api-context")>()),
  useToast: () => ({ show: vi.fn(), error: state.toastError }),
}));

const connection: ArkConnection = {
  id: "ark-stable",
  providerType: "ark",
  providerName: "My provider",
  endpoint: "ep-one",
  name: "First model",
  api_key: "ARK_KEY",
  base_url: "https://ark.example/api/v3",
  wire_api: "responses",
  agents: ["codex", "claude"],
  addTerminal: false,
  defaultModelId: "local-one",
  models: {
    "local-one": { endpoint: "ep-one", name: "First model", agents: ["codex", "claude"] },
    "local-two": { endpoint: "ep-two", name: "Second model", agents: ["codex"] },
  },
};
const deleteLayoutTarget: ManagementDeleteTarget = {
  label: "ark",
  models: [],
  agents: ["codex"],
  nativeSupported: true,
};
function nativeProviderEntry(
  id: string,
  label: string,
  status: "ready" | "loading" = "ready",
  empty = false,
): ProviderEntry {
  return {
    provider: "codex",
    label: "Codex",
    source: "builtin",
    enabled: true,
    status,
    models: empty ? [] : [{ provider: "codex", id, label }],
  };
}
function providerRefresh(busy = false) {
  return { busy, run: vi.fn(), checkedAt: undefined };
}
function pickerItem() {
  return {
    kind: "model" as const,
    key: "model",
    tag: null,
    row: {
      provider: "ark-stable-codex",
      providerLabel: "My provider",
      modelId: "local-one",
      modelLabel: "First model",
      favoriteKey: "ark-stable-codex:local-one",
    },
  };
}
function pickerActions(onSelect: (provider: string, model: string) => void) {
  return { onSelect, isRetryingProvider: false };
}
// Only the router boundary is simulated; navigation renders the actual independent page.
function ArkNavigationHarness() {
  const [route, setRoute] = useState<string>();
  useEffect(() => {
    navigation.navigate = setRoute;
    return () => {
      navigation.navigate = undefined;
    };
  }, []);
  if (!route) return <ArkConnections serverId="test" />;
  const url = new URL(route, "http://localhost");
  const provider = decodeURIComponent(url.pathname.split("/")[5]);
  const apiPage = parseArkPageParams({
    apiPage: url.searchParams.get("apiPage") ?? undefined,
    modelId: url.searchParams.get("modelId") ?? undefined,
    agent: url.searchParams.get("agent") ?? undefined,
    create: url.searchParams.get("create") ?? undefined,
  });
  return <ArkProviderPage serverId="test" provider={provider} apiPage={apiPage} />;
}
async function openArkProviderPage() {
  mount(<ArkNavigationHarness />);
  await act(async () => {
    await page.getByTestId("edit-provider-ark-stable").click();
  });
  expect(navigation.push).toHaveBeenCalledExactlyOnceWith(buildArkPageRoute("test", connection.id));
  expect(screen.queryByTestId("ark-connections")).toBeNull();
  expect(screen.getByTestId("ark-provider-page")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(state.manage).not.toHaveBeenCalled();
}
function mount(element: React.ReactNode) {
  const client = new QueryClient();
  const tree = (content: React.ReactNode) => (
    <QueryClientProvider client={client}>
      <SafeAreaProvider>{content}</SafeAreaProvider>
    </QueryClientProvider>
  );
  const view = render(tree(element));
  return { ...view, rerender: (content: React.ReactNode) => view.rerender(tree(content)) };
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await page.viewport(1200, 1800);
  await i18n.changeLanguage("en");
  vi.clearAllMocks();
  for (const navigate of [navigation.push, navigation.replace, navigation.dismissTo])
    navigate.mockImplementation((route: string) => navigation.navigate?.(route));
  state.supported = true;
  state.entries = [];
  state.config = { providers: {}, arkConnections: { [connection.id]: connection } };
  state.manage.mockResolvedValue({
    saved: true,
    connections: { [connection.id]: connection },
    providerIds: ["ark-stable-codex"],
    connectionId: connection.id,
  });
  state.refresh.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([1200, 390].flatMap((width) => ["en", "zh-CN"].map((language) => ({ width, language }))))(
  "separates rename controls at $width px in $language",
  async ({ width, language }) => {
    await page.viewport(width, 900);
    await i18n.changeLanguage(language);
    const onSave = vi.fn();
    const onClose = vi.fn();
    mount(<ManagementNameSheet label="ark" onClose={onClose} onSave={onSave} />);
    await act(async () => {
      await page.getByTestId("management-name").click();
    });
    expect(document.activeElement).toBe(screen.getByTestId("management-name"));
    const frame = screen.getByTestId("management-name-container");
    const save = screen.getByTestId("management-name-save");
    const cancel = screen.getByRole("button", { name: i18n.t("common.actions.cancel") });
    expect(
      save.getBoundingClientRect().top - frame.getBoundingClientRect().bottom,
    ).toBeGreaterThanOrEqual(8);
    expect(
      cancel.getBoundingClientRect().top - save.getBoundingClientRect().bottom,
    ).toBeGreaterThanOrEqual(8);
    expect(frame.getBoundingClientRect().left).toBeGreaterThanOrEqual(0);
    expect(frame.getBoundingClientRect().right).toBeLessThanOrEqual(width);
    await page.getByRole("dialog").screenshot({
      path: `../../../.vitest-screenshots/management-name-${width}-${language}.png`,
    });
    await act(async () => {
      await page.getByTestId("management-name").fill("");
      await page.getByTestId("management-name-save").click();
    });
    const required = await screen.findByText(i18n.t("modelManagement.required"));
    expect(
      save.getBoundingClientRect().top - required.getBoundingClientRect().bottom,
    ).toBeGreaterThanOrEqual(8);
    expect(onSave).not.toHaveBeenCalled();
    await act(async () => {
      await page.getByRole("button", { name: i18n.t("common.actions.cancel") }).click();
    });
    expect(onClose).toHaveBeenCalledOnce();
  },
);

it.each([1200, 390])("separates delete controls and errors at %i px", async (width) => {
  await page.viewport(width, 900);
  const onClose = vi.fn();
  const onDelete = vi.fn().mockRejectedValue(new Error("Delete failed"));
  mount(
    <ManagementDeleteSheet target={deleteLayoutTarget} onClose={onClose} onDelete={onDelete} />,
  );
  const confirm = screen.getByTestId("management-delete-confirm");
  const cancel = screen.getByTestId("management-delete-cancel");
  const checkbox = screen.getByTestId("management-delete-agent");
  expect(
    confirm.getBoundingClientRect().top - checkbox.getBoundingClientRect().bottom,
  ).toBeGreaterThanOrEqual(8);
  expect(
    cancel.getBoundingClientRect().top - confirm.getBoundingClientRect().bottom,
  ).toBeGreaterThanOrEqual(8);
  await act(async () => {
    await page.getByTestId("management-delete-confirm").click();
  });
  const error = await screen.findByRole("alert");
  expect(
    confirm.getBoundingClientRect().top - error.getBoundingClientRect().bottom,
  ).toBeGreaterThanOrEqual(8);
  expect(
    cancel.getBoundingClientRect().top - confirm.getBoundingClientRect().bottom,
  ).toBeGreaterThanOrEqual(8);
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => {
    await page.getByTestId("management-delete-cancel").click();
  });
  expect(onClose).toHaveBeenCalledOnce();
});

it.each(
  ["en", "zh-CN"].flatMap((language) =>
    ["add", "readd"].flatMap((action) =>
      ["generic", "native-conflict"].map((failure) => ({ language, action, failure })),
    ),
  ),
)(
  "localizes ordinary $action $failure failures in $language",
  async ({ language, action, failure }) => {
    await i18n.changeLanguage(language);
    state.config.providers.codex = { excludedModels: ["native-one"] };
    const raw = failure === "generic" ? "Private daemon failure" : "Configuration changed on disk";
    state.patch.mockRejectedValueOnce(failure === "generic" ? raw : new Error(raw));
    mount(
      <ProviderModels
        serverId="test"
        entry={nativeProviderEntry("native-one", "Native One")}
        refresh={null}
      />,
    );
    if (action === "add") {
      await act(async () => {
        await page.getByTestId("management-add-model").click();
      });
      await act(async () => {
        await page.getByTestId("management-model-id").fill("new-model");
        await page.getByTestId("management-model-label").fill("Daily model");
      });
      await act(async () => {
        await page.getByTestId("management-model-add").click();
      });
    } else {
      await act(async () => {
        await page.getByTestId("readd-model-native-one").click();
      });
    }
    let key =
      action === "add" ? "modelManagement.errors.addFailed" : "modelManagement.errors.readdFailed";
    if (failure === "native-conflict") key = "arkConnections.errors.conflict";
    const expected = i18n.t(key);
    expect(expected).not.toMatch(/^(modelManagement|arkConnections)\./);
    if (failure === "generic") {
      const messages: Record<string, string> = {
        "en:add": "The model could not be added. Your inputs were retained. Please retry.",
        "en:readd": "The model could not be added back. It is still removed. Please retry.",
        "zh-CN:add": "添加模型失败，已保留输入，请重试。",
        "zh-CN:readd": "重新添加模型失败，模型仍处于已删除状态，请重试。",
      };
      expect(expected).toBe(messages[`${language}:${action}`]);
    }
    if (action === "add") {
      await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(expected));
      expect((screen.getByTestId("management-model-id") as HTMLInputElement).value).toBe(
        "new-model",
      );
      expect((screen.getByTestId("management-model-label") as HTMLInputElement).value).toBe(
        "Daily model",
      );
    } else {
      await waitFor(() => expect(state.toastError).toHaveBeenCalledWith(expected));
      expect(screen.getByTestId("readd-model-native-one").getAttribute("aria-disabled")).not.toBe(
        "true",
      );
    }
    expect(screen.queryByText(raw)).toBeNull();
    expect(state.toastError).not.toHaveBeenCalledWith(raw);
    expect(state.patch).toHaveBeenCalledTimes(1);
    expect(state.manage).not.toHaveBeenCalled();
    expect(state.refresh).not.toHaveBeenCalled();
  },
);

it("retains successful save identity and reports a localized refresh failure", async () => {
  state.refresh.mockRejectedValue(new Error("Refresh unavailable"));
  const saved = vi.fn();
  mount(
    <ArkModelSheet
      serverId="test"
      visible
      connection={connection}
      onClose={vi.fn()}
      onSaved={saved}
    />,
  );
  await act(async () => {
    await page.getByTestId("ark-endpoint").fill("ep-three");
  });
  await act(async () => {
    await page.getByTestId("ark-save").click();
  });
  await waitFor(() =>
    expect(saved).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: "ark-stable" }),
      true,
    ),
  );
  expect(state.toastError).toHaveBeenCalledWith(expect.stringContaining("change was saved"));
});

it("preserves the provider on deletion failure and localizes the checkbox and error in Chinese", async () => {
  await act(() => i18n.changeLanguage("zh-CN"));
  state.manage.mockRejectedValue(new Error("Unsupported ark_connection_request"));
  mount(<ArkConnections serverId="test" />);
  await act(async () => {
    await page.getByTestId("delete-provider-ark-stable").click();
  });
  expect(screen.getByText("同时删除 Agent 配置")).toBeTruthy();
  await act(async () => {
    await page.getByTestId("management-delete-confirm").click();
  });
  await waitFor(() => expect(screen.getByText(/更新主机/)).toBeTruthy());
  expect(screen.getByTestId("management-delete-confirm")).toBeTruthy();
  expect(screen.getByTestId("ark-row-ark-stable")).toBeTruthy();
  expect(state.config.arkConnections[connection.id]).toEqual(connection);
  expect(state.manage).toHaveBeenCalledExactlyOnceWith({
    action: "remove",
    connectionId: connection.id,
    scope: "paseo",
  });
  expect(navigation.push).not.toHaveBeenCalled();
  expect(state.refresh).not.toHaveBeenCalled();
});

it("removes an ordinary provider with a tombstone and no native Agent mutation", async () => {
  state.entries = [
    {
      provider: "codex",
      label: "Codex",
      source: "builtin",
      enabled: true,
      status: "ready",
      models: [{ id: "native", label: "Native", provider: "codex" }],
    },
  ];
  mount(<ManagedProviderActions serverId="test" provider="codex" label="Codex" source="builtin" />);
  await act(async () => {
    await page.getByTestId("delete-provider-codex").click();
  });
  expect(screen.getByTestId("management-delete-agent").getAttribute("aria-disabled")).toBe("true");
  await act(async () => {
    await page.getByTestId("management-delete-confirm").click();
  });
  await waitFor(() =>
    expect(state.patch).toHaveBeenCalledWith({
      providers: { codex: { excluded: true, label: "Codex" } },
    }),
  );
  expect(state.manage).not.toHaveBeenCalled();
  expect(state.refresh).toHaveBeenCalledOnce();
});

it("keeps the discovered native catalog visible during refresh and clears it after a completed empty response", () => {
  const nativeEntry = nativeProviderEntry("cached", "Cached model");
  const refresh = providerRefresh();
  const view = mount(<ProviderModels serverId="test" entry={nativeEntry} refresh={refresh} />);
  expect(screen.getByTestId("rename-model-cached")).toBeTruthy();
  const loadingEntry = nativeProviderEntry("cached", "Cached model", "loading", true);
  const loadingRefresh = providerRefresh(true);
  const emptyEntry = nativeProviderEntry("cached", "Cached model", "ready", true);
  view.rerender(<ProviderModels serverId="test" entry={loadingEntry} refresh={loadingRefresh} />);
  expect(screen.getByTestId("rename-model-cached")).toBeTruthy();
  view.rerender(<ProviderModels serverId="test" entry={emptyEntry} refresh={refresh} />);
  expect(screen.queryByTestId("rename-model-cached")).toBeNull();
});

it("suppresses late deletion callbacks after cancelling an in-flight provider request", async () => {
  let finish!: () => void;
  state.patch.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const deleted = vi.fn();
  mount(
    <ManagedProviderActions
      serverId="test"
      provider="codex"
      label="Codex"
      source="builtin"
      onDeleted={deleted}
    />,
  );
  await act(async () => {
    await page.getByTestId("delete-provider-codex").click();
  });
  await act(async () => {
    await page.getByTestId("management-delete-confirm").click();
  });
  expect(state.patch).toHaveBeenCalledOnce();
  await act(async () => {
    await page.getByTestId("management-delete-cancel").click();
  });
  await act(async () => {
    finish();
  });
  expect(deleted).not.toHaveBeenCalled();
  expect(state.refresh).toHaveBeenCalledOnce();
});

it("opens two models on the provider page and preserves their IDs when saving provider and model names", async () => {
  state.manage.mockImplementation(async (operation) => {
    state.config = {
      ...state.config,
      arkConnections: { ...state.config.arkConnections, [connection.id]: operation.connection },
    };
    return {
      saved: true,
      connections: state.config.arkConnections,
      connectionId: connection.id,
      providerIds: ["ark-stable-codex"],
    };
  });
  await openArkProviderPage();
  expect(screen.getByTestId("ark-model-identity-local-one").textContent).toContain("ep-one");
  expect(screen.getByTestId("ark-model-identity-local-two").textContent).toContain("ep-two");
  expect(screen.getByTestId("ark-save").textContent).toBe("Save");
  await act(async () => {
    await page.getByTestId("ark-providerName").fill("Provider renamed");
  });
  await act(async () => {
    await page.getByTestId("ark-save").click();
  });
  await waitFor(() =>
    expect(state.manage).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "save",
        target: "provider",
        expectedConnection: connection,
        connection: expect.objectContaining({
          id: connection.id,
          providerName: "Provider renamed",
        }),
      }),
    ),
  );
  const savedModels = state.manage.mock.calls[0][0].connection.models;
  expect(Object.keys(savedModels)).toEqual(["local-one", "local-two"]);
  for (const id of ["local-one", "local-two"])
    expect(savedModels[id]).toEqual(expect.objectContaining(connection.models![id]));
  await waitFor(() =>
    expect(navigation.replace).toHaveBeenCalledExactlyOnceWith(
      buildArkPageRoute("test", connection.id),
    ),
  );
  await act(async () => {
    await page.getByTestId("edit-model-local-two").click();
  });
  expect(navigation.push).toHaveBeenLastCalledWith(
    buildArkPageRoute("test", connection.id, { kind: "model", modelId: "local-two" }),
  );
  expect((screen.getByTestId("ark-endpoint") as HTMLInputElement).value).toBe("ep-two");
  expect((screen.getByTestId("ark-name") as HTMLInputElement).value).toBe("Second model");
  await act(async () => {
    await page.getByTestId("ark-name").fill("Model renamed");
  });
  await act(async () => {
    await page.getByTestId("ark-save").click();
  });
  await waitFor(() =>
    expect(state.manage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        action: "save",
        target: "model",
        modelId: "local-two",
        expectedConnection: state.manage.mock.calls[0][0].connection,
        connection: expect.objectContaining({
          id: connection.id,
          providerName: "Provider renamed",
          models: expect.objectContaining({
            "local-two": expect.objectContaining({ name: "Model renamed", endpoint: "ep-two" }),
          }),
        }),
      }),
    ),
  );
  const modelSave = state.manage.mock.calls[1][0].connection;
  expect(Object.keys(modelSave.models)).toEqual(["local-one", "local-two"]);
  expect(modelSave.models["local-one"]).toEqual(savedModels["local-one"]);
  expect(state.manage).toHaveBeenCalledTimes(2);
  expect(state.manage.mock.calls.every(([op]) => !["check", "test"].includes(op.action))).toBe(
    true,
  );
  expect(state.refresh).toHaveBeenCalledTimes(2);
});

it("defaults deletion to Paseo, cancels without writes, and sends one selected Agent with model scope", async () => {
  await openArkProviderPage();
  await act(async () => {
    await page.getByTestId("delete-model-local-one").click();
  });
  expect(screen.getByTestId("management-delete-agent").getAttribute("aria-checked")).toBe("false");
  expect(screen.getByTestId("management-delete-summary").textContent).toContain("ep-one");
  await act(async () => {
    await page.getByTestId("management-delete-cancel").click();
  });
  expect(state.manage).not.toHaveBeenCalled();
  expect(state.refresh).not.toHaveBeenCalled();
  await act(async () => {
    await page.getByTestId("delete-model-local-one").click();
  });
  await act(async () => {
    await page.getByTestId("management-delete-agent").click();
  });
  await act(async () => {
    await page.getByTestId("management-delete-select-claude").click();
  });
  await act(async () => {
    await page.getByTestId("management-delete-confirm").click();
  });
  await waitFor(() =>
    expect(state.manage).toHaveBeenCalledWith({
      action: "remove",
      connectionId: "ark-stable",
      modelId: "local-one",
      scope: "agent",
      agent: "claude",
    }),
  );
});

it("removes the provider using default Paseo scope and displays every affected model and Agent", async () => {
  state.manage.mockResolvedValue({ saved: true, connections: {}, providerIds: [] });
  mount(<ArkConnections serverId="test" />);
  await act(async () => {
    await page.getByTestId("delete-provider-ark-stable").click();
  });
  expect(screen.getByTestId("management-delete-summary").textContent).toContain("ep-two");
  expect(screen.getByTestId("management-delete-summary").textContent).toContain("claude");
  expect(screen.getByTestId("management-delete-agent").getAttribute("aria-checked")).toBe("false");
  await act(async () => {
    await page.getByTestId("management-delete-confirm").click();
  });
  await waitFor(() =>
    expect(state.manage).toHaveBeenCalledWith({
      action: "remove",
      connectionId: "ark-stable",
      scope: "paseo",
    }),
  );
  expect(state.manage).toHaveBeenCalledOnce();
  expect(navigation.push).not.toHaveBeenCalled();
});

it.each(["local-one", "local-two"])(
  "retains the edited context window after saving and reopening %s",
  async (modelId) => {
    await i18n.changeLanguage("zh-CN");
    const saved = vi.fn();
    state.manage.mockImplementation(async (operation) => ({
      saved: true,
      connections: { [connection.id]: operation.connection },
      providerIds: [],
      connectionId: connection.id,
    }));
    const editor = (current: ArkConnection, visible = true) => (
      <ArkModelSheet
        serverId="test"
        visible={visible}
        connection={current}
        modelId={modelId}
        onClose={vi.fn()}
        onSaved={saved}
      />
    );
    const view = mount(editor(connection));
    await act(async () => {
      await page.getByTestId("ark-contextWindow").fill("256000");
    });
    await act(async () => {
      await page.getByTestId("ark-save").click();
    });
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    const operation = state.manage.mock.calls[0][0];
    expect(operation.connection.models[modelId].contextWindow).toBe(256000);
    const current = saved.mock.calls[0][0].connections[connection.id];
    view.rerender(editor(current, false));
    view.rerender(editor(current));
    expect((screen.getByTestId("ark-contextWindow") as HTMLInputElement).value).toBe("256000");
    await page.getByTestId("ark-model-sheet").screenshot({
      path: `../../../.vitest-screenshots/ark-context-window-${modelId}.png`,
    });
  },
);

it("adds to an existing provider without replacing its models or provider name", async () => {
  mount(
    <ArkModelSheet
      serverId="test"
      visible
      connection={connection}
      onClose={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  await act(async () => {
    await page.getByTestId("ark-endpoint").fill("ep-three");
  });
  await act(async () => {
    await page.getByTestId("ark-name").fill("Third model");
  });
  await act(async () => {
    await page.getByTestId("ark-save").click();
  });
  await waitFor(() =>
    expect(state.manage).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "save",
        connection: expect.objectContaining({
          id: "ark-stable",
          providerName: "My provider",
          models: expect.objectContaining({
            "local-one": expect.objectContaining({ name: "First model" }),
            "local-two": expect.objectContaining({ endpoint: "ep-two" }),
            "ep-three": expect.objectContaining({ name: "Third model" }),
          }),
        }),
      }),
    ),
  );
});

it("keeps an empty provider editable without an invalid model select", async () => {
  state.config.arkConnections[connection.id] = {
    ...connection,
    endpoint: "",
    models: {},
    defaultModelId: undefined,
  };
  await openArkProviderPage();
  expect(screen.getByText("暂无模型")).toBeTruthy();
  expect(screen.queryByTestId("ark-model-sheet")).toBeNull();
  expect((screen.getByTestId("ark-providerName") as HTMLInputElement).value).toBe("My provider");
  await act(async () => {
    await page.getByTestId("ark-providerName").fill("Empty provider renamed");
  });
  await act(async () => {
    await page.getByTestId("ark-save").click();
  });
  await waitFor(() =>
    expect(state.manage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        action: "save",
        target: "provider",
        connection: expect.objectContaining({
          id: connection.id,
          providerName: "Empty provider renamed",
          models: {},
        }),
      }),
    ),
  );
});

it("shows an upgrade message and sends no mutation to an older host", async () => {
  state.supported = false;
  mount(<ArkConnections serverId="test" />);
  expect(screen.getByText("Upgrade the host to manage providers and models.")).toBeTruthy();
  expect(screen.queryByTestId("ark-connections-add")).toBeNull();
  expect(state.manage).not.toHaveBeenCalled();
});

it("renames and excludes a native model, disables Agent sync, then adds back atomically", async () => {
  const entry = nativeProviderEntry("native-one", "Native One");
  state.entries = [entry];
  state.config.providers.codex = { modelLabels: { "native-one": "Saved label" } };
  const element = <ProviderModels serverId="test" entry={entry} refresh={null} />;
  const view = mount(element);
  expect(screen.getByTestId("rename-model-native-one")).toBeTruthy();
  await act(async () => {
    await page.getByTestId("rename-model-native-one").click();
  });
  await act(async () => {
    await page.getByTestId("management-name").fill("Native renamed");
  });
  await act(async () => {
    await page.getByTestId("management-name-save").click();
  });
  await waitFor(() =>
    expect(state.patch).toHaveBeenCalledWith({
      providers: { codex: { modelLabels: { "native-one": "Native renamed" } } },
    }),
  );
  await waitFor(() => expect(screen.queryByTestId("management-name")).toBeNull());
  await act(async () => {
    await page.getByTestId("delete-model-native-one").click();
  });
  expect(screen.getByTestId("management-delete-agent").getAttribute("aria-disabled")).toBe("true");
  expect(
    screen.getByText(
      "Native Agent synchronization is unavailable for ordinary providers. Only Paseo records can be removed.",
    ),
  ).toBeTruthy();
  await act(async () => {
    await page.getByTestId("management-delete-confirm").click();
  });
  await waitFor(() =>
    expect(state.patch).toHaveBeenCalledWith({
      providers: { codex: { addExcludedModels: ["native-one"] } },
    }),
  );
  await waitFor(() => expect(screen.queryByTestId("management-delete-sheet")).toBeNull());
  state.config.providers.codex = {
    ...state.config.providers.codex,
    excludedModels: ["native-one"],
    modelLabels: { "native-one": "Native renamed" },
  };
  view.rerender(
    <ProviderModels
      serverId="test"
      entry={nativeProviderEntry("native-one", "Native One")}
      refresh={null}
    />,
  );
  expect(screen.queryByTestId("delete-model-native-one")).toBeNull();
  await act(async () => {
    await page.getByTestId("readd-model-native-one").click();
  });
  await waitFor(() =>
    expect(state.patch).toHaveBeenCalledWith({
      providers: {
        codex: {
          removeExcludedModels: ["native-one"],
          addAdditionalModels: [expect.objectContaining({ id: "native-one" })],
        },
      },
    }),
  );
  expect(state.refresh).toHaveBeenCalledTimes(3);
  expect(state.manage).not.toHaveBeenCalled();
});

it("keeps picker row geometry and selection intact while model actions stay independent", async () => {
  const select = vi.fn();
  const item = pickerItem();
  const actions = pickerActions(select);
  mount(
    <ModelPickerItemRow
      item={item}
      serverId="test"
      active={false}
      selected={false}
      inSearch={false}
      profiledLookup={new Map()}
      onToggleFold={vi.fn()}
      onActivate={vi.fn()}
      actions={actions}
    />,
  );
  const row = screen.getByTestId("model-row-ark-stable-codex-local-one");
  const outer = row.parentElement?.parentElement;
  expect(outer?.getBoundingClientRect().height).toBeLessThanOrEqual(MODEL_PICKER_ROW_HEIGHT);
  expect(outer?.querySelector("button button")).toBeNull();
  await act(async () => {
    await page.getByTestId("rename-model-local-one").click();
  });
  await act(async () => {
    await page.getByTestId("management-name").fill("Picker model");
  });
  await act(async () => {
    await page.getByTestId("management-name-save").click();
  });
  await waitFor(() =>
    expect(state.manage).toHaveBeenCalledWith({
      action: "rename-model",
      connectionId: "ark-stable",
      modelId: "local-one",
      name: "Picker model",
    }),
  );
  expect(select).not.toHaveBeenCalled();
  await act(async () => {
    await page.getByTestId("model-row-ark-stable-codex-local-one").click();
  });
  expect(select).toHaveBeenCalledWith("ark-stable-codex", "local-one");
});
