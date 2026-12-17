// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useTranslation } from "react-i18next";
import SettingsScreen, { type SettingsScreenProps } from "./settings-screen";
import { TokenStatisticsRoute } from "@/usage/token-statistics-route";
import { AgentProfilesPage } from "@/agent-profiles/settings/agent-profiles-section";
import type { AgentProfileFormSession } from "@/agent-profiles/internal/use-profile-form-model";
import { router } from "expo-router";
import { i18n } from "@/i18n/i18next";
import { WindowChromeRootRegion, useWindowChromeCorners } from "@/utils/desktop-window";
import type { PluginHostProps } from "@getpaseo/plugin/client";

const PLUGIN_VIEW = {
  kind: "plugin",
  serverId: "srv_YTcDvLL9NX0S",
  pluginId: "round3-settings-example",
  screenId: "display",
} as const;
const PROFILE_VIEW = { kind: "host", serverId: "host", section: "agents" } as const;
const BUDGET_VIEW = { kind: "usage-budget", serverId: "host" } as const;
const TEST_ROOT_STYLE: React.CSSProperties = { display: "flex", height: "100vh", width: "100%" };
const PROFILE_VIEWS = [PROFILE_VIEW, { ...PROFILE_VIEW, section: "agent-profiles" }] as const;
const HOST_ALIAS_CASES = [
  {
    view: { kind: "host", serverId: "host", section: "daemon" },
    canonical: "host",
    titleKey: "settings.hostSections.host",
  },
  {
    view: { kind: "host", serverId: "host", section: "agent-profiles" },
    canonical: "agents",
    titleKey: "settings.hostSections.agents",
  },
  {
    view: { kind: "host", serverId: "host", section: "pair-device" },
    canonical: "devices",
    titleKey: "devices.title",
  },
] as const;
const PLUGIN_INDEX_VIEW = { ...PLUGIN_VIEW, screenId: undefined };
const MISSING_SCREEN_VIEW = { ...PLUGIN_VIEW, screenId: "missing" };

function SettingsTestRoot({ view }: SettingsScreenProps) {
  return (
    <div style={TEST_ROOT_STYLE}>
      <WindowChromeRootRegion corners="both">
        <SettingsScreen view={view} />
      </WindowChromeRootRegion>
    </div>
  );
}

function TokenStatisticsTestRoot() {
  return (
    <div style={TEST_ROOT_STYLE}>
      <WindowChromeRootRegion corners="both">
        <TokenStatisticsRoute />
      </WindowChromeRootRegion>
    </div>
  );
}

