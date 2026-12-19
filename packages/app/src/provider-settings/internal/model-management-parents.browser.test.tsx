import React, { act, useCallback, useState } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { ArkConnection, ArkConnectionOperation } from "@getpaseo/protocol/ark-models";
import type { MutableDaemonConfig, MutableDaemonConfigPatch } from "@getpaseo/protocol/messages";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { i18n } from "@/i18n/i18next";
import { daemonConfigQueryKey } from "@/data/daemon-config";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { buildSelectorProvider } from "@/provider-selection/provider-selection";
import { ModelBrowser, useModelBrowser } from "@/components/model-browser";
import { CombinedModelSelector } from "@/components/combined-model-selector";
import { InlineHeaderView } from "@/components/adaptive-modal-sheet";
import { KeyboardActionDispatcherProvider } from "@/keyboard/keyboard-action-dispatcher-context";
import { KeyboardShiftProvider } from "@/keyboard/shift";
import { CommandCenterProvider } from "@/command-center/provider";
import { providersSnapshotQueryKey } from "@/data/providers-snapshot";
import { ProviderDetailPage } from "./provider-detail-page";
import { ProviderList } from "./provider-list";
import { ArkConnections } from "./ark-connections";
import { NewWorkspaceScreen } from "@/screens/new-workspace-screen";
import { useProviderSettingsStore } from "@/stores/provider-settings-store";
import { ManagedProviderActions } from "./managed-provider-actions";
import { ManagedModelActions } from "./managed-model-actions";

const host = vi.hoisted(() => ({
  config: {} as MutableDaemonConfig,
  entries: [] as ProviderSnapshotEntry[],
  manage: vi.fn(),
  patch: vi.fn(),
  refresh: vi.fn(),
  toast: vi.fn(),
  launch: vi.fn(),
  features: {
    modelProviderManagement: true,
    providerShownModels: true,
    providersSnapshot: true,
    workspaceMultiplicity: true,
  },
}));
vi.mock("lucide-react-native", async (original) => {
  const icons = await original<typeof import("lucide-react-native")>();
  return { ...icons, FolderGit2: icons.Folder, MessageCircle: icons.MessageSquare };
});
vi.mock("expo-router/react-navigation", async (original) => ({
  ...(await original<typeof import("expo-router/react-navigation")>()),
  useIsFocused: () => true,
}));
vi.mock("@/hosts/add-host", () => ({ useAddHost: () => ({ open: vi.fn() }) }));
vi.mock("@/constants/layout", async (original) => ({
  ...(await original<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => window.innerWidth < 600,
}));
vi.mock("react-native-unistyles", async (original) => {
  const actual = await original<typeof import("react-native-unistyles")>();
  // The shared theme stub omits RN's absolute-fill constants, used by desktop popovers.
  const absoluteFill = { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 };
  return {
    ...actual,
    StyleSheet: { ...actual.StyleSheet, absoluteFill, absoluteFillObject: absoluteFill },
  };
});
vi.mock("@/data/query", async (original) => ({
  ...(await original<typeof import("@/data/query")>()),
  useReplicaQuery: (options: Parameters<typeof useQuery>[0]) => useQuery(options),
}));
vi.mock("@/stores/session-store", async (original) => {
  const actual = await original<typeof import("@/stores/session-store")>();
  actual.useSessionStore.getState().initializeSession("test", null);
  const getState = () => {
    const state = actual.useSessionStore.getState();
    return {
      ...state,
      sessions: {
        ...state.sessions,
        test: { ...state.sessions.test, serverInfo: { features: host.features } },
      },
    };
  };
  return {
    ...actual,
    useSessionStore: Object.assign(
      (select: (state: ReturnType<typeof getState>) => unknown) => select(getState()),
      actual.useSessionStore,
      { getState },
    ),
  };
});
vi.mock("@/runtime/host-runtime", () => {
  const hosts = [{ serverId: "test", label: "Test host" }];
  const statuses = { test: "connected" };
  const client = {
    subscribeRawMessages: () => () => {},
    subscribeConnectionStatus: () => () => {},
    isConnected: true,
    on: () => () => {},
    off: () => {},
    getDaemonConfig: async () => ({ config: structuredClone(host.config) }),
    patchDaemonConfig: host.patch,
    manageArkConnection: host.manage,
    getProvidersSnapshot: async () => ({ entries: structuredClone(host.entries) }),
    refreshProvidersSnapshot: host.refresh,
    createWorkspace: host.launch,
  };
  return {
    isHostRuntimeConnected: () => true,
    getHostRuntimeStore: () => ({ getClient: () => client }),
    useHostRuntimeConnectionStatus: () => "connected",
    useHostRuntimeConnectionStatuses: () => statuses,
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
    useHostRuntimeClient: () => client,
    useHostRuntimeIsConnected: () => true,
    useHosts: () => hosts,
  };
});
vi.mock("@/components/provider-installation", () => ({
  useProviderInstallation: () => ({
    state: { status: "unsupported" },
    updates: { status: "unsupported" },
    refresh: vi.fn(),
  }),
}));
vi.mock("@/contexts/toast-api-context", async (original) => ({
  ...(await original<typeof import("@/contexts/toast-api-context")>()),
  useToast: () => ({ show: vi.fn(), error: host.toast }),
}));

const ark: ArkConnection = {
  id: "ark-old",
  providerType: "ark",
  providerName: "Ark daily",
  endpoint: "ep-one",
  api_key: "ARK_KEY",
  base_url: "https://ark.example/api/v3",
  wire_api: "responses",
  agents: ["codex", "claude"],
  addTerminal: false,
  defaultModelId: "one",
  models: {
    one: { endpoint: "ep-one", name: "One", agents: ["codex", "claude"] },
    two: { endpoint: "ep-two", name: "Two", agents: ["codex"] },
  },
};
function snapshots() {
  host.entries = Object.entries(host.config.providers)
    .filter(([, config]) => !config.excluded)
    .map(([provider, config]) => ({
      provider,
      label: typeof config.label === "string" ? config.label : provider,
      source: "builtin",
      status: "ready",
      enabled: true,
      models: ["native"]
        .filter((id) => !config.excludedModels?.includes(id))
        .map((id) => ({ provider, id, label: config.modelLabels?.[id] ?? "Native" })),
    }));
  for (const connection of Object.values(host.config.arkConnections)) {
    for (const agent of connection.agents)
      host.entries.push({
        provider: `${connection.id}-${agent}`,
        label: connection.providerName,
        source: "custom",
        status: Object.keys(connection.models ?? {}).length ? "ready" : "error",
        enabled: true,
        models: Object.entries(connection.models ?? {})
          .filter(([, model]) => model.agents?.includes(agent))
          .map(([id, model]) => ({
            provider: `${connection.id}-${agent}`,
            id,
            label: model.name ?? id,
          })),
      });
  }
}
function SettingsParent({ initial = "ark-old-codex" }: { initial?: string }) {
  const [provider, select] = useState<string | null>(initial);
  const onBack = useCallback(() => select(null), []);
  return provider ? (
    <ProviderDetailPage serverId="test" provider={provider} onBack={onBack} />
  ) : (
    <ProviderList serverId="test" onOpenProvider={select} />
  );
}
function PickerParent({
  alternate = false,
  initial = "ark-old-codex",
  initialModel,
}: {
  alternate?: boolean;
  initial?: string;
  initialModel?: string;
}) {
  const { entries } = useProvidersSnapshot("test");
  const providers = (entries ?? []).map((entry) => buildSelectorProvider(entry));
  const [selected, select] = useState({
    provider: initial,
    model: initialModel ?? (initial === "ark-old-codex" ? "one" : "native"),
  });
  const browser = useModelBrowser({
    providers,
    selectedProvider: selected.provider,
    selectedModel: selected.model,
    isLoading: false,
    serverId: "test",
  });
  const onSelect = useCallback(
    (provider: string, model: string) => select({ provider, model }),
    [],
  );
  return alternate ? (
    <>
      <InlineHeaderView header={browser.header} />
      <ModelBrowser state={browser} onSelect={onSelect} />
    </>
  ) : (
    <CombinedModelSelector
      providers={providers}
      selectedProvider={selected.provider}
      selectedModel={selected.model}
      onSelect={onSelect}
      isLoading={false}
      serverId="test"
    />
  );
}
const parentStyle = { height: "100vh", display: "flex", flexDirection: "column" } as const;
const newTaskStyle = {
  width: 560,
  height: "100%",
  display: "flex",
  flexDirection: "column",
} as const;
function mount(content: React.ReactNode, initialConfig?: MutableDaemonConfig) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  if (initialConfig) client.setQueryData(daemonConfigQueryKey("test"), initialConfig);
  const view = render(
    <div style={parentStyle}>
      <QueryClientProvider client={client}>
        <KeyboardActionDispatcherProvider>
          <CommandCenterProvider>
            <SafeAreaProvider>
              <KeyboardShiftProvider>{content}</KeyboardShiftProvider>
            </SafeAreaProvider>
          </CommandCenterProvider>
        </KeyboardActionDispatcherProvider>
      </QueryClientProvider>
    </div>,
  );
  return { ...view, client };
}
async function click(id: string) {
  await act(async () => {
    if (id.startsWith("selector-header-settings-") || id.startsWith("rename-model-")) {
      screen.getByTestId(id).focus();
      await userEvent.keyboard("{Enter}");
      return;
    }
    await page.getByTestId(id).click();
  });
}
async function fill(id: string, value: string) {
  await act(async () => {
    await page.getByTestId(id).fill(value);
  });
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await page.viewport(1200, 1800);
  await i18n.changeLanguage("en");
  vi.clearAllMocks();
  host.features.modelProviderManagement = true;
  host.features.providerShownModels = true;
  useProviderSettingsStore.getState().close();
  host.config = {
    providers: {},
    arkConnections: { [ark.id]: structuredClone(ark) },
  } as MutableDaemonConfig;
  snapshots();
  host.refresh.mockResolvedValue({});
  host.patch.mockImplementation(async (patch: MutableDaemonConfigPatch) => {
    for (const [id, value] of Object.entries(patch.providers ?? {})) {
      const previous = host.config.providers[id] ?? {};
      host.config.providers[id] = {
        ...previous,
        ...value,
        excludedModels: [...(previous.excludedModels ?? []), ...(value.addExcludedModels ?? [])],
      };
    }
    snapshots();
    return { config: structuredClone(host.config) };
  });
  host.manage.mockImplementation(async (operation: ArkConnectionOperation) => {
    const connection = host.config.arkConnections[operation.connectionId ?? "ark-old"];
    if (operation.action === "save" && operation.connection) {
      const saved = { ...operation.connection, id: "ark-canonical" } as ArkConnection;
      host.config.arkConnections = { "ark-canonical": saved };
    } else if (operation.action === "remove") {
      if (operation.modelId) delete connection.models![operation.modelId];
      else delete host.config.arkConnections[connection.id];
    } else if (operation.action === "rename-provider") connection.providerName = operation.name;
    else if (operation.action === "rename-model")
      connection.models![operation.modelId!]!.name = operation.name;
    snapshots();
    const id = operation.action === "save" ? "ark-canonical" : operation.connectionId;
    return {
      saved: true,
      connections: structuredClone(host.config.arkConnections),
      connectionId: id,
      providerIds: host.entries.map((entry) => entry.provider),
    };
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openPicker(alternate: boolean, ordinary = false) {
  let name = /One/;
  if (ordinary) name = /Codex|Native/;
  else if (alternate) name = /Ark daily/;
  await act(async () => {
    await page.getByRole("button", { name }).first().click();
  });
}
function publishConfig(client: QueryClient) {
  snapshots();
  client.setQueryData(daemonConfigQueryKey("test"), structuredClone(host.config));
  client.setQueryData(providersSnapshotQueryKey("test", null), {
    entries: structuredClone(host.entries),
  });
}

it.each(
  [false, true].flatMap((alternate) =>
    [false, true].flatMap((collision) =>
      ["rename", "delete"].map((action) => ({ alternate, collision, action })),
    ),
  ),
)("legacy picker resolves exact target: %j", async ({ alternate, collision, action }) => {
  const connection = host.config.arkConnections["ark-old"];
  if (collision) connection.models!.legacy = { endpoint: "ep-unrelated", agents: ["codex"] };
  connection.legacyAliases = {
    providerIds: ["legacy-codex"],
    modelRefs: [
      {
        connectionId: "ark-legacy",
        providerId: "legacy-codex",
        agent: "codex",
        modelId: "legacy",
        targetModelId: "two",
        isDefault: true,
      },
    ],
  };
  host.entries = [
    {
      provider: "legacy-codex",
      label: "Legacy alias",
      source: "custom",
      status: "ready",
      enabled: true,
      models: [{ provider: "legacy-codex", id: "legacy", label: "Legacy target", isDefault: true }],
    },
  ];
  const before = structuredClone(connection.models!.legacy);
  mount(<PickerParent alternate={alternate} initial="legacy-codex" initialModel="legacy" />);
  await act(async () => {
    await page
      .getByRole("button", { name: /Legacy alias|Legacy target/ })
      .first()
      .click();
  });
  await waitFor(() => expect(screen.getByTestId(`${action}-model-two`)).toBeTruthy());
  await act(async () => {
    screen.getByTestId(`${action}-model-two`).focus();
    await userEvent.keyboard("{Enter}");
  });
  if (action === "rename") {
    await fill("management-name", "Renamed target");
    await click("management-name-save");
  } else {
    await waitFor(() =>
      expect(screen.getByTestId("management-delete-summary").textContent).toContain("ep-two"),
    );
    await click("management-delete-confirm");
  }
  await waitFor(() =>
    expect(host.manage).toHaveBeenCalledWith(
      expect.objectContaining({
        action: action === "rename" ? "rename-model" : "remove",
        connectionId: "ark-old",
        modelId: "two",
      }),
    ),
  );
  expect(connection.models!.legacy).toEqual(before);
  expect(host.patch).not.toHaveBeenCalled();
});

it("ambiguous legacy picker refs disable mutations instead of guessing a canonical ID", async () => {
  const connection = host.config.arkConnections["ark-old"];
  connection.legacyAliases = {
    providerIds: ["legacy-codex"],
    modelRefs: ["one", "two"].map((targetModelId) => ({
      connectionId: "ark-legacy",
      providerId: "legacy-codex",
      agent: "codex",
      modelId: "one",
      targetModelId,
    })),
  };
  host.entries = [
    {
      provider: "legacy-codex",
      label: "Legacy alias",
      source: "custom",
      status: "ready",
      enabled: true,
      models: [{ provider: "legacy-codex", id: "one", label: "Ambiguous" }],
    },
  ];
  mount(<PickerParent initial="legacy-codex" initialModel="one" />);
  await act(async () => {
    await page
      .getByRole("button", { name: /Legacy alias|Ambiguous/ })
      .first()
      .click();
  });
  const actions = screen.getByTestId("model-actions-one");
  for (const button of actions.querySelectorAll("[role=button],button"))
    expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(host.manage).not.toHaveBeenCalled();
  expect(host.patch).not.toHaveBeenCalled();
});

it("ambiguous legacy provider ownership never offers an ordinary model mutation", async () => {
  const connection = host.config.arkConnections["ark-old"];
  connection.legacyAliases = { providerIds: ["shared-codex"] };
  host.config.arkConnections["ark-other"] = { ...structuredClone(connection), id: "ark-other" };
  mount(
    <ManagedModelActions serverId="test" provider="shared-codex" modelId="one" label="Shared" />,
    host.config,
  );
  for (const button of screen.queryAllByRole("button"))
    expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(host.manage).not.toHaveBeenCalled();
  expect(host.patch).not.toHaveBeenCalled();
});

it.each([false, true])(
  "legacy picker scopes prefixed OpenCode refs by provider and agent: %s",
  async (alternate) => {
    const connection = host.config.arkConnections["ark-old"];
    connection.models!.one.agents = ["opencode"];
    connection.models!.two.agents = ["opencode"];
    connection.legacyAliases = {
      providerIds: ["legacy-opencode"],
      modelRefs: [
        {
          connectionId: "ark-legacy",
          providerId: "legacy-opencode",
          agent: "opencode",
          modelId: "paseo-ark/one",
          targetModelId: "two",
          isDefault: true,
        },
        {
          connectionId: "ark-other",
          providerId: "other-opencode",
          agent: "opencode",
          modelId: "paseo-ark/one",
          targetModelId: "one",
        },
        {
          connectionId: "ark-other",
          providerId: "legacy-opencode",
          agent: "codex",
          modelId: "paseo-ark/one",
          targetModelId: "one",
        },
      ],
    };
    host.entries = [
      {
        provider: "legacy-opencode",
        label: "Legacy OpenCode",
        source: "custom",
        status: "ready",
        enabled: true,
        models: [
          {
            provider: "legacy-opencode",
            id: "paseo-ark/one",
            label: "Legacy target",
            isDefault: true,
          },
        ],
      },
    ];
    mount(
      <PickerParent alternate={alternate} initial="legacy-opencode" initialModel="paseo-ark/one" />,
    );
    await act(async () => {
      await page
        .getByRole("button", { name: /Legacy OpenCode|Legacy target/ })
        .first()
        .click();
    });
    await waitFor(() => expect(screen.getByTestId("rename-model-two")).toBeTruthy());
    await click("rename-model-two");
    await fill("management-name", "Scoped target");
    await click("management-name-save");
    await waitFor(() =>
      expect(host.manage).toHaveBeenCalledWith({
        action: "rename-model",
        connectionId: "ark-old",
        modelId: "two",
        name: "Scoped target",
      }),
    );
    expect(connection.models!.one.name).toBe("One");
    expect(host.patch).not.toHaveBeenCalled();
  },
);

it("stale Ark editor sends its opening baseline and preserves draft and newer external models", async () => {
  const { client } = mount(<SettingsParent />);
  await click("ark-edit-ark-old");
  const baseline = structuredClone(host.config.arkConnections["ark-old"]);
  await fill("ark-providerName", "Unsaved draft");
  await act(async () => {
    delete host.config.arkConnections["ark-old"].models!.two;
    host.config.arkConnections["ark-old"].models!.three = {
      endpoint: "ep-three",
      name: "Three",
      agents: ["codex"],
    };
    publishConfig(client);
  });
  const latest = structuredClone(host.config);
  host.manage.mockRejectedValueOnce(new Error("Ark connection changed on disk; reload and retry"));
  await click("ark-save");
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(i18n.t("arkConnections.errors.conflict")),
  );
  expect(host.manage).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "save",
      expectedConnection: baseline,
      connection: expect.objectContaining({ providerName: "Unsaved draft" }),
    }),
  );
  expect((screen.getByTestId("ark-providerName") as HTMLInputElement).value).toBe("Unsaved draft");
  expect(client.getQueryData(daemonConfigQueryKey("test"))).toEqual(latest);
  expect(host.config).toEqual(latest);
  expect(host.patch).not.toHaveBeenCalled();
});