const layout = vi.hoisted(() => ({ width: 1440, listeners: new Set<() => void>() }));
const settingsRouter = vi.hoisted(() => ({
  params: {} as Record<string, string | undefined>,
  back: vi.fn(),
  canGoBack: vi.fn(() => false),
  push: vi.fn(),
  replace: vi.fn(),
  dismissTo: vi.fn(),
}));
// Layout tests never receive wire messages. Avoid loading the large generated validator
// through unrelated settings imports, and fail if a test unexpectedly uses transport.
vi.mock("@getpaseo/protocol/validation/ws-outbound", () => ({
  validateWSOutboundMessage: () => {
    throw new Error("Settings layout tests must not receive wire messages");
  },
}));
vi.mock("expo-router", () => ({
  router: settingsRouter,
  useRouter: () => settingsRouter,
  usePathname: () => "/settings/hosts/host/usage-budget",
  useLocalSearchParams: () => settingsRouter.params,
  useNavigation: () => settingsRouter,
}));
const pluginState = vi.hoisted(() => ({
  connected: true,
  supported: true,
  requested: [] as string[],
}));
vi.mock("lucide-react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("lucide-react-native")>();
  return {
    ...actual,
    Stethoscope: actual.Settings,
    PanelsTopLeft: actual.Settings,
    MessageCircle: actual.Settings,
    Code2: actual.Settings,
    Webhook: actual.Settings,
    KeyRound: actual.Settings,
    FolderGit2: actual.Settings,
    Bell: actual.Settings,
    SlidersHorizontal: actual.Settings,
  };
});
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  SETTINGS_DESKTOP_SIDEBAR_WIDTH: 240,
  useIsCompactFormFactor: () =>
    React.useSyncExternalStore(
      (listener) => {
        layout.listeners.add(listener);
        return () => layout.listeners.delete(listener);
      },
      () => layout.width < 768,
    ),
}));
vi.mock("@react-navigation/native", () => ({ useFocusEffect: () => {} }));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: {}, isLoading: false, updateSettings: vi.fn() }),
  useSettings: () => ({ settings: {} }),
  parseTerminalScrollbackLines: vi.fn(),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [{ serverId: "host", label: "Test host", connections: [] }],
  useHostRuntimeIsConnected: () => pluginState.connected,
  useHostRuntimeClient: () => ({}),
  getHostRuntimeStore: () => ({ getSnapshot: () => null, subscribe: () => () => {} }),
  useHostRuntimeSnapshot: () => null,
  isHostRuntimeConnected: () => pluginState.connected,
  isHostRuntimeDirectoryLoading: () => false,
  getHostRuntimeConnectionStatusSince: () => null,
  useHostRuntimeConnectionStatus: () => "online",
  useHostRuntimeConnectionStatuses: () => ({}),
  useHostRuntimeLastError: () => null,
  useHostRuntimeHelloRejection: () => null,
  useHostRuntimeAgentDirectoryStatus: () => "ready",
  useHostRuntimeIsDirectoryLoading: () => false,
  useHostRegistryStatus: () => "ready",
  useHostRegistryLoaded: () => true,
  useHostConfirmation: () => ({}),
  useHostMutations: () => ({}),
  readInitialDaemonConnectionHint: () => null,
  hasConfiguredLocalDaemonOverride: () => false,
}));
vi.mock("@/runtime/host-features", () => ({
  hostSupportsFeature: () => pluginState.supported,
  useHostFeature: () => pluginState.supported,
  useHostFeatureAvailability: () => pluginState.supported,
  useHostFeatureMap: () => ({}),
  useHostFeatureAvailabilityMap: () => ({}),
  selectHostFeature: () => pluginState.supported,
}));
vi.mock("@/hooks/use-is-local-daemon", () => ({ useLocalDaemonServerId: () => null }));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useLastWorkspaceSelection: () => null,
  navigateToWorkspace: vi.fn(),
  navigateToLastWorkspace: vi.fn(),
}));
vi.mock("@/hosts/add-host", () => ({ useAddHost: () => vi.fn() }));
vi.mock("@/desktop/hooks/use-enable-built-in-daemon-option", () => ({
  useEnableBuiltInDaemonOption: () => ({ visible: false }),
}));
vi.mock("@/contexts/voice-context", () => ({ useVoiceAudioEngineOptional: () => null }));
vi.mock("@/desktop/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/desktop/host")>()),
  isElectronRuntime: () => true,
  isElectronRuntimeMac: () => false,
}));
vi.mock("@/desktop/updates/use-desktop-app-updater", () => ({
  useDesktopAppUpdater: () => ({}),
}));
vi.mock("@/components/hosts/host-picker", () => ({ HostPicker: () => null }));
vi.mock("@/usage/usage-screen", () => ({
  UsageScreen: UsageBudgetTestContent,
}));
vi.mock("@/usage/usage-scope-screen", () => ({
  UsageScopeScreen: ({ serverId, initialFilters, initialScope }: Record<string, unknown>) => (
    <div data-testid="token-test-content">
      {JSON.stringify({ serverId, initialFilters, initialScope })}
    </div>
  ),
}));
vi.mock("@/components/host-route-bootstrap-boundary", () => ({
  HostRouteBootstrapBoundary: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/host-status-dot", () => ({ HostStatusDot: () => null }));
vi.mock("@/components/pair-device-section", () => ({ PairDeviceSection: () => null }));
vi.mock("@/screens/settings/appearance/appearance-section", () => ({
  AppearanceSection: () => null,
}));
vi.mock("@/screens/settings/open-location/open-location-section", () => ({
  OpenLocationSection: () => null,
}));
vi.mock("@/screens/settings/chat/chat-section", () => ({ ChatSection: () => null }));
vi.mock("@/screens/settings/general/sending-section", () => ({ SendingSection: () => null }));
vi.mock("@/screens/settings/terminal/terminal-section", () => ({ TerminalSection: () => null }));
vi.mock("@/screens/settings/sidebar/sidebar-nav-section", () => ({
  SidebarNavSection: () => null,
}));
vi.mock("@/screens/settings/files-section", () => ({ FilesSection: () => null }));
vi.mock("@/screens/settings/client-hosts-page", () => ({
  ClientHostDetailPage: () => null,
  ClientHostsSection: () => null,
}));
vi.mock("@/provider-settings", () => ({ ProviderDetailPage: () => null }));
vi.mock("@/provider-settings/internal/api-provider-detail-page", () => ({
  ApiProviderDetailPage: () => null,
}));
vi.mock("@/provider-settings/internal/ark-settings-view", () => ({
  useArkSettingsView: (view: unknown) => view,
}));
vi.mock("@/screens/settings/voice/voice-page", () => ({ HostVoicePage: () => null }));
vi.mock("@/screens/settings/keyboard-shortcuts-section", () => ({
  KeyboardShortcutsSection: () => null,
}));
vi.mock("@/screens/settings/editor-section", () => ({ EditorSection: () => null }));
vi.mock("@/desktop/components/desktop-permissions-section", () => ({
  DesktopPermissionsSection: () => null,
}));
vi.mock("@/desktop/components/desktop-notifications-section", () => ({
  DesktopNotificationsSection: () => null,
}));
vi.mock("@/desktop/components/desktop-attention-settings-section", () => ({
  DesktopAttentionSettingsSection: () => null,
}));
vi.mock("@/desktop/components/desktop-notification-preferences-section", () => ({
  DesktopNotificationPreferencesSection: () => null,
}));
vi.mock("@/desktop/browser/settings/browser-data-section", () => ({
  BrowserDataSection: () => null,
}));
vi.mock("@/desktop/components/integrations-section", () => ({ IntegrationsSection: () => null }));
vi.mock("@/screens/settings/security/host-security-page", () => ({ HostSecurityPage: () => null }));
vi.mock("@/screens/settings/hooks/host-hooks-page", () => ({ HostHooksPage: () => null }));
vi.mock("@/screens/settings/tools/tool-catalog-page", () => ({ ToolCatalogPage: () => null }));
vi.mock("@/screens/settings/metadata-generation-page", () => ({
  MetadataGenerationPage: () => null,
}));
vi.mock("@/screens/projects-screen", () => ({ default: () => null }));
vi.mock("@/screens/settings/knowledge/knowledge-management-section", () => ({
  KnowledgeManagementSection: () => null,
}));
vi.mock("@/screens/project-settings-screen", () => ({ default: () => null }));
vi.mock("@/screens/project-lark-group-screen", () => ({ default: () => null }));
vi.mock("@/screens/project-lark-groups-screen", () => ({ default: () => null }));
vi.mock("@/screens/settings/memory/memory-management-screen", () => ({
  MemoryManagementScreen: () => null,
}));
vi.mock("@/screens/settings/shared/host-resource-sync-page", () => ({
  HostResourceSyncPage: () => null,
}));
vi.mock("@/screens/settings/host-page", () => ({
  HostAgentsPage: ({ serverId }: { serverId: string }) => <AgentProfilesPage serverId={serverId} />,
  HostSettingsPage: () => null,
  HostAssistantEditorPage: () => null,
  HostAssistantMemoryEditorPage: () => null,
  HostAssistantsPage: () => null,
  HostChannelsPage: () => null,
  HostInstructionTemplateEditorPage: () => null,
  HostInstructionTemplatesPage: () => null,
  HostMemoryPage: () => null,
  HostMemorySettingsPage: () => null,
  HostMcpEditorPage: () => null,
  HostMcpPage: () => null,
  HostPluginsPage: () => null,
  HostSkillEditorPage: () => null,
  HostSkillsPage: () => null,
  HostTeamEditorPage: () => null,
  HostConnectionsPage: () => null,
  HostLocalRelayPage: () => null,
  HostWorkspacesPage: () => null,
  HostProvidersPage: () => null,
  HostUsagePage: () => null,
  HostModelApiPage: () => null,
  HostExecutionProfilePage: () => null,
  HostExternalSessionPage: () => null,
  HostTerminalsPage: () => null,
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: vi.fn() }) }));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: [] }),
}));
vi.mock("@/agent-profiles/internal/use-agent-profiles", () => ({
  useAgentProfiles: () => ({ profiles: [], isSupported: true, mutateProfiles: vi.fn() }),
  removeAgentProfileById: vi.fn(),
}));
vi.mock("@/agent-profiles/internal/use-profile-form-inputs", () => ({
  useAgentProfileFormCatalog: () => {},
  useAgentProfileFormControls: () => {},
}));
vi.mock("@/components/draggable-list", () => ({ DraggableList: () => null }));
vi.mock("@/agent-profiles/settings/agent-profile-row", () => ({
  AgentProfileRow: () => null,
  ROSTER_COL_PROFILE_WIDTH: 200,
  ROSTER_COL_RUNTIME_WIDTH: 200,
  ROSTER_TRAILING_WIDTH: 40,
}));
vi.mock("@/agent-profiles/settings/agent-profile-drawer", () => ({
  AGENT_PROFILE_DRAWER_WIDTH: 440,
  AgentProfileDrawer: ProfileDialogFrame,
}));
vi.mock("@/agent-profiles/settings/agent-profile-edit-modal", () => ({
  AgentProfileEditModal: ProfileDialogFrame,
}));
vi.mock("@/plugins/registry", () => ({
  useInstalledPlugin: (serverId: string, pluginId: string) => {
    pluginState.requested.push(`${serverId}/${pluginId}`);
    if (pluginId !== "round3-settings-example") return undefined;
    return {
      id: pluginId,
      serverId,
      locale: "en",
      settingsScreens: [{ id: "display", title: "Display", Component: MonitorSettings }],
      i18n: { resolve: (value: string) => value },
    };
  },
  usePluginCatalogStatus: () => "ready",
  usePluginEvaluationError: () => undefined,
  useInstalledPlugins: () => [],
  usePluginInstallations: () => [],
}));
vi.mock("@/plugins/gallery/queries", () => ({
  useLivePluginList: () => ({ data: [], isLoading: false }),
  usePluginListing: () => ({ data: undefined, isLoading: false }),
  usePluginDirectory: () => ({ query: { data: undefined } }),
  usePluginUpdates: () => ({ data: [] }),
  usePrefetchPluginListing: () => vi.fn(),
}));
vi.mock("@/plugins/gallery/operations", () => ({
  usePluginOperation: () => undefined,
  updatePlugins: vi.fn(),
  dismissFailedOperation: vi.fn(),
  pluginUpdatesQueryKey: () => [],
  installPlugin: vi.fn(),
}));
vi.mock("@/plugins/gallery/install-sheet", () => ({
  InstallPluginSheet: () => null,
  useHostLabel: () => "Test host",
}));
vi.mock("@/plugins/gallery/menus", () => ({
  PluginActionsMenu: () => null,
  PluginGalleryMenu: () => null,
}));
vi.mock("@/plugins/gallery/install-control", () => ({ ListingInstallControl: () => null }));
vi.mock("@/plugins/gallery/plugin-scorecard", () => ({
  PluginScorecardTab: () => null,
  ScorecardGlanceCard: () => null,
  SemaphoreBar: () => null,
}));
vi.mock("@/plugins/gallery/plugin-sidebar", () => ({
  AuthorCard: () => null,
  DetailsCard: () => null,
}));
vi.mock("@/plugins/gallery/plugin-updates", () => ({ PluginUpdatesTab: () => null }));
vi.mock("@/plugins/gallery/related-plugins", () => ({ RelatedPluginsSection: () => null }));
vi.mock("@/components/markdown/parser-ready", () => ({
  useMarkdownParserReady: () => true,
  preloadMarkdownParser: vi.fn(),
}));
vi.mock("@/components/markdown/renderer", () => ({ MarkdownRenderer: () => null }));
vi.mock("@/plugins/installation-provider", () => ({
  PluginInstallationProvider: ({ children }: { children: React.ReactNode }) => children,
  usePluginInstallationServerId: () => "host",
  usePluginInstallationServerIdBridge: () => ({}),
}));