it.each(["settings", "dedicated", "picker", "alternate-picker"] as const)(
  "%s shows missing and no actions after authoritative external Ark deletion",
  async (parent) => {
    const picker = parent.includes("picker");
    const alternate = parent === "alternate-picker";
    let view = <PickerParent alternate={alternate} />;
    if (parent === "settings") view = <SettingsParent />;
    else if (parent === "dedicated") view = <ArkConnections serverId="test" />;
    const { client } = mount(view);
    if (parent === "dedicated") await click("ark-details-ark-old");
    if (picker) {
      await openPicker(alternate);
      await click("selector-header-settings-ark-old-codex");
    }
    await waitFor(() => expect(screen.getByTestId("ark-edit-ark-old")).toBeTruthy());
    await act(async () => {
      host.config.arkConnections = {};
      publishConfig(client);
    });
    await waitFor(() => expect(screen.getByTestId("provider-detail-missing")).toBeTruthy());
    expect(screen.queryByTestId("ark-edit-ark-old")).toBeNull();
    expect(screen.queryByTestId("delete-provider-ark-old")).toBeNull();
    expect(screen.queryByTestId("delete-model-one")).toBeNull();
    expect(host.manage).not.toHaveBeenCalled();
    expect(host.patch).not.toHaveBeenCalled();
    if (parent === "settings") await click("provider-detail-back");
    else
      await act(async () => {
        await page.getByRole("button", { name: "Close", exact: true }).last().click();
      });
    await waitFor(() => expect(screen.queryByTestId("provider-detail-missing")).toBeNull());
  },
);

it.each(["provider", "model"] as const)(
  "missing explicit Ark %s never exposes ordinary mutation actions",
  async (target) => {
    host.config.arkConnections = {};
    snapshots();
    mount(
      target === "provider" ? (
        <ManagedProviderActions serverId="test" provider="ark-gone-codex" label="Gone" />
      ) : (
        <ManagedModelActions serverId="test" provider="ark-gone-codex" modelId="one" label="One" />
      ),
    );
    await waitFor(() =>
      expect(
        screen.queryByTestId(
          target === "provider" ? "rename-provider-ark-gone-codex" : "rename-model-one",
        ),
      ).toBeNull(),
    );
    expect(
      screen.queryByTestId(
        target === "provider" ? "delete-provider-ark-gone-codex" : "delete-model-one",
      ),
    ).toBeNull();
    expect(host.patch).not.toHaveBeenCalled();
  },
);

it.each(["provider", "model"] as const)(
  "external deletion of a legacy Ark alias closes its pending %s dialog without ordinary fallback",
  async (target) => {
    host.config.arkConnections["ark-old"].legacyAliases = {
      providerIds: ["legacy-codex"],
      modelRefs: [
        {
          connectionId: "ark-legacy",
          providerId: "legacy-codex",
          agent: "codex",
          modelId: "one",
          targetModelId: "one",
        },
      ],
    };
    const { client } = mount(
      target === "provider" ? (
        <ManagedProviderActions serverId="test" provider="legacy-codex" label="Legacy" />
      ) : (
        <ManagedModelActions serverId="test" provider="legacy-codex" modelId="one" label="One" />
      ),
    );
    await click(target === "provider" ? "delete-provider-ark-old" : "delete-model-one");
    await waitFor(() => expect(screen.getByTestId("management-delete-sheet")).toBeTruthy());
    await act(async () => {
      host.config.arkConnections = {};
      publishConfig(client);
    });
    await waitFor(() => expect(screen.queryByTestId("management-delete-confirm")).toBeNull());
    expect(host.patch).not.toHaveBeenCalled();
  },
);