function MonitorSettings({ host, layout: pluginLayout }: PluginHostProps) {
  const [enabled, setEnabled] = React.useState(false);
  const toggle = React.useCallback(() => setEnabled((value) => !value), []);
  return (
    <div>
      <output data-testid="plugin-host-layout">
        {host.id}:{String(pluginLayout.compact)}
      </output>
      <button type="button" role="switch" aria-checked={enabled} onClick={toggle}>
        Agent monitor
      </button>
    </div>
  );
}

function UsageBudgetTestContent({ serverId }: { serverId: string }) {
  const [amount, setAmount] = React.useState("");
  const changeAmount = React.useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => setAmount(event.target.value),
    [],
  );
  return (
    <div data-testid="budget-test-content">
      <span>{serverId}</span>
      <input aria-label="预算草稿" value={amount} onChange={changeAmount} />
    </div>
  );
}

// Only the framing is replaced. The page's open target, editor host and form
// session/model are production components, below the real SettingsScreen tree.
function ProfileDialogFrame({ session }: { session: AgentProfileFormSession }) {
  const { t } = useTranslation();
  const corners = useWindowChromeCorners();
  const changeName = React.useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      session.model.setName(event.target.value);
    },
    [session.model],
  );
  return (
    <div role="dialog" aria-label={t("settings.host.agentProfiles.addProfileTitle")}>
      <input aria-label="profile-draft-name" value={session.state.name} onChange={changeName} />
      <output data-testid="profile-dirty">{String(session.isDirty)}</output>
      <output data-testid="profile-chrome-corners">{corners}</output>
    </div>
  );
}