it.each([false, true])(
  "old host picker alternate=%s keeps existing settings without new mutations",
  async (alternate) => {
    host.features.modelProviderManagement = false;
    host.config.arkConnections = {};
    host.config.providers.codex = { label: "Codex" };
    snapshots();
    const { client } = mount(<PickerParent alternate={alternate} initial="codex" />);
    await openPicker(alternate, true);
    await waitFor(() => expect(client.getQueryData(daemonConfigQueryKey("test"))).toBeTruthy());
    await act(async () => {
      screen.getByTestId("selector-header-settings-codex").focus();
      await userEvent.keyboard("{Enter}");
    });
    await waitFor(() =>
      expect(useProviderSettingsStore.getState()).toMatchObject({
        visible: true,
        provider: "codex",
        serverId: "test",
      }),
    );
    expect(screen.queryByTestId("rename-provider-codex")).toBeNull();
    expect(screen.queryByTestId("rename-model-native")).toBeNull();
    expect(screen.queryByTestId("delete-model-native")).toBeNull();
    expect(host.manage).not.toHaveBeenCalled();
    expect(host.patch).not.toHaveBeenCalled();
  },
);

it("old host settings retain original models and legacy shown-model controls", async () => {
  host.features.modelProviderManagement = false;
  host.config.arkConnections = {};
  host.config.providers.codex = { label: "Codex" };
  snapshots();
  mount(<SettingsParent initial="codex" />);
  await click("provider-shown-model-native");
  await waitFor(() =>
    expect(host.patch).toHaveBeenCalledWith({
      providers: { codex: { shownModels: ["native"] } },
    }),
  );
  expect(screen.getByTestId("provider-shown-models-reset")).toBeTruthy();
  expect(screen.getByTestId("provider-add-model")).toBeTruthy();
  expect(screen.queryByTestId("management-add-model")).toBeNull();
  expect(screen.queryByTestId("rename-provider-codex")).toBeNull();
  expect(screen.queryByTestId("delete-model-native")).toBeNull();
  expect(host.manage).not.toHaveBeenCalled();
});