beforeEach(() => {
  layout.width = 1440;
  settingsRouter.params = {};
  settingsRouter.canGoBack.mockReturnValue(false);
  pluginState.connected = true;
  pluginState.supported = true;
  pluginState.requested = [];
  vi.clearAllMocks();
  Object.assign(router, { dismissTo: vi.fn() });
  vi.stubGlobal("React", React);
});

it("plugin 设置 leaf 经 SettingsScreen 和现有 PluginPage 渲染注册屏幕，可交互", () => {
  const view = render(<SettingsTestRoot view={PLUGIN_VIEW} />);
  const monitor = view.getByRole("switch", { name: "Agent monitor" });
  expect(view.getByTestId("plugin-host-layout").textContent).toBe("srv_YTcDvLL9NX0S:false");
  expect(monitor.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(monitor);
  expect(monitor.getAttribute("aria-checked")).toBe("true");
  expect(pluginState.requested).toContain("srv_YTcDvLL9NX0S/round3-settings-example");
  expect(view.getByTestId("settings-detail-header-title").textContent).toBe(
    "round3-settings-example",
  );
  layout.width = 580;
  view.rerender(<SettingsTestRoot view={PLUGIN_VIEW} />);
  expect(view.getByRole("switch", { name: "Agent monitor" })).toBe(monitor);
  expect(monitor.getAttribute("aria-checked")).toBe("true");
  expect(view.getByTestId("plugin-host-layout").textContent).toBe("srv_YTcDvLL9NX0S:true");
  fireEvent.click(view.getByTestId("settings-detail-back"));
  expect(router.dismissTo).toHaveBeenCalledWith("/settings/hosts/srv_YTcDvLL9NX0S/plugins");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each(HOST_ALIAS_CASES)(
  "selects one canonical entry and title for the $view.section legacy URL",
  ({ view: hostView, canonical, titleKey }) => {
    const view = render(<SettingsTestRoot view={hostView} />);
    expect(
      view.getByTestId(`settings-host-section-${canonical}`).getAttribute("aria-selected"),
    ).toBe("true");
    for (const alias of ["daemon", "agent-profiles", "pair-device"]) {
      expect(view.queryByTestId(`settings-host-section-${alias}`)).toBeNull();
    }
    expect(view.getAllByTestId("settings-detail-header-title")[0].textContent).toBe(
      i18n.t(titleKey),
    );
    layout.width = 580;
    view.rerender(<SettingsTestRoot view={hostView} />);
    expect(view.getAllByTestId("settings-detail-header-title")[0].textContent).toBe(
      i18n.t(titleKey),
    );
    expect(view.queryByTestId("settings-sidebar")).toBeNull();
  },
);

it.each(PROFILE_VIEWS)(
  "SettingsScreen $section 在 1440→580→1440 保留真实 Profile 编辑会话和未保存草稿",
  (profileView) => {
    const view = render(<SettingsTestRoot view={profileView} />);
    const detailPane = view.getByTestId("settings-detail-pane");
    expect(view.queryByTestId("settings-sidebar")).not.toBeNull();
    fireEvent.click(view.getByTestId("agent-profiles-add-button"));
    const originalInput = view.getByLabelText("profile-draft-name");
    fireEvent.change(originalInput, { target: { value: "unsaved resize draft" } });
    expect(view.getByTestId("profile-dirty").textContent).toBe("true");
    expect(view.getByTestId("profile-chrome-corners").textContent).toBe("top-right");
    layout.width = 580;
    view.rerender(<SettingsTestRoot view={profileView} />);
    expect(view.getByRole("dialog")).not.toBeNull();
    expect(view.getByTestId("settings-detail-pane")).toBe(detailPane);
    expect(view.queryByTestId("settings-sidebar")).toBeNull();
    expect(view.getByTestId("profile-chrome-corners").textContent).toBe("both");
    expect(view.getByLabelText("profile-draft-name")).toBe(originalInput);
    expect((originalInput as HTMLInputElement).value).toBe("unsaved resize draft");
    expect(view.getByTestId("profile-dirty").textContent).toBe("true");
    layout.width = 1440;
    view.rerender(<SettingsTestRoot view={profileView} />);
    expect(view.getByLabelText("profile-draft-name")).toBe(originalInput);
    expect(view.getByTestId("profile-dirty").textContent).toBe("true");
    expect(view.getByTestId("settings-detail-pane")).toBe(detailPane);
    expect(view.queryByTestId("settings-sidebar")).not.toBeNull();
    expect(view.getByTestId("profile-chrome-corners").textContent).toBe("top-right");
  },
);

it("plugin index 复用已有页面并选择首个注册设置屏幕", () => {
  const view = render(<SettingsTestRoot view={PLUGIN_INDEX_VIEW} />);
  expect(view.getByRole("switch", { name: "Agent monitor" }).getAttribute("aria-checked")).toBe(
    "false",
  );
});

it("budget 二级页保留左侧设置导航，并在右侧显示标准返回页头", async () => {
  if ("__vitest_browser__" in globalThis) {
    const { page } = await import("vitest/browser");
    await page.viewport(1440, 900);
  }
  const view = render(<SettingsTestRoot view={BUDGET_VIEW} />);
  const sidebar = view.getByTestId("settings-sidebar");
  const detail = view.getByTestId("settings-detail-pane");
  expect(view.getByTestId("settings-host-section-usage").getAttribute("aria-selected")).toBe(
    "true",
  );
  expect(view.getByTestId("settings-detail-header-title").textContent).toBe("预算与高级详情");
  expect(detail.contains(view.getByTestId("budget-test-content"))).toBe(true);
  expect(sidebar.contains(view.getByTestId("budget-test-content"))).toBe(false);
  if ("__vitest_browser__" in globalThis) {
    const { page } = await import("vitest/browser");
    const sidebarRect = sidebar.getBoundingClientRect();
    const detailRect = detail.getBoundingClientRect();
    expect(sidebarRect.width).toBeGreaterThan(100);
    expect(sidebarRect.right).toBeLessThanOrEqual(detailRect.left);
    await page.screenshot({
      path: "/Users/bytedance/.cache/paseo-usage-budget-sidebar-20261216/budget-sidebar.png",
    });
  }
  fireEvent.click(view.getByTestId("settings-detail-back"));
  expect(router.dismissTo).toHaveBeenCalledWith("/settings/hosts/host/usage");
});

it.each([true, false])(
  "Token 快捷二级页保留左侧导航、机器人筛选及返回行为（历史：%s）",
  async (history) => {
    if ("__vitest_browser__" in globalThis) {
      const { page } = await import("vitest/browser");
      await page.viewport(1440, 900);
    }
    settingsRouter.params = { serverId: "host", botId: "bot-1", scope: "bot" };
    settingsRouter.canGoBack.mockReturnValue(history);
    const view = render(<TokenStatisticsTestRoot />);
    const sidebar = view.getByTestId("settings-sidebar");
    const detail = view.getByTestId("settings-detail-pane");
    const content = view.getByTestId("token-test-content");
    expect(detail.contains(content)).toBe(true);
    expect(sidebar.contains(content)).toBe(false);
    expect(view.getByTestId("settings-detail-header-title").textContent).toBe("Token 统计");
    expect(content.textContent).toBe(
      JSON.stringify({ serverId: "host", initialFilters: { botId: "bot-1" }, initialScope: "bot" }),
    );
    expect(view.getByTestId("settings-host-section-usage").getAttribute("aria-selected")).toBe(
      "true",
    );
    if ("__vitest_browser__" in globalThis) {
      const { page } = await import("vitest/browser");
      const sidebarRect = sidebar.getBoundingClientRect();
      const detailRect = detail.getBoundingClientRect();
      expect(sidebarRect.width).toBeGreaterThan(100);
      expect(sidebarRect.right).toBeLessThanOrEqual(detailRect.left);
      await page.screenshot({
        path: `/Users/bytedance/.cache/paseo-token-statistics-sidebar-20261217/token-sidebar-${history}.png`,
      });
    }
    fireEvent.click(view.getByTestId("settings-detail-back"));
    if (history) expect(settingsRouter.back).toHaveBeenCalledOnce();
    else expect(router.dismissTo).toHaveBeenCalledWith("/settings/hosts/host/usage");
  },
);

it.each([
  { params: { projectId: "project-1" }, filters: { projectId: "project-1" }, scope: "project" },
  {
    params: { taskId: "task-1", taskType: "lark-command", scope: "task" },
    filters: { taskId: "task-1", taskType: "lark-command" },
    scope: "task",
  },
])(
  "Token $scope 二级页在桌面和窄屏切换时保留来源筛选与返回",
  async ({ params, filters, scope }) => {
    settingsRouter.params = { serverId: "host", ...params };
    const view = render(<TokenStatisticsTestRoot />);
    const pane = view.getByTestId("settings-detail-pane");
    const content = view.getByTestId("token-test-content");
    expect(content.textContent).toBe(
      JSON.stringify({ serverId: "host", initialFilters: filters, initialScope: scope }),
    );
    act(() => {
      layout.width = 580;
      layout.listeners.forEach((listener) => listener());
    });
    if ("__vitest_browser__" in globalThis) {
      const { page } = await import("vitest/browser");
      await page.viewport(580, 900);
    }
    view.rerender(<TokenStatisticsTestRoot />);
    expect(view.queryByTestId("settings-sidebar")).toBeNull();
    expect(view.getByTestId("settings-detail-pane")).toBe(pane);
    expect(view.getByTestId("token-test-content")).toBe(content);
    expect(view.getByTestId("settings-detail-header-title").textContent).toBe("Token 统计");
    if ("__vitest_browser__" in globalThis) {
      const { page } = await import("vitest/browser");
      const rect = pane.getBoundingClientRect();
      expect(rect.width).toBeGreaterThan(500);
      expect(rect.left).toBeGreaterThanOrEqual(0);
      expect(rect.right).toBeLessThanOrEqual(580);
      await page.screenshot({
        path: `/Users/bytedance/.cache/paseo-token-statistics-sidebar-20261217/token-narrow-${scope}.png`,
      });
      await page.viewport(1440, 900);
    }
    act(() => {
      layout.width = 1440;
      layout.listeners.forEach((listener) => listener());
    });
    view.rerender(<TokenStatisticsTestRoot />);
    expect(view.queryByTestId("settings-sidebar")).not.toBeNull();
    expect(view.getByTestId("token-test-content")).toBe(content);
    fireEvent.click(view.getByTestId("settings-detail-back"));
    expect(router.dismissTo).toHaveBeenCalledWith("/settings/hosts/host/usage");
  },
);

it("budget 二级页在桌面与窄屏切换时保留预算草稿和内容区域", () => {
  const view = render(<SettingsTestRoot view={BUDGET_VIEW} />);
  const pane = view.getByTestId("settings-detail-pane");
  const input = view.getByLabelText("预算草稿");
  fireEvent.change(input, { target: { value: "25" } });
  layout.width = 580;
  view.rerender(<SettingsTestRoot view={BUDGET_VIEW} />);
  expect(view.queryByTestId("settings-sidebar")).toBeNull();
  expect(view.getByTestId("settings-detail-pane")).toBe(pane);
  expect(view.getByLabelText("预算草稿")).toBe(input);
  expect((input as HTMLInputElement).value).toBe("25");
  expect(view.getByTestId("settings-detail-header-title").textContent).toBe("预算与高级详情");
  layout.width = 1440;
  view.rerender(<SettingsTestRoot view={BUDGET_VIEW} />);
  expect(view.getByTestId("settings-sidebar")).toBeTruthy();
  expect(view.getByTestId("settings-detail-pane")).toBe(pane);
  expect(view.getByLabelText("预算草稿")).toBe(input);
});

it("plugin 设置断线、能力缺失、屏幕不存在均显示既有消息而非空白", () => {
  pluginState.connected = false;
  const view = render(<SettingsTestRoot view={PLUGIN_VIEW} />);
  expect(view.getByText(i18n.t("settings.plugins.screens.offline"))).not.toBeNull();
  expect(view.queryByRole("switch", { name: "Agent monitor" })).toBeNull();
  pluginState.connected = true;
  pluginState.supported = false;
  view.rerender(<SettingsTestRoot view={PLUGIN_VIEW} />);
  expect(view.getByText(i18n.t("settings.plugins.screens.update"))).not.toBeNull();
  pluginState.supported = true;
  view.rerender(<SettingsTestRoot view={MISSING_SCREEN_VIEW} />);
  expect(view.getByText(i18n.t("settings.plugins.screens.unavailable"))).not.toBeNull();
  expect(view.queryByRole("switch", { name: "Agent monitor" })).toBeNull();
});