it("routes normal settings to Ark endpoints and preselected multi-model add, following the canonical returned ID", async () => {
  const { client } = mount(<SettingsParent />);
  await waitFor(() => expect(screen.getByTestId("ark-add-model-ark-old")).toBeTruthy());
  expect(screen.getByText("ep-two")).toBeTruthy();
  await click("ark-add-model-ark-old");
  expect((screen.getByTestId("ark-providerName") as HTMLInputElement).value).toBe("Ark daily");
  await fill("ark-endpoint", "ep-three");
  await click("ark-save");
  await waitFor(() => expect(screen.getByTestId("ark-add-model-ark-canonical")).toBeTruthy());
  expect(
    client.getQueryData<MutableDaemonConfig>(daemonConfigQueryKey("test"))?.arkConnections[
      "ark-canonical"
    ].models?.two.endpoint,
  ).toBe("ep-two");
  expect(host.patch).not.toHaveBeenCalled();
});
it("dedicated Ark details follow the actual returned ID after add", async () => {
  mount(<ArkConnections serverId="test" />);
  await click("ark-details-ark-old");
  await click("ark-add-model-ark-old");
  await fill("ark-endpoint", "ep-three");
  await click("ark-save");
  await waitFor(() => expect(screen.getByTestId("ark-provider-detail-ark-canonical")).toBeTruthy());
});
it.each(["codex", "claude", "opencode", "not-in-catalog"])(
  "restores %s from saved tombstones without replacing its config",
  async (id) => {
    host.config.providers[id] = {
      excluded: true,
      label: "Retained title",
      command: ["retained"],
      modelLabels: { native: "Daily" },
      excludedModels: ["gone"],
    };
    snapshots();
    const { client } = mount(<SettingsParent initial="" />);
    await click("provider-list-add-row");
    await fill("provider-catalog-search", id);
    await click(`install-provider-${id}`);
    await waitFor(() => expect(screen.getByTestId("provider-detail-page")).toBeTruthy());
    expect(host.patch).toHaveBeenCalledWith({
      providers: { [id]: { enabled: true, excluded: false } },
    });
    expect(
      client.getQueryData<MutableDaemonConfig>(daemonConfigQueryKey("test"))?.providers[id],
    ).toMatchObject({ command: ["retained"], modelLabels: { native: "Daily" }, excluded: false });
  },
);
it("ordinary settings deletion leaves the detail even when refresh removes its actions", async () => {
  host.config.providers.codex = { label: "Codex" };
  snapshots();
  const { client } = mount(<SettingsParent initial="codex" />);
  host.refresh.mockImplementationOnce(async () => {
    client.setQueryData(providersSnapshotQueryKey("test", null), { entries: host.entries });
    await new Promise((resolve) => setTimeout(resolve, 100));
    return {};
  });
  await click("delete-provider-codex");
  await click("management-delete-confirm");
  await waitFor(() => expect(screen.getByTestId("provider-list")).toBeTruthy());
  expect(screen.queryByTestId("provider-detail-missing")).toBeNull();
});
it.each([false, true])(
  "picker parent alternate=%s exposes model actions and updates from refreshed cache",
  async (alternate) => {
    mount(<PickerParent alternate={alternate} />);
    if (!alternate)
      await act(async () => {
        await page.getByRole("button", { name: /One/ }).click();
      });
    else
      await act(async () => {
        await page
          .getByRole("button", { name: /Ark daily/ })
          .first()
          .click();
      });
    await click("rename-model-one");
    await fill("management-name", "Renamed");
    await click("management-name-save");
    await waitFor(() => expect(screen.queryByTestId("management-name-sheet")).toBeNull());
    await waitFor(() => expect(screen.getAllByText("Renamed").length).toBeGreaterThan(0));
  },
);

it.each(["settings", "dedicated"] as const)(
  "retains %s Ark selection through a delayed refresh during canonical save",
  async (parent) => {
    const { client } = mount(
      parent === "settings" ? <SettingsParent /> : <ArkConnections serverId="test" />,
    );
    if (parent === "dedicated") await click("ark-details-ark-old");
    host.refresh.mockImplementationOnce(async () => {
      client.setQueryData(providersSnapshotQueryKey("test", null), { entries: host.entries });
      await new Promise((resolve) => setTimeout(resolve, 150));
      return {};
    });
    await click("ark-add-model-ark-old");
    await fill("ark-endpoint", "ep-three");
    await click("ark-save");
    await waitFor(() => expect(screen.getByTestId("ark-add-model-ark-canonical")).toBeTruthy());
    expect(screen.queryByTestId("provider-detail-missing")).toBeNull();
  },
);

it.each([
  ["settings", "provider", false],
  ["settings", "provider", true],
  ["dedicated", "provider", false],
  ["dedicated", "provider", true],
  ["settings", "model", false],
  ["settings", "model", true],
  ["dedicated", "model", false],
  ["dedicated", "model", true],
] as const)(
  "%s %s deletion scope agent=%s survives cache refresh",
  async (parent, target, sync) => {
    const { client } = mount(
      parent === "settings" ? <SettingsParent /> : <ArkConnections serverId="test" />,
    );
    if (parent === "dedicated") await click("ark-details-ark-old");
    host.refresh.mockImplementationOnce(async () => {
      client.setQueryData(providersSnapshotQueryKey("test", null), { entries: host.entries });
      await new Promise((resolve) => setTimeout(resolve, 100));
      return {};
    });
    await click(target === "provider" ? "delete-provider-ark-old" : "delete-model-one");
    expect(screen.getByTestId("management-delete-summary").textContent).toContain("ep-one");
    if (sync) {
      await click("management-delete-agent");
      await click("management-delete-select-claude");
      expect(screen.getByTestId("management-delete-scope").textContent).toContain("claude");
    }
    await click("management-delete-confirm");
    await waitFor(() =>
      expect(host.manage).toHaveBeenCalledWith({
        action: "remove",
        connectionId: "ark-old",
        ...(target === "model" ? { modelId: "one" } : {}),
        scope: sync ? "agent" : "paseo",
        ...(sync ? { agent: "claude" } : {}),
      }),
    );
    if (target === "provider") {
      await waitFor(() =>
        expect(
          parent === "settings"
            ? screen.getByTestId("provider-list")
            : screen.queryByTestId("ark-provider-detail-ark-old"),
        ).toBe(parent === "settings" ? screen.getByTestId("provider-list") : null),
      );
      expect(screen.queryByTestId("provider-detail-missing")).toBeNull();
    } else {
      await waitFor(() => expect(screen.queryByTestId("delete-model-one")).toBeNull());
      expect(screen.getByTestId("delete-model-two")).toBeTruthy();
      expect(
        client.getQueryData<MutableDaemonConfig>(daemonConfigQueryKey("test"))?.arkConnections[
          "ark-old"
        ].models?.one,
      ).toBeUndefined();
    }
  },
);

it.each([false, true])(
  "picker alternate=%s retains details and locates the returned canonical ID",
  async (alternate) => {
    const { client } = mount(<PickerParent alternate={alternate} />);
    if (!alternate)
      await act(async () => {
        await page.getByRole("button", { name: /One/ }).click();
      });
    else
      await act(async () => {
        await page
          .getByRole("button", { name: /Ark daily/ })
          .first()
          .click();
      });
    await click("selector-header-settings-ark-old-codex");
    host.refresh.mockImplementationOnce(async () => {
      client.setQueryData(providersSnapshotQueryKey("test", null), { entries: host.entries });
      await new Promise((resolve) => setTimeout(resolve, 100));
      return {};
    });
    await click("ark-add-model-ark-old");
    await fill("ark-endpoint", "ep-three");
    await click("ark-save");
    await waitFor(() =>
      expect(screen.getByTestId("ark-provider-detail-ark-canonical")).toBeTruthy(),
    );
  },
);

it("resets deletion checkbox after cancel and ignores an old request after reopening normal settings", async () => {
  mount(<SettingsParent />);
  await click("delete-provider-ark-old");
  await click("management-delete-agent");
  await click("management-delete-cancel");
  await click("delete-provider-ark-old");
  expect(screen.getByTestId("management-delete-agent").getAttribute("aria-checked")).toBe("false");
  let reject!: (error: Error) => void;
  host.manage.mockImplementationOnce(
    () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
  );
  await click("management-delete-confirm");
  await click("management-delete-cancel");
  await click("delete-provider-ark-old");
  await act(async () => {
    reject(new Error("Late native failure"));
  });
  expect(screen.getByTestId("management-delete-sheet")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByTestId("provider-list")).toBeNull();
});

it.each(["provider", "model"])(
  "ordinary %s errors are localized and native deletion is disabled",
  async (target) => {
    host.config.providers.codex = { label: "Codex" };
    snapshots();
    await i18n.changeLanguage("zh-CN");
    mount(<SettingsParent initial="codex" />);
    host.patch.mockRejectedValueOnce(new Error("Private daemon failure"));
    await click(target === "provider" ? "delete-provider-codex" : "delete-model-native");
    expect(screen.getByTestId("management-delete-agent").getAttribute("aria-disabled")).toBe(
      "true",
    );
    await click("management-delete-confirm");
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(i18n.t("modelManagement.errors.failed")),
    );
    expect(screen.queryByText("Private daemon failure")).toBeNull();
  },
);

it.each(["ordinary-default", "ark-multi"])(
  "new-task production screen dispatches a valid %s selection",
  async (selection) => {
    const ordinary = selection === "ordinary-default";
    if (ordinary) {
      host.config.arkConnections = {};
      host.config.providers.codex = { label: "Codex" };
      snapshots();
      host.entries[0].models = [];
    }
    host.launch.mockRejectedValueOnce(new Error("Isolated launch reached"));
    mount(
      <div style={newTaskStyle}>
        <NewWorkspaceScreen
          serverId="test"
          projectId="project"
          sourceDirectory="/project"
          draftId={selection}
        />
      </div>,
    );
    await waitFor(() => expect(screen.getByTestId("workspace-create-submit")).toBeTruthy());
    await act(async () => {
      await page.getByRole("textbox").first().fill("Task");
    });
    await act(async () => {
      await page.getByRole("button", { name: /Select model/ }).click();
    });
    if (!ordinary) await click("model-provider-ark-old-codex");
    await click(ordinary ? "model-row-codex-" : "model-row-ark-old-codex-two");
    await click("workspace-create-submit");
    await waitFor(() => expect(host.launch).toHaveBeenCalledTimes(1));
    expect(host.launch).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: expect.objectContaining({
          config: expect.objectContaining({
            provider: ordinary ? "codex" : "ark-old-codex",
            model: ordinary ? undefined : "two",
          }),
        }),
      }),
    );
    await waitFor(() =>
      expect(screen.getAllByText("Isolated launch reached").length).toBeGreaterThan(0),
    );
    expect(screen.queryByText(i18n.t("newWorkspace.errors.selectModel"))).toBeNull();
  },
);

it("new-task production screen rejects launch after deleting the last Ark model", async () => {
  delete host.config.arkConnections["ark-old"].models!.two;
  snapshots();
  const { client } = mount(
    <div style={newTaskStyle}>
      <NewWorkspaceScreen
        serverId="test"
        projectId="project"
        sourceDirectory="/project"
        draftId="spec-fix"
      />
    </div>,
  );
  await waitFor(() => expect(screen.getByTestId("workspace-create-submit")).toBeTruthy());
  await act(async () => {
    await page.getByRole("textbox").first().fill("Task");
  });
  await click("combined-model-selector");
  await click("model-provider-ark-old-codex");
  await click("model-row-ark-old-codex-one");
  await waitFor(() => expect(screen.queryByTestId("agent-controls-model-sheet")).toBeNull());
  await click("combined-model-selector");
  await click("model-provider-ark-old-codex");
  await click("delete-model-one");
  await click("management-delete-confirm");
  await waitFor(() => expect(screen.queryByTestId("delete-model-one")).toBeNull());
  await waitFor(() =>
    expect(
      client
        .getQueryData<{ entries: ProviderSnapshotEntry[] }>(
          providersSnapshotQueryKey("test", "/project"),
        )
        ?.entries.every((entry) => !entry.models?.length),
    ).toBe(true),
  );
  await waitFor(() => expect(screen.queryByTestId("management-delete-sheet")).toBeNull());
  await act(async () => {
    await page
      .getByTestId("agent-controls-model-sheet")
      .getByRole("button", { name: "Close", exact: true })
      .click();
  });
  await waitFor(() => expect(screen.queryByTestId("agent-controls-model-sheet")).toBeNull());
  await click("workspace-create-submit");
  await waitFor(() =>
    expect(screen.getAllByText(i18n.t("newWorkspace.errors.selectModel")).length).toBeGreaterThan(
      0,
    ),
  );
  expect(host.launch).not.toHaveBeenCalled();
});

it.each(
  [false, true].flatMap((alternate) =>
    ["provider", "model"].flatMap((target) =>
      [false, true].map((sync) => ({ alternate, target, sync })),
    ),
  ),
)(
  "picker alternate=$alternate $target deletion scope agent=$sync refreshes the real parent",
  async ({ alternate, target, sync }) => {
    const { client } = mount(<PickerParent alternate={alternate} />);
    if (!alternate)
      await act(async () => {
        await page.getByRole("button", { name: /One/ }).click();
      });
    else
      await act(async () => {
        await page
          .getByRole("button", { name: /Ark daily/ })
          .first()
          .click();
      });
    if (target === "provider") {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 150));
      });
      await click("selector-header-settings-ark-old-codex");
      await click("delete-provider-ark-old");
    } else {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 150));
      });
      await click("delete-model-one");
    }
    if (sync) {
      await click("management-delete-agent");
      await click("management-delete-select-claude");
      expect(screen.getByTestId("management-delete-scope").textContent).toContain("claude");
    }
    await click("management-delete-confirm");
    await waitFor(() =>
      expect(host.manage).toHaveBeenCalledWith({
        action: "remove",
        connectionId: "ark-old",
        ...(target === "model" ? { modelId: "one" } : {}),
        scope: sync ? "agent" : "paseo",
        ...(sync ? { agent: "claude" } : {}),
      }),
    );
    await waitFor(() => expect(screen.queryByTestId("management-delete-sheet")).toBeNull());
    if (target === "provider") {
      await waitFor(() => expect(screen.queryByTestId("ark-provider-detail-ark-old")).toBeNull());
      expect(
        client.getQueryData<MutableDaemonConfig>(daemonConfigQueryKey("test"))?.arkConnections[
          "ark-old"
        ],
      ).toBeUndefined();
    } else {
      await waitFor(() => expect(screen.queryByTestId("delete-model-one")).toBeNull());
      expect(screen.getByTestId("delete-model-two")).toBeTruthy();
    }
    expect(screen.queryByTestId("provider-detail-missing")).toBeNull();
  },
);

it.each([false, true])(
  "ordinary model deletion updates picker alternate=%s without a native write",
  async (alternate) => {
    host.config.providers.codex = { label: "Codex" };
    snapshots();
    const { client } = mount(<PickerParent alternate={alternate} initial="codex" />);
    if (!alternate)
      await act(async () => {
        await page.getByRole("button", { name: /Native/ }).click();
      });
    else await click("model-provider-codex");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
    });
    await click("delete-model-native");
    await click("management-delete-confirm");
    await waitFor(() => expect(screen.queryByTestId("delete-model-native")).toBeNull());
    expect(
      client.getQueryData<MutableDaemonConfig>(daemonConfigQueryKey("test"))?.providers.codex
        .excludedModels,
    ).toEqual(["native"]);
    expect(host.manage).not.toHaveBeenCalled();
  },
);

it("external dismissal and late success cannot close a newer normal-settings deletion", async () => {
  mount(<SettingsParent />);
  let complete!: (value: unknown) => void;
  host.manage.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  await click("delete-provider-ark-old");
  await click("management-delete-agent");
  await click("management-delete-confirm");
  await act(async () => {
    await page
      .getByTestId("management-delete-sheet")
      .getByRole("button", { name: "Close", exact: true })
      .click();
  });
  await waitFor(() => expect(screen.queryByTestId("management-delete-sheet")).toBeNull());
  await click("delete-provider-ark-old");
  expect(screen.getByTestId("management-delete-agent").getAttribute("aria-checked")).toBe("false");
  await act(async () => {
    complete({
      saved: true,
      connections: structuredClone(host.config.arkConnections),
      connectionId: "ark-old",
      providerIds: ["ark-old-codex"],
    });
  });
  expect(screen.getByTestId("management-delete-sheet")).toBeTruthy();
  expect(screen.queryByTestId("provider-list")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});
