import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ComponentType, ReactNode } from "react";
import {
  Alert,
  ScrollView,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type PressableStateCallbackType,
} from "react-native";
import { PressHighlight } from "@/components/ui/press-highlight";
import { FormTextInput } from "@/components/ui/form-field";
import { useRouter } from "expo-router";
import { useFocusEffect } from "@react-navigation/native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
// oxlint-disable-next-line no-restricted-imports -- Preserves the upstream grandfathered implementation in the branch overlay.
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Buffer } from "buffer";
import {
  ArrowLeft,
  Settings,
  Palette,
  Server,
  Network,
  Bot,
  Boxes,
  Gauge,
  Keyboard,
  Stethoscope,
  Info,
  Bell,
  Shield,
  Puzzle,
  Plus,
  FolderGit2,
  SquareTerminal,
  Code2,
  Smartphone,
  MessageCircle,
  Wrench,
  KeyRound,
  Brain,
  BookOpen,
  Sparkles,
  Blocks,
  PanelsTopLeft,
  PanelLeft,
  Laptop,
  Mic,
  Webhook,
  Cpu,
  SlidersHorizontal,
  Terminal,
} from "lucide-react-native";
import { DropdownTrigger } from "@/components/ui/dropdown-trigger";
import { ComboboxTrigger } from "@/components/ui/combobox-trigger";
import { SidebarHeaderRow } from "@/components/sidebar/sidebar-header-row";
import { SidebarSeparator } from "@/components/sidebar/sidebar-separator";
import { HostPicker as SharedHostPicker } from "@/components/hosts/host-picker";
import { HostStatusDot } from "@/components/host-status-dot";
import { ScreenTitle } from "@/components/headers/screen-title";
import { HeaderIconBadge } from "@/components/headers/header-icon-badge";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { AppearanceSection } from "@/screens/settings/appearance/appearance-section";
import { OpenLocationSection } from "@/screens/settings/open-location/open-location-section";
import { ChatSection } from "@/screens/settings/chat/chat-section";
import { SendingSection } from "@/screens/settings/general/sending-section";
import { TerminalSection } from "@/screens/settings/terminal/terminal-section";
import { SidebarNavSection } from "@/screens/settings/sidebar/sidebar-nav-section";
import { FilesSection } from "@/screens/settings/files-section";
import { ClientHostDetailPage, ClientHostsSection } from "@/screens/settings/client-hosts-page";
import { ApiProviderDetailPage } from "@/provider-settings/internal/api-provider-detail-page";
import { useArkSettingsView } from "@/provider-settings/internal/ark-settings-view";
import { HostVoicePage } from "@/screens/settings/voice/voice-page";
import {
  useAppSettings,
  useSettings,
  parseTerminalScrollbackLines,
  type AppSettings,
  type SendBehavior,
  type ServiceUrlBehavior,
  type Settings as EffectiveSettings,
} from "@/hooks/use-settings";
import { useHostRuntimeIsConnected, useHosts } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import {
  orderHostsLocalFirst,
  resolveActiveHostServerId,
  type HostProfile,
} from "@/types/host-connection";
import { TitlebarDragRegion } from "@/components/desktop/titlebar-drag-region";
import { WindowChromeRegion, WindowChromeSafeArea } from "@/utils/desktop-window";
import { confirmDialog } from "@/utils/confirm-dialog";
import { BackHeader } from "@/components/headers/back-header";
import { ScreenHeader } from "@/components/headers/screen-header";
import { useAddHost } from "@/hosts/add-host";
import { SystemProcessesScreen } from "@/process-management/system-screen";
import { PairDeviceSection } from "@/components/pair-device-section";
import { KeyboardShortcutsSection } from "@/screens/settings/keyboard-shortcuts-section";
import { EditorSection } from "@/screens/settings/editor-section";
import { Button } from "@/components/ui/button";
import { CommunityLinks } from "@/components/community-links";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { DesktopPermissionsSection } from "@/desktop/components/desktop-permissions-section";
import { DesktopNotificationsSection } from "@/desktop/components/desktop-notifications-section";
import { DesktopAttentionSettingsSection } from "@/desktop/components/desktop-attention-settings-section";
import { DesktopNotificationPreferencesSection } from "@/desktop/components/desktop-notification-preferences-section";
import { BrowserDataSection } from "@/desktop/browser/settings/browser-data-section";
import { IntegrationsSection } from "@/desktop/components/integrations-section";
import { isElectronRuntime } from "@/desktop/host";
import { useDesktopAppUpdater } from "@/desktop/updates/use-desktop-app-updater";
import { formatVersionWithPrefix } from "@/desktop/updates/desktop-updates";
import { resolveAppVersion } from "@/utils/app-version";
import { useAppDiagnosticStore } from "@/diagnostics/store";
import { settingsStyles } from "@/styles/settings";
import { THINKING_TONE_NATIVE_PCM_BASE64 } from "@/utils/thinking-tone.native-pcm";
import { useVoiceAudioEngineOptional } from "@/contexts/voice-context";
import {
  LANGUAGE_OPTIONS,
  formatLanguageOptionLabel,
  parseAppLanguage,
  type AppLanguage,
  type SupportedLocale,
} from "@/i18n/locales";
import {
  HostConnectionsPage,
  HostLocalRelayPage,
  HostAgentsPage,
  HostSettingsPage,
  HostProvidersPage,
  HostAssistantsPage,
  HostMemoryPage,
  HostMcpPage,
  HostSkillsPage,
  HostChannelsPage,
  HostPluginsPage,
  HostUsagePage,
  HostModelApiPage,
  HostExecutionProfilePage,
  HostExternalSessionPage,
  HostWorkspacesPage,
  HostTerminalsPage,
} from "@/screens/settings/host-page";
import { HostSecurityPage } from "@/screens/settings/security/host-security-page";
import {
  SecurityRequestPageNavigationProvider,
  useSecurityRequestPageNavigation,
} from "@/screens/settings/security/security-request-page-navigation";
import { HostHooksPage } from "@/screens/settings/hooks/host-hooks-page";
import { ToolCatalogPage } from "@/screens/settings/tools/tool-catalog-page";
import { CliLoginProfilesSection } from "@/screens/settings/tools/cli-login-profiles-section";
import { ResourceSourceUpdatesSection } from "@/resource-sources/resource-source-updates-section";
import { MetadataGenerationPage } from "@/screens/settings/metadata-generation-page";
import ProjectsScreen from "@/screens/projects-screen";
import { MEMORY_SETTINGS_PAGE_TITLES } from "@/screens/settings/memory/memory-settings-page-titles";
import { KnowledgeManagementSection } from "@/screens/settings/knowledge/knowledge-management-section";
import {
  getResourceDetailHeader,
  renderNestedSettingsContent,
  type SettingsDetailHeader,
} from "@/screens/settings/settings-feature-routes";
import { SettingsDetailNavigationHeader } from "@/screens/settings/settings-detail-navigation-header";
import type { LarkChannelDetailNavigation } from "@/screens/settings/channels/lark-channel-section";
import { getHostSectionAfterHostSwitch } from "@/screens/settings/settings-feature-route-model";
import { ClientIdentitySettingsRows } from "@/screens/settings/client-identity-settings-rows";
import { SETTINGS_DESKTOP_SIDEBAR_WIDTH, useIsCompactFormFactor } from "@/constants/layout";
import { useLocalDaemonServerId } from "@/hooks/use-is-local-daemon";
import {
  type EnableBuiltInDaemonOption,
  useEnableBuiltInDaemonOption,
} from "@/desktop/hooks/use-enable-built-in-daemon-option";
import {
  buildClientHostSettingsRoute,
  buildSettingsSectionRoute,
  type SettingsSectionSlug,
} from "@/utils/host-routes";
import { buildSettingsHostSectionRoute, type HostSectionSlug } from "@/utils/host-feature-routes";
import { useLastWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { returnFromSettings, type SettingsView } from "@/navigation/settings-feature-navigation";
import { returnFromSettings as returnFromCoreSettings } from "@/navigation/settings-navigation";
import { isWeb } from "@/constants/platform";

// ---------------------------------------------------------------------------
// View model
// ---------------------------------------------------------------------------

interface SidebarSectionItem {
  id: SettingsSectionSlug;
  labelKey: string;
  icon: ComponentType<{ size: number; color: string }>;
  desktopOnly?: boolean;
  webOnly?: boolean;
}

const SIDEBAR_SECTION_ITEMS: SidebarSectionItem[] = [
  { id: "general", labelKey: "settings.sections.general", icon: Settings },
  { id: "hosts", labelKey: "settings.sections.hosts", icon: Laptop },
  { id: "appearance", labelKey: "settings.sections.appearance", icon: Palette },
  { id: "sidebar", labelKey: "settings.sections.sidebar", icon: PanelLeft },
  { id: "chat", labelKey: "settings.sections.chatAndPanes", icon: MessageCircle },
  {
    id: "layout",
    labelKey: "settings.sections.layout",
    icon: PanelsTopLeft,
    desktopOnly: true,
  },
  {
    id: "editor",
    labelKey: "settings.sections.editor",
    icon: Code2,
    webOnly: true,
  },
  {
    id: "shortcuts",
    labelKey: "settings.sections.shortcuts",
    icon: Keyboard,
    desktopOnly: true,
  },
  {
    id: "integrations",
    labelKey: "settings.sections.integrations",
    icon: Puzzle,
    desktopOnly: true,
  },
  {
    id: "notifications",
    labelKey: "settings.sections.notifications",
    icon: Bell,
    desktopOnly: true,
  },
  {
    id: "permissions",
    labelKey: "settings.sections.permissions",
    icon: Shield,
    desktopOnly: true,
  },
  {
    id: "diagnostics",
    labelKey: "settings.sections.diagnostics",
    icon: Stethoscope,
  },
  { id: "about", labelKey: "settings.sections.about", icon: Info },
];

interface HostSectionItem {
  id: HostSectionSlug;
  labelKey: string;
  icon: ComponentType<{ size: number; color: string }>;
}

const HOST_SECTION_ITEMS: HostSectionItem[] = [
  { id: "host", labelKey: "settings.hostSections.host", icon: Server },
  {
    id: "projects",
    labelKey: "settings.hostSections.projects",
    icon: FolderGit2,
  },
  {
    id: "connections",
    labelKey: "settings.hostSections.connections",
    icon: Network,
  },
  {
    id: "security",
    labelKey: "settings.hostSections.security",
    icon: Shield,
  },
  {
    id: "hooks",
    labelKey: "settings.hostSections.hooks",
    icon: Webhook,
  },
  { id: "devices", labelKey: "devices.title", icon: Smartphone },
  { id: "agents", labelKey: "settings.hostSections.agents", icon: Bot },
  { id: "voice", labelKey: "settings.hostSections.voice", icon: Mic },
  {
    id: "metadata",
    labelKey: "settings.hostSections.metadata",
    icon: Sparkles,
  },
  { id: "assistants", labelKey: "settings.hostSections.assistants", icon: Bot },
  { id: "memory", labelKey: "settings.hostSections.memory", icon: Brain },
  { id: "knowledge", labelKey: "settings.hostSections.knowledge", icon: BookOpen },
  { id: "mcp", labelKey: "settings.hostSections.mcp", icon: Wrench },
  { id: "tools", labelKey: "settings.hostSections.tools", icon: SquareTerminal },
  { id: "skills", labelKey: "settings.hostSections.skills", icon: Sparkles },
  {
    id: "workspaces",
    labelKey: "settings.hostSections.workspaces",
    icon: FolderGit2,
  },
  { id: "providers", labelKey: "settings.hostSections.providers", icon: Boxes },
  {
    id: "channels",
    labelKey: "settings.hostSections.channels",
    icon: MessageCircle,
  },
  { id: "usage", labelKey: "settings.hostSections.usage", icon: Gauge },
  {
    id: "system-processes",
    labelKey: "settings.hostSections.systemProcesses",
    icon: SquareTerminal,
  },
  {
    id: "execution-profile",
    labelKey: "settings.hostSections.executionProfile",
    icon: SlidersHorizontal,
  },
  {
    id: "external-session",
    labelKey: "settings.hostSections.externalSession",
    icon: Terminal,
  },
  {
    id: "terminals",
    labelKey: "settings.hostSections.terminals",
    icon: SquareTerminal,
  },
  { id: "plugins", labelKey: "settings.hostSections.plugins", icon: Blocks },
];

// oxlint-disable-next-line complexity -- Host settings sections are an exhaustive route switch.
function renderHostSettingsContent(
  view: Extract<SettingsView, { kind: "host" }>,
  onHostRemoved: () => void,
  onOpenLocalRelay: () => void,
  onChannelDetailNavigationChange: (navigation: LarkChannelDetailNavigation | null) => void,
): ReactNode {
  switch (view.section) {
    case "projects":
      return <ProjectsScreen serverId={view.serverId} />;
    case "connections":
      return <HostConnectionsPage serverId={view.serverId} onOpenLocalRelay={onOpenLocalRelay} />;
    case "security":
      return <HostSecurityPage serverId={view.serverId} />;
    case "hooks":
      return <HostHooksPage serverId={view.serverId} />;
    case "pair-device":
    case "devices":
      return <PairDeviceSection serverId={view.serverId} />;
    case "relay":
      return <HostLocalRelayPage serverId={view.serverId} />;
    case "agents":
    case "agent-profiles":
      return <HostAgentsPage serverId={view.serverId} />;
    case "voice":
      return <HostVoicePage serverId={view.serverId} />;
    case "metadata":
      return <MetadataGenerationPage serverId={view.serverId} />;
    case "assistants":
      return <HostAssistantsPage serverId={view.serverId} />;
    case "memory":
      return <HostMemoryPage serverId={view.serverId} />;
    case "knowledge":
      return <KnowledgeManagementSection serverId={view.serverId} />;
    case "mcp":
      return <HostMcpPage serverId={view.serverId} />;
    case "tools":
      return (
        <>
          <ToolCatalogPage serverId={view.serverId} />
          <ResourceSourceUpdatesSection serverId={view.serverId} kind="tools" />
          <CliLoginProfilesSection serverId={view.serverId} />
        </>
      );
    case "skills":
      return <HostSkillsPage serverId={view.serverId} />;
    case "workspaces":
      return <HostWorkspacesPage serverId={view.serverId} />;
    case "providers":
      return <HostProvidersPage serverId={view.serverId} />;
    case "channels":
      return (
        <HostChannelsPage
          serverId={view.serverId}
          onDetailNavigationChange={onChannelDetailNavigationChange}
        />
      );
    case "usage":
      return <HostUsagePage serverId={view.serverId} />;
    case "model-api":
      return <HostModelApiPage serverId={view.serverId} />;
    case "processes":
      return <SystemProcessesScreen serverId={view.serverId} initialTab="managed" />;
    case "system-processes":
      return <SystemProcessesScreen serverId={view.serverId} />;
    case "execution-profile":
      return <HostExecutionProfilePage serverId={view.serverId} />;
    case "external-session":
      return <HostExternalSessionPage serverId={view.serverId} />;
    case "terminals":
      return <HostTerminalsPage serverId={view.serverId} />;
    case "plugins":
      return <HostPluginsPage serverId={view.serverId} />;
    case "host":
    case "daemon":
      return <HostSettingsPage serverId={view.serverId} onHostRemoved={onHostRemoved} />;
  }
}

// ---------------------------------------------------------------------------
// Trigger + sidebar style helpers
// ---------------------------------------------------------------------------

function sidebarItemStyle({ hovered }: PressableStateCallbackType & { hovered?: boolean }) {
  return [sidebarStyles.item, Boolean(hovered) && sidebarStyles.itemHovered];
}

function selectedSidebarItemStyle({ hovered }: PressableStateCallbackType & { hovered?: boolean }) {
  return [
    sidebarStyles.item,
    Boolean(hovered) && sidebarStyles.itemHovered,
    sidebarStyles.itemSelected,
  ];
}

function getSendBehaviorOptions(t: TFunction) {
  return [
    {
      value: "interrupt" as const,
      label: t("settings.general.defaultSend.options.interrupt"),
    },
    {
      value: "steer" as const,
      label: t("settings.general.defaultSend.options.steer"),
    },
    {
      value: "queue" as const,
      label: t("settings.general.defaultSend.options.queue"),
    },
  ];
}

function getServiceUrlBehaviorLabel(t: TFunction, value: ServiceUrlBehavior): string {
  const labels: Record<ServiceUrlBehavior, string> = {
    ask: t("settings.general.serviceUrls.options.ask"),
    "in-app": t("settings.general.serviceUrls.options.inApp"),
    external: t("settings.general.serviceUrls.options.external"),
  };
  return labels[value];
}

function getActiveLocale(language: string | undefined): SupportedLocale {
  const parsed = parseAppLanguage(language);
  return parsed && parsed !== "system" ? parsed : "en";
}

const SERVICE_URL_BEHAVIOR_VALUES: ServiceUrlBehavior[] = ["ask", "in-app", "external"];

// ---------------------------------------------------------------------------
// Section components
// ---------------------------------------------------------------------------

interface GeneralSectionProps {
  settings: AppSettings;
  isDesktopApp: boolean;
  handleSendBehaviorChange: (behavior: SendBehavior) => void;
  handleServiceUrlBehaviorChange: (behavior: ServiceUrlBehavior) => void;
  handleLanguageChange: (language: AppLanguage) => void;
  handleTerminalScrollbackLinesChange: (lines: number) => void;
}

interface ServiceUrlBehaviorMenuItemProps {
  value: ServiceUrlBehavior;
  label: string;
  selected: boolean;
  onChange: (value: ServiceUrlBehavior) => void;
}

interface SendBehaviorMenuItemProps {
  value: SendBehavior;
  label: string;
  selected: boolean;
  onChange: (value: SendBehavior) => void;
}

function SendBehaviorMenuItem({ value, label, selected, onChange }: SendBehaviorMenuItemProps) {
  const handleSelect = useCallback(() => {
    onChange(value);
  }, [onChange, value]);
  return (
    <DropdownMenuItem selected={selected} onSelect={handleSelect}>
      {label}
    </DropdownMenuItem>
  );
}

function ServiceUrlBehaviorMenuItem({
  value,
  label,
  selected,
  onChange,
}: ServiceUrlBehaviorMenuItemProps) {
  const handleSelect = useCallback(() => {
    onChange(value);
  }, [onChange, value]);
  return (
    <DropdownMenuItem selected={selected} onSelect={handleSelect}>
      {label}
    </DropdownMenuItem>
  );
}

interface LanguageMenuItemProps {
  value: AppLanguage;
  activeLocale: SupportedLocale;
  selected: boolean;
  onChange: (value: AppLanguage) => void;
}

function LanguageMenuItem({ value, activeLocale, selected, onChange }: LanguageMenuItemProps) {
  const { t } = useTranslation();
  const handleSelect = useCallback(() => {
    onChange(value);
  }, [onChange, value]);
  const option = LANGUAGE_OPTIONS.find((entry) => entry.value === value);
  const label = option
    ? formatLanguageOptionLabel(option, activeLocale, t(option.labelKey))
    : value;

  return (
    <DropdownMenuItem selected={selected} onSelect={handleSelect}>
      {label}
    </DropdownMenuItem>
  );
}

function GeneralSection({
  settings,
  isDesktopApp,
  handleSendBehaviorChange,
  handleServiceUrlBehaviorChange,
  handleLanguageChange,
  handleTerminalScrollbackLinesChange,
}: GeneralSectionProps) {
  const { t, i18n } = useTranslation();
  const activeLocale = getActiveLocale(i18n.language);
  const sendBehaviorOptions = useMemo(() => getSendBehaviorOptions(t), [t]);
  const selectedSendBehaviorLabel =
    sendBehaviorOptions.find((option) => option.value === settings.sendBehavior)?.label ??
    settings.sendBehavior;
  const sendBehaviorDescriptionKey = `settings.general.defaultSend.descriptions.${settings.sendBehavior}`;
  const selectedLanguageOption = LANGUAGE_OPTIONS.find(
    (option) => option.value === settings.language,
  );
  const selectedLanguageLabel = selectedLanguageOption
    ? formatLanguageOptionLabel(
        selectedLanguageOption,
        activeLocale,
        t(selectedLanguageOption.labelKey),
      )
    : settings.language;
  const [terminalScrollbackValue, setTerminalScrollbackValue] = useState(
    String(settings.terminalScrollbackLines),
  );

  const handleTerminalScrollbackChangeText = useCallback((value: string) => {
    setTerminalScrollbackValue(value.replace(/[^\d]/g, ""));
  }, []);

  const commitTerminalScrollback = useCallback(() => {
    const parsed = parseTerminalScrollbackLines(terminalScrollbackValue);
    const nextValue = parsed ?? settings.terminalScrollbackLines;
    setTerminalScrollbackValue(String(nextValue));
    if (nextValue !== settings.terminalScrollbackLines) {
      handleTerminalScrollbackLinesChange(nextValue);
    }
  }, [
    handleTerminalScrollbackLinesChange,
    settings.terminalScrollbackLines,
    terminalScrollbackValue,
  ]);

  useEffect(() => {
    setTerminalScrollbackValue(String(settings.terminalScrollbackLines));
  }, [settings.terminalScrollbackLines]);

  return (
    <SettingsSection title={t("settings.general.title")}>
      <View style={settingsStyles.card}>
        <ClientIdentitySettingsRows />
        <View style={[settingsStyles.row, settingsStyles.rowBorder]}>
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>{t("settings.general.defaultSend.label")}</Text>
            <Text style={settingsStyles.rowHint}>{t(sendBehaviorDescriptionKey)}</Text>
          </View>
          <DropdownMenu>
            <DropdownTrigger
              accessibilityRole="button"
              accessibilityLabel={`${t(
                "settings.general.defaultSend.label",
              )}: ${selectedSendBehaviorLabel}`}
              size="sm"
            >
              {selectedSendBehaviorLabel}
            </DropdownTrigger>
            <DropdownMenuContent side="bottom" align="end" width={200}>
              {sendBehaviorOptions.map((option) => (
                <SendBehaviorMenuItem
                  key={option.value}
                  value={option.value}
                  label={option.label}
                  selected={settings.sendBehavior === option.value}
                  onChange={handleSendBehaviorChange}
                />
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </View>
        <View style={[settingsStyles.row, settingsStyles.rowBorder]}>
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>{t("settings.general.language.label")}</Text>
            <Text style={settingsStyles.rowHint}>{t("settings.general.language.description")}</Text>
          </View>
          <DropdownMenu>
            <DropdownTrigger
              accessibilityRole="button"
              accessibilityLabel={selectedLanguageLabel}
              size="sm"
            >
              {selectedLanguageLabel}
            </DropdownTrigger>
            <DropdownMenuContent side="bottom" align="end" width={300}>
              {LANGUAGE_OPTIONS.map((option) => (
                <LanguageMenuItem
                  key={option.value}
                  value={option.value}
                  activeLocale={activeLocale}
                  selected={settings.language === option.value}
                  onChange={handleLanguageChange}
                />
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </View>
        {isDesktopApp ? (
          <View style={[settingsStyles.row, settingsStyles.rowBorder]}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>{t("settings.general.serviceUrls.label")}</Text>
              <Text style={settingsStyles.rowHint}>
                {t("settings.general.serviceUrls.description")}
              </Text>
            </View>
            <DropdownMenu>
              <DropdownTrigger size="sm">
                {getServiceUrlBehaviorLabel(t, settings.serviceUrlBehavior)}
              </DropdownTrigger>
              <DropdownMenuContent side="bottom" align="end" width={200}>
                {SERVICE_URL_BEHAVIOR_VALUES.map((value) => (
                  <ServiceUrlBehaviorMenuItem
                    key={value}
                    value={value}
                    label={getServiceUrlBehaviorLabel(t, value)}
                    selected={settings.serviceUrlBehavior === value}
                    onChange={handleServiceUrlBehaviorChange}
                  />
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </View>
        ) : null}
        <View style={[settingsStyles.row, settingsStyles.rowBorder]}>
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>
              {t("settings.general.terminalScrollback.label")}
            </Text>
            <Text style={settingsStyles.rowHint}>
              {t("settings.general.terminalScrollback.description")}
            </Text>
          </View>
          <FormTextInput
            initialValue={terminalScrollbackValue}
            onChangeText={handleTerminalScrollbackChangeText}
            onBlur={commitTerminalScrollback}
            onSubmitEditing={commitTerminalScrollback}
            keyboardType="number-pad"
            inputMode="numeric"
            selectTextOnFocus
            frameStyle={styles.terminalScrollbackInput}
            inputStyle={styles.terminalScrollbackInputText}
            accessibilityLabel={t("settings.general.terminalScrollback.accessibilityLabel")}
          />
        </View>
      </View>
    </SettingsSection>
  );
}

interface DiagnosticsSectionProps {
  voiceAudioEngine: ReturnType<typeof useVoiceAudioEngineOptional>;
  isPlaybackTestRunning: boolean;
  playbackTestResult: string | null;
  handlePlaybackTest: () => Promise<void>;
}

function DiagnosticsSection({
  voiceAudioEngine,
  isPlaybackTestRunning,
  playbackTestResult,
  handlePlaybackTest,
}: DiagnosticsSectionProps) {
  const { t } = useTranslation();
  const openAppDiagnostic = useAppDiagnosticStore((state) => state.open);
  const handlePlayPress = useCallback(() => {
    void handlePlaybackTest();
  }, [handlePlaybackTest]);
  return (
    <SettingsSection title={t("settings.diagnostics.title")}>
      <View style={settingsStyles.card}>
        <View style={settingsStyles.row} testID="app-diagnostic-row">
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>{t("settings.diagnostics.app.rowTitle")}</Text>
            <Text style={settingsStyles.rowHint}>{t("settings.diagnostics.app.rowHint")}</Text>
          </View>
          <Button variant="secondary" size="sm" onPress={openAppDiagnostic}>
            {t("settings.diagnostics.app.run")}
          </Button>
        </View>
        <View style={settingsStyles.row}>
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>{t("settings.diagnostics.testAudio")}</Text>
            {playbackTestResult ? (
              <Text style={settingsStyles.rowHint}>{playbackTestResult}</Text>
            ) : null}
          </View>
          <Button
            variant="secondary"
            size="sm"
            onPress={handlePlayPress}
            disabled={!voiceAudioEngine || isPlaybackTestRunning}
          >
            {isPlaybackTestRunning
              ? t("settings.diagnostics.playing")
              : t("settings.diagnostics.playTest")}
          </Button>
        </View>
      </View>
    </SettingsSection>
  );
}

interface AboutSectionProps {
  appVersion: string | null;
  appVersionText: string;
  isDesktopApp: boolean;
}

function AboutSection({ appVersion, appVersionText, isDesktopApp }: AboutSectionProps) {
  const { t } = useTranslation();
  return (
    <>
      <SettingsSection title={t("settings.about.title")}>
        <View style={settingsStyles.card}>
          <View style={settingsStyles.row}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>{t("settings.about.appVersion")}</Text>
              <Text style={settingsStyles.rowHint}>{t("settings.about.thisDevice")}</Text>
            </View>
            <Text style={styles.aboutValue}>{appVersionText}</Text>
          </View>
          {isDesktopApp ? <DesktopAppUpdateRow /> : null}
        </View>
      </SettingsSection>
      <ConnectedHostsSection clientVersion={appVersion} />
      <View style={styles.aboutCommunity}>
        <CommunityLinks />
      </View>
    </>
  );
}

function normalizeVersion(version: string | null | undefined): string | null {
  const trimmed = version?.trim();
  if (!trimmed) return null;
  return trimmed.replace(/^v/i, "");
}

function ConnectedHostsSection({ clientVersion }: { clientVersion: string | null }) {
  const { t } = useTranslation();
  const hosts = useHosts();
  if (hosts.length === 0) {
    return null;
  }
  return (
    <SettingsSection title={t("settings.about.connectedHosts")}>
      <View style={settingsStyles.card}>
        {hosts.map((host, index) => (
          <HostVersionRow
            key={host.serverId}
            host={host}
            showBorder={index > 0}
            clientVersion={clientVersion}
          />
        ))}
      </View>
    </SettingsSection>
  );
}

function HostVersionRow({
  host,
  showBorder,
  clientVersion,
}: {
  host: HostProfile;
  showBorder: boolean;
  clientVersion: string | null;
}) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(host.serverId);
  const daemonVersion = useSessionStore(
    (state) => state.sessions[host.serverId]?.serverInfo?.version ?? null,
  );

  const rowStyle = useMemo(
    () => [settingsStyles.row, showBorder && settingsStyles.rowBorder],
    [showBorder],
  );

  const normalizedHost = normalizeVersion(daemonVersion);
  const normalizedClient = normalizeVersion(clientVersion);
  const isMismatch =
    normalizedHost !== null && normalizedClient !== null && normalizedHost !== normalizedClient;

  let valueText: string;
  if (!isConnected) {
    valueText = t("settings.about.offline");
  } else if (normalizedHost) {
    valueText = formatVersionWithPrefix(normalizedHost);
  } else {
    valueText = "—";
  }

  const valueStyle = useMemo(
    () => [styles.aboutValue, isMismatch && styles.aboutVersionMismatch],
    [isMismatch],
  );

  return (
    <View style={rowStyle}>
      <View style={settingsStyles.rowContent}>
        <Text style={settingsStyles.rowTitle} numberOfLines={1}>
          {host.label}
        </Text>
        {isMismatch ? (
          <Text style={settingsStyles.rowHint}>{t("settings.about.versionDiffers")}</Text>
        ) : null}
      </View>
      <Text style={valueStyle}>{valueText}</Text>
    </View>
  );
}

function getUpdateButtonLabel(
  t: TFunction,
  isInstalling: boolean,
  latestVersion: string | null | undefined,
): string {
  if (isInstalling) return t("settings.about.updates.installing");
  if (latestVersion) {
    return t("settings.about.updates.updateTo", {
      version: formatVersionWithPrefix(latestVersion),
    });
  }
  return t("settings.about.updates.update");
}

function DesktopAppUpdateRow() {
  const { t } = useTranslation();
  const { settings, updateSettings } = useSettings();
  const {
    isDesktopApp,
    statusText,
    availableUpdate,
    errorMessage,
    isChecking,
    isInstalling,
    checkForUpdates,
    installUpdate,
  } = useDesktopAppUpdater();

  useFocusEffect(
    useCallback(() => {
      if (!isDesktopApp) {
        return undefined;
      }
      void checkForUpdates({ intent: "automatic", silent: true });
      return undefined;
    }, [checkForUpdates, isDesktopApp]),
  );

  const handleCheckForUpdates = useCallback(() => {
    if (!isDesktopApp) {
      return;
    }
    void checkForUpdates();
  }, [checkForUpdates, isDesktopApp]);

  const handleReleaseChannelChange = useCallback(
    (releaseChannel: EffectiveSettings["releaseChannel"]) => {
      void updateSettings({ releaseChannel });
    },
    [updateSettings],
  );
  const releaseChannelOptions = useMemo(
    () => [
      {
        value: "stable" as const,
        label: t("settings.about.releaseChannel.stable"),
      },
      {
        value: "beta" as const,
        label: t("settings.about.releaseChannel.beta"),
      },
    ],
    [t],
  );

  const handleInstallUpdate = useCallback(() => {
    if (!isDesktopApp) {
      return;
    }

    void confirmDialog({
      title: t("settings.about.updates.installTitle"),
      message: t("settings.about.updates.installMessage"),
      confirmLabel: t("settings.about.updates.installConfirm"),
      cancelLabel: t("common.actions.cancel"),
    })
      .then((confirmed) => {
        if (!confirmed) {
          return;
        }
        void installUpdate();
        return;
      })
      .catch((error) => {
        console.error("[Settings] Failed to open app update confirmation", error);
        Alert.alert(
          t("settings.about.updates.alertTitle"),
          t("settings.about.updates.alertMessage"),
        );
      });
  }, [installUpdate, isDesktopApp, t]);

  const isUpdateReady = availableUpdate?.readyToInstall === true;
  const readyUpdateVersion = isUpdateReady ? availableUpdate?.latestVersion : null;

  if (!isDesktopApp) {
    return null;
  }

  return (
    <>
      <View style={[settingsStyles.row, settingsStyles.rowBorder]}>
        <View style={settingsStyles.rowContent}>
          <Text style={settingsStyles.rowTitle}>{t("settings.about.releaseChannel.label")}</Text>
          <Text style={settingsStyles.rowHint}>
            {t("settings.about.releaseChannel.description")}
          </Text>
        </View>
        <SegmentedControl
          size="sm"
          value={settings.releaseChannel}
          onValueChange={handleReleaseChannelChange}
          options={releaseChannelOptions}
        />
      </View>
      <View style={[settingsStyles.row, settingsStyles.rowBorder]}>
        <View style={settingsStyles.rowContent}>
          <Text style={settingsStyles.rowTitle}>{t("settings.about.updates.label")}</Text>
          <Text style={settingsStyles.rowHint}>{statusText}</Text>
          {readyUpdateVersion ? (
            <Text style={settingsStyles.rowHint}>
              {t("settings.about.updates.readyToInstall", {
                version: formatVersionWithPrefix(readyUpdateVersion),
              })}
            </Text>
          ) : null}
          {errorMessage ? <Text style={styles.aboutErrorText}>{errorMessage}</Text> : null}
        </View>
        <View style={styles.aboutUpdateActions}>
          <Button
            variant="outline"
            size="sm"
            onPress={handleCheckForUpdates}
            disabled={isChecking || isInstalling}
          >
            {isChecking ? t("settings.about.updates.checking") : t("settings.about.updates.check")}
          </Button>
          <Button
            variant="default"
            size="sm"
            onPress={handleInstallUpdate}
            disabled={isChecking || isInstalling || !isUpdateReady}
          >
            {getUpdateButtonLabel(t, isInstalling, readyUpdateVersion)}
          </Button>
        </View>
      </View>
    </>
  );
}

// ---------------------------------------------------------------------------
// Sidebar
// ---------------------------------------------------------------------------

/**
 * Local daemon first, then remaining hosts in their existing order.
 */
function useSortedHosts(hosts: HostProfile[], localServerId: string | null): HostProfile[] {
  return useMemo(() => orderHostsLocalFirst(hosts, localServerId), [hosts, localServerId]);
}

interface SidebarSectionButtonProps {
  itemId: SettingsSectionSlug;
  label: string;
  icon: ComponentType<{ size: number; color: string }>;
  isSelected: boolean;
  onSelect: (section: SettingsSectionSlug) => void;
}

function SidebarSectionButton({
  itemId,
  label,
  icon: IconComponent,
  isSelected,
  onSelect,
}: SidebarSectionButtonProps) {
  const { theme } = useUnistyles();
  const handlePress = useCallback(() => {
    onSelect(itemId);
  }, [onSelect, itemId]);
  const accessibilityState = useMemo(() => ({ selected: isSelected }), [isSelected]);
  const labelStyle = useMemo(
    () => [sidebarStyles.label, isSelected && { color: theme.colors.foreground }],
    [isSelected, theme.colors.foreground],
  );
  return (
    <PressHighlight
      highlightStyle={styles.pressHighlight}
      accessibilityRole="button"
      accessibilityState={accessibilityState}
      aria-selected={isSelected}
      onPress={handlePress}
      style={isSelected ? selectedSidebarItemStyle : sidebarItemStyle}
    >
      <IconComponent
        size={theme.iconSize.md}
        color={isSelected ? theme.colors.foreground : theme.colors.foregroundMuted}
      />
      <Text style={labelStyle} numberOfLines={1}>
        {label}
      </Text>
    </PressHighlight>
  );
}

interface SidebarHostSectionButtonProps {
  itemId: HostSectionSlug;
  label: string;
  icon: ComponentType<{ size: number; color: string }>;
  isSelected: boolean;
  onSelect: (section: HostSectionSlug) => void;
}

function SidebarHostSectionButton({
  itemId,
  label,
  icon: IconComponent,
  isSelected,
  onSelect,
}: SidebarHostSectionButtonProps) {
  const { theme } = useUnistyles();
  const handlePress = useCallback(() => {
    onSelect(itemId);
  }, [onSelect, itemId]);
  const accessibilityState = useMemo(() => ({ selected: isSelected }), [isSelected]);
  const labelStyle = useMemo(
    () => [sidebarStyles.label, isSelected && { color: theme.colors.foreground }],
    [isSelected, theme.colors.foreground],
  );
  return (
    <PressHighlight
      highlightStyle={styles.pressHighlight}
      accessibilityRole="button"
      accessibilityState={accessibilityState}
      aria-selected={isSelected}
      onPress={handlePress}
      testID={`settings-host-section-${itemId}`}
      style={isSelected ? selectedSidebarItemStyle : sidebarItemStyle}
    >
      <IconComponent
        size={theme.iconSize.md}
        color={isSelected ? theme.colors.foreground : theme.colors.foregroundMuted}
      />
      <Text style={labelStyle} numberOfLines={1}>
        {label}
      </Text>
    </PressHighlight>
  );
}

interface HostPickerProps {
  activeServerId: string | null;
  sortedHosts: HostProfile[];
  onSelectHost: (serverId: string) => void;
  onAddHost: () => void;
  enableBuiltInDaemonOption: EnableBuiltInDaemonOption;
}

/**
 * Scopes the host sections to a host. Reuses the canonical sidebar host
 * switcher pattern (left-sidebar.tsx): a quiet row-styled trigger opening a
 * <Combobox>. The local host is listed first, each row shows the connection it
 * is using right now; an "Add host" row is always reachable from the list —
 * even with a single host.
 */
function HostPicker({
  activeServerId,
  sortedHosts,
  onSelectHost,
  onAddHost,
  enableBuiltInDaemonOption,
}: HostPickerProps) {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<View | null>(null);
  const activeHost =
    sortedHosts.find((host) => host.serverId === activeServerId) ?? sortedHosts[0] ?? null;

  const handleOpen = useCallback(() => setIsOpen(true), []);
  const hostOptionTestID = useCallback(
    (serverId: string) => `settings-host-picker-item-${serverId}`,
    [],
  );
  const triggerStyle = useCallback(
    ({ hovered = false }: PressableStateCallbackType & { hovered?: boolean }) => [
      sidebarStyles.pickerTrigger,
      hovered && sidebarStyles.pickerTriggerHovered,
    ],
    [],
  );

  return (
    <SharedHostPicker
      hosts={sortedHosts}
      value={activeServerId ?? ""}
      onSelect={onSelectHost}
      open={isOpen}
      onOpenChange={setIsOpen}
      anchorRef={triggerRef}
      includeAddHost
      onAddHost={onAddHost}
      includeEnableBuiltInDaemon={enableBuiltInDaemonOption.visible}
      onEnableBuiltInDaemon={enableBuiltInDaemonOption.onPress}
      showActiveConnection
      searchable={false}
      title={t("settings.hostPicker.switchHost")}
      desktopMinWidth={240}
      addHostTestID="settings-add-host"
      hostOptionTestID={hostOptionTestID}
    >
      <ComboboxTrigger
        ref={triggerRef}
        block
        style={triggerStyle}
        onPress={handleOpen}
        accessibilityRole="button"
        accessibilityLabel={t("settings.hostPicker.switchHost")}
        testID="settings-host-picker"
      >
        {activeHost ? (
          <View style={sidebarStyles.pickerTriggerDot}>
            <HostStatusDot serverId={activeHost.serverId} />
          </View>
        ) : null}
        <Text style={sidebarStyles.pickerTriggerLabel} numberOfLines={1}>
          {activeHost?.label ?? t("settings.groups.host")}
        </Text>
      </ComboboxTrigger>
    </SharedHostPicker>
  );
}

interface SettingsSidebarProps {
  view: SettingsView;
  onSelectSection: (section: SettingsSectionSlug) => void;
  onSelectHostSection: (section: HostSectionSlug) => void;
  onSelectHost: (serverId: string) => void;
  onAddHost: () => void;
  onBackToWorkspace: () => void;
  activeHostServerId: string | null;
  layout: "desktop" | "mobile";
}

let desktopSettingsSidebarScrollY = 0;

function SettingsSidebar({
  view,
  onSelectSection,
  onSelectHostSection,
  onSelectHost,
  onAddHost,
  onBackToWorkspace,
  activeHostServerId,
  layout,
}: SettingsSidebarProps) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const hosts = useHosts();
  const localServerId = useLocalDaemonServerId();
  const sortedHosts = useSortedHosts(hosts, localServerId);
  const hasHosts = sortedHosts.length > 0;
  const enableBuiltInDaemonOption = useEnableBuiltInDaemonOption();
  const isDesktopApp = isElectronRuntime();
  const items = SIDEBAR_SECTION_ITEMS.filter(
    (item) => (!item.desktopOnly || isDesktopApp) && (!item.webOnly || isWeb),
  );
  const insets = useSafeAreaInsets();
  const isDesktop = layout === "desktop";
  const outerContainerStyle = useMemo(
    () => [isDesktop ? sidebarStyles.desktopContainer : sidebarStyles.mobileContainer],
    [isDesktop],
  );
  const innerContainerStyle = useMemo(
    () => [{ flex: 1 }, isDesktop ? { paddingTop: insets.top } : null],
    [insets.top, isDesktop],
  );
  let selectedSectionId: SettingsSectionSlug | null = null;
  if (view.kind === "section") selectedSectionId = view.section;
  if (view.kind === "clientHost") selectedSectionId = "hosts";
  const selectedHostSection =
    view.kind === "provider" ? "providers" : getHostSectionAfterHostSwitch(view);
  const desktopScrollRef = useRef<ScrollView>(null);
  const desktopScrollRestoreYRef = useRef(isDesktop ? desktopSettingsSidebarScrollY : 0);
  const desktopScrollRestorePendingRef = useRef(desktopScrollRestoreYRef.current > 0);
  const desktopScrollRestoreFrameRef = useRef<number | null>(null);
  const handleDesktopScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const nextOffset = event.nativeEvent.contentOffset.y;
    if (!Number.isFinite(nextOffset) || desktopScrollRestorePendingRef.current) {
      return;
    }

    desktopSettingsSidebarScrollY = Math.max(0, nextOffset);
  }, []);

  const restoreDesktopScrollPosition = useCallback(() => {
    if (!isDesktop || !desktopScrollRestorePendingRef.current) {
      return;
    }

    const restoreY = desktopScrollRestoreYRef.current;
    if (restoreY <= 0) {
      desktopScrollRestorePendingRef.current = false;
      return;
    }

    if (desktopScrollRestoreFrameRef.current !== null) {
      cancelAnimationFrame(desktopScrollRestoreFrameRef.current);
    }

    // The settings sidebar is remounted for every route. Waiting for its
    // content layout (and two animation frames) prevents an early scrollTo
    // from being clamped to zero before the long host menu is measurable.
    desktopScrollRestoreFrameRef.current = requestAnimationFrame(() => {
      desktopScrollRef.current?.scrollTo({ y: restoreY, animated: false });
      desktopScrollRestoreFrameRef.current = requestAnimationFrame(() => {
        desktopScrollRef.current?.scrollTo({ y: restoreY, animated: false });
        desktopScrollRestoreFrameRef.current = null;
        desktopScrollRestorePendingRef.current = false;
      });
    });
  }, [isDesktop]);

  useEffect(() => {
    if (!isDesktop) {
      desktopScrollRestorePendingRef.current = false;
      return;
    }

    desktopScrollRestoreYRef.current = desktopSettingsSidebarScrollY;
    desktopScrollRestorePendingRef.current = desktopSettingsSidebarScrollY > 0;
    restoreDesktopScrollPosition();

    return () => {
      if (desktopScrollRestoreFrameRef.current !== null) {
        cancelAnimationFrame(desktopScrollRestoreFrameRef.current);
        desktopScrollRestoreFrameRef.current = null;
      }
    };
  }, [isDesktop, restoreDesktopScrollPosition]);

  const sidebarBody = (
    <>
      <View style={sidebarStyles.list}>
        <Text style={sidebarStyles.groupLabel}>{t("settings.groups.app")}</Text>
        {items.map((item) => (
          <SidebarSectionButton
            key={item.id}
            itemId={item.id}
            label={t(item.labelKey)}
            icon={item.icon}
            isSelected={selectedSectionId === item.id}
            onSelect={onSelectSection}
          />
        ))}
      </View>
      <SidebarSeparator />
      {hasHosts ? (
        <View style={sidebarStyles.list}>
          <Text style={sidebarStyles.groupLabel}>{t("settings.groups.host")}</Text>
          <HostPicker
            activeServerId={activeHostServerId}
            sortedHosts={sortedHosts}
            onSelectHost={onSelectHost}
            onAddHost={onAddHost}
            enableBuiltInDaemonOption={enableBuiltInDaemonOption}
          />
          {HOST_SECTION_ITEMS.map((item) => (
            <SidebarHostSectionButton
              key={item.id}
              itemId={item.id}
              label={t(item.labelKey)}
              icon={item.icon}
              isSelected={selectedHostSection === item.id}
              onSelect={onSelectHostSection}
            />
          ))}
        </View>
      ) : (
        <View style={sidebarStyles.list}>
          <PressHighlight
            highlightStyle={styles.pressHighlight}
            accessibilityRole="button"
            accessibilityLabel={t("settings.addHost")}
            onPress={onAddHost}
            testID="settings-add-host"
            style={sidebarItemStyle}
          >
            <Plus size={theme.iconSize.md} color={theme.colors.foregroundMuted} />
            <Text style={sidebarStyles.label} numberOfLines={1}>
              {t("settings.addHost")}
            </Text>
          </PressHighlight>
          {enableBuiltInDaemonOption.visible ? (
            <PressHighlight
              highlightStyle={styles.pressHighlight}
              accessibilityRole="button"
              accessibilityLabel={t("settings.enableBuiltInDaemon")}
              onPress={enableBuiltInDaemonOption.onPress}
              testID="settings-enable-built-in-daemon"
              style={sidebarItemStyle}
            >
              <Server size={theme.iconSize.md} color={theme.colors.foregroundMuted} />
              <Text style={sidebarStyles.label} numberOfLines={1}>
                {t("settings.enableBuiltInDaemon")}
              </Text>
            </PressHighlight>
          ) : null}
        </View>
      )}
    </>
  );

  return (
    <View
      accessibilityLabel={t("settings.title")}
      role="navigation"
      style={outerContainerStyle}
      testID="settings-sidebar"
    >
      {isDesktop ? (
        <View style={innerContainerStyle}>
          <View style={sidebarStyles.sidebarDragArea}>
            <TitlebarDragRegion />
            <WindowChromeSafeArea placement="below" />
            <SidebarHeaderRow
              icon={ArrowLeft}
              label={t("settings.backToWorkspace")}
              onPress={onBackToWorkspace}
              testID="settings-back-to-workspace"
            />
          </View>
          <ScrollView
            ref={desktopScrollRef}
            style={sidebarStyles.scrollBody}
            showsVerticalScrollIndicator={false}
            onScroll={handleDesktopScroll}
            onContentSizeChange={restoreDesktopScrollPosition}
            scrollEventThrottle={16}
            testID="settings-sidebar-scroll-body"
          >
            {sidebarBody}
          </ScrollView>
        </View>
      ) : (
        sidebarBody
      )}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Main screen
// ---------------------------------------------------------------------------

export interface SettingsScreenProps {
  view: SettingsView;
  openAddHostIntent?: string | null;
}

interface SettingsDetailHeaderCallbacks {
  closeLocalRelay: () => void;
  backFromDetail: () => void;
}

const SIMPLE_HOST_DETAIL_HEADERS: Partial<
  Record<SettingsView["kind"], Pick<SettingsDetailHeader, "title" | "Icon">>
> = {
  project: { title: "项目设置", Icon: FolderGit2 },
  "model-gateway": { title: "协议转换（旧版 LiteLLM 兼容）", Icon: Network },
  "model-aggregator": { title: "模型聚合代理", Icon: Boxes },
  "model-api": { title: "对外提供 Agent 能力", Icon: Cpu },
};

// oxlint-disable-next-line complexity -- Detail headers resolve every settings view kind, including the new aggregator target page, in one lookup chain.
function resolveSettingsDetailHeader(input: {
  view: SettingsView;
  channelDetailNavigation: LarkChannelDetailNavigation | null;
  callbacks: SettingsDetailHeaderCallbacks;
  t: TFunction;
}): SettingsDetailHeader | null {
  const { view, channelDetailNavigation, callbacks, t } = input;
  if (view.kind === "host") {
    if (view.section === "channels" && channelDetailNavigation) {
      return {
        title: channelDetailNavigation.title,
        Icon: MessageCircle,
        onBack: channelDetailNavigation.onBack,
      };
    }
    if (view.section === "relay") {
      return {
        title: t("settings.host.relay.lan.title"),
        Icon: Network,
        onBack: callbacks.closeLocalRelay,
      };
    }
    const canonicalSection = getHostSectionAfterHostSwitch(view);
    const item = HOST_SECTION_ITEMS.find((section) => section.id === canonicalSection);
    return item ? { title: t(item.labelKey), Icon: item.icon } : null;
  }
  if (view.kind === "section") {
    const item = SIDEBAR_SECTION_ITEMS.find((section) => section.id === view.section);
    return item ? { title: t(item.labelKey), Icon: item.icon } : null;
  }
  if (view.kind === "clientHost") {
    return { title: t("settings.sections.hosts"), Icon: Laptop, onBack: callbacks.backFromDetail };
  }
  if (view.kind === "provider") {
    return {
      title: t("settings.hostSections.providers"),
      Icon: Boxes,
      onBack: callbacks.backFromDetail,
    };
  }
  if (view.kind === "model-aggregator-target") {
    return {
      title: view.targetId === "new" ? "新增转发目标" : "转发目标配置",
      Icon: Boxes,
      onBack: callbacks.backFromDetail,
    };
  }
  const simpleHeader = SIMPLE_HOST_DETAIL_HEADERS[view.kind];
  if (simpleHeader) return { ...simpleHeader, onBack: callbacks.backFromDetail };
  if (view.kind === "memory") {
    return {
      title: view.memoryId
        ? t("memoryPolicies.contentManager.detailTitle")
        : t("memoryPolicies.contentManager.pageTitle"),
      Icon: Brain,
      onBack: callbacks.backFromDetail,
    };
  }
  if (view.kind === "memory-page") {
    return {
      title: MEMORY_SETTINGS_PAGE_TITLES[view.page],
      Icon: Brain,
      onBack: callbacks.backFromDetail,
    };
  }
  if (view.kind === "process-editor") {
    return {
      title: view.processId ? "编辑进程" : "新增进程",
      Icon: SquareTerminal,
      onBack: callbacks.backFromDetail,
    };
  }
  if (view.kind === "script-tool") {
    return {
      title: t(
        `settings.host.tools.script.${view.toolId !== undefined ? "editTitle" : "createTitle"}`,
      ),
      Icon: Wrench,
      onBack: callbacks.backFromDetail,
    };
  }
  if (view.kind === "cli-login-profile") {
    return {
      title: t(
        `settings.host.tools.cliLogin.${view.profileId !== undefined ? "editTitle" : "createTitle"}`,
      ),
      Icon: KeyRound,
      onBack: callbacks.backFromDetail,
    };
  }
  return getResourceDetailHeader(view, callbacks.backFromDetail);
}

function renderDesktopOnlySettingsContent(
  section: SettingsSectionSlug,
  isDesktopApp: boolean,
): ReactNode | undefined {
  switch (section) {
    case "shortcuts":
      return isDesktopApp ? <KeyboardShortcutsSection /> : null;
    case "integrations":
      return isDesktopApp ? <IntegrationsSection /> : null;
    case "notifications":
      return isDesktopApp ? (
        <>
          <DesktopNotificationsSection />
          <DesktopNotificationPreferencesSection />
        </>
      ) : null;
    case "permissions":
      return isDesktopApp ? (
        <>
          <DesktopPermissionsSection />
          <DesktopAttentionSettingsSection />
        </>
      ) : null;
    default:
      return undefined;
  }
}

function navigateBackWithHistory(input: {
  canGoBack: () => boolean;
  back: () => void;
  fallback: () => void;
}): void {
  if (input.canGoBack()) {
    input.back();
    return;
  }
  input.fallback();
}

function renderDesktopSettingsDetailHeader(input: {
  detailHeader: SettingsDetailHeader | null;
  iconSize: number;
  iconColor: string;
}): ReactNode {
  if (!input.detailHeader) {
    return null;
  }
  if (input.detailHeader.onBack) {
    return (
      <SettingsDetailNavigationHeader
        title={input.detailHeader.title}
        Icon={input.detailHeader.Icon}
        iconColor={input.iconColor}
        titleAccessory={input.detailHeader.titleAccessory}
        onBack={input.detailHeader.onBack}
      />
    );
  }
  const DetailIcon = input.detailHeader.Icon;
  return (
    <>
      <HeaderIconBadge>
        <DetailIcon size={input.iconSize} color={input.iconColor} />
      </HeaderIconBadge>
      <ScreenTitle testID="settings-detail-header-title">{input.detailHeader.title}</ScreenTitle>
      {input.detailHeader.titleAccessory}
    </>
  );
}

/* oxlint-disable react-perf/jsx-no-jsx-as-prop -- ScreenHeader intentionally exposes its left slot as a ReactNode prop. */
function SettingsMobileDetailHeader({
  detailHeader,
  fallbackBack,
  iconColor,
}: {
  detailHeader: SettingsDetailHeader | null;
  fallbackBack: () => void;
  iconColor: string;
}) {
  if (!detailHeader) {
    return <BackHeader onBack={fallbackBack} />;
  }
  const headerLeft = (
    <SettingsDetailNavigationHeader
      title={detailHeader.title}
      Icon={detailHeader.Icon}
      iconColor={iconColor}
      titleAccessory={detailHeader.titleAccessory}
      onBack={detailHeader.onBack ?? fallbackBack}
    />
  );
  return <ScreenHeader left={headerLeft} />;
}
/* oxlint-enable react-perf/jsx-no-jsx-as-prop */

export default function SettingsScreen(props: SettingsScreenProps) {
  return (
    <SecurityRequestPageNavigationProvider>
      <SettingsScreenContent {...props} />
    </SecurityRequestPageNavigationProvider>
  );
}

function SettingsScreenContent({
  view: sourceView,
  openAddHostIntent = null,
}: SettingsScreenProps) {
  const view = useArkSettingsView(sourceView);
  const router = useRouter();
  const securityRequestHeader = useSecurityRequestPageNavigation();
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const voiceAudioEngine = useVoiceAudioEngineOptional();
  const { settings, isLoading: settingsLoading, updateSettings } = useAppSettings();
  const [isPlaybackTestRunning, setIsPlaybackTestRunning] = useState(false);
  const [playbackTestResult, setPlaybackTestResult] = useState<string | null>(null);
  const lastOpenedAddHostIntentRef = useRef<string | null>(null);
  const isDesktopApp = isElectronRuntime();
  const appVersion = resolveAppVersion();
  const appVersionText = formatVersionWithPrefix(appVersion);
  const isCompactLayout = useIsCompactFormFactor();
  const insets = useSafeAreaInsets();
  const insetBottomStyle = useMemo(() => ({ paddingBottom: insets.bottom }), [insets.bottom]);
  const hosts = useHosts();
  const localServerId = useLocalDaemonServerId();
  const sortedHosts = useSortedHosts(hosts, localServerId);
  const lastWorkspaceSelection = useLastWorkspaceSelection();
  const routedSettingsHostServerId = "serverId" in view ? view.serverId : null;
  const [selectedSettingsHostServerId, setSelectedSettingsHostServerId] = useState<string | null>(
    routedSettingsHostServerId ?? lastWorkspaceSelection?.serverId ?? null,
  );
  const [channelDetailNavigation, setChannelDetailNavigation] =
    useState<LarkChannelDetailNavigation | null>(null);
  useFocusEffect(
    useCallback(() => {
      setSelectedSettingsHostServerId(
        routedSettingsHostServerId ?? lastWorkspaceSelection?.serverId ?? null,
      );
    }, [lastWorkspaceSelection?.serverId, routedSettingsHostServerId]),
  );

  // The host the four sections scope to: the host on the active view, otherwise
  // the picker choice, otherwise the connected local daemon, otherwise the first host.
  const activeHostServerId = useMemo(() => {
    if (routedSettingsHostServerId) return routedSettingsHostServerId;
    return resolveActiveHostServerId({
      selectedServerId: selectedSettingsHostServerId,
      localServerId,
      hosts,
      orderedHosts: sortedHosts,
    });
  }, [routedSettingsHostServerId, selectedSettingsHostServerId, localServerId, hosts, sortedHosts]);

  const handleServiceUrlBehaviorChange = useCallback(
    (behavior: ServiceUrlBehavior) => {
      void updateSettings({ serviceUrlBehavior: behavior });
    },
    [updateSettings],
  );

  const handleSendBehaviorChange = useCallback(
    (behavior: SendBehavior) => {
      void updateSettings({ sendBehavior: behavior });
    },
    [updateSettings],
  );

  const handleLanguageChange = useCallback(
    (language: AppLanguage) => {
      void updateSettings({ language });
    },
    [updateSettings],
  );

  const handleTerminalScrollbackLinesChange = useCallback(
    (terminalScrollbackLines: number) => {
      void updateSettings({ terminalScrollbackLines });
    },
    [updateSettings],
  );

  const handlePlaybackTest = useCallback(async () => {
    if (!voiceAudioEngine || isPlaybackTestRunning) {
      return;
    }

    setIsPlaybackTestRunning(true);
    setPlaybackTestResult(null);

    try {
      const bytes = Buffer.from(THINKING_TONE_NATIVE_PCM_BASE64, "base64");
      await voiceAudioEngine.initialize();
      voiceAudioEngine.stop();
      await voiceAudioEngine.play({
        type: "audio/pcm;rate=16000;bits=16",
        size: bytes.byteLength,
        async arrayBuffer() {
          return Uint8Array.from(bytes).buffer;
        },
      });
      setPlaybackTestResult(null);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error("[Settings] Playback test failed", error);
      setPlaybackTestResult(t("settings.diagnostics.playbackFailed", { message }));
    } finally {
      setIsPlaybackTestRunning(false);
    }
  }, [isPlaybackTestRunning, t, voiceAudioEngine]);

  const handleHostAdded = useCallback(
    (serverId: string) => {
      const target = buildSettingsHostSectionRoute(serverId, "connections");
      if (isCompactLayout) {
        router.push(target);
      } else {
        router.replace(target);
      }
    },
    [isCompactLayout, router],
  );
  const handleAddHost = useAddHost({ onAdded: handleHostAdded });
  const enableBuiltInDaemonOption = useEnableBuiltInDaemonOption();
  const handleSelectClientHost = useCallback(
    (serverId: string) => {
      const route = buildClientHostSettingsRoute(serverId);
      if (isCompactLayout) router.push(route);
      else router.replace(route);
    },
    [isCompactLayout, router],
  );

  useEffect(() => {
    if (!openAddHostIntent || lastOpenedAddHostIntentRef.current === openAddHostIntent) {
      return;
    }
    lastOpenedAddHostIntentRef.current = openAddHostIntent;
    handleAddHost();
  }, [handleAddHost, openAddHostIntent]);

  const handleSelectSection = useCallback(
    (section: SettingsSectionSlug) => {
      const target = buildSettingsSectionRoute(section);
      if (isCompactLayout) {
        router.push(target);
      } else {
        router.replace(target);
      }
    },
    [isCompactLayout, router],
  );

  // Picker: choose the host for host-section rows. If the user is already on a
  // host detail route, keep that detail section and swap only the host segment.
  const handleSelectHost = useCallback(
    (serverId: string) => {
      setSelectedSettingsHostServerId(serverId);
      const section = view.kind === "provider" ? "providers" : getHostSectionAfterHostSwitch(view);
      if (!section) return;
      const target = buildSettingsHostSectionRoute(serverId, section);
      if (isCompactLayout) {
        router.push(target);
      } else {
        router.replace(target);
      }
    },
    [isCompactLayout, router, view],
  );

  const handleSelectHostSection = useCallback(
    (section: HostSectionSlug) => {
      if (!activeHostServerId) {
        handleAddHost();
        return;
      }
      const target = buildSettingsHostSectionRoute(activeHostServerId, section);
      if (isCompactLayout) {
        router.push(target);
      } else {
        router.replace(target);
      }
    },
    [activeHostServerId, handleAddHost, isCompactLayout, router],
  );

  const handleHostRemoved = useCallback(() => {
    const fallback = buildSettingsSectionRoute(view.kind === "clientHost" ? "hosts" : "general");
    if (isCompactLayout && view.kind !== "clientHost") {
      router.replace("/settings");
    } else {
      router.replace(fallback);
    }
  }, [isCompactLayout, router, view.kind]);

  const handleOpenLocalRelay = useCallback(() => {
    if (!activeHostServerId) return;
    const target = buildSettingsHostSectionRoute(activeHostServerId, "relay");
    if (isCompactLayout) {
      router.push(target);
    } else {
      router.replace(target);
    }
  }, [activeHostServerId, isCompactLayout, router]);

  const handleCloseLocalRelay = useCallback(() => {
    const serverId = view.kind === "host" ? view.serverId : activeHostServerId;
    if (!serverId) return;
    const target = buildSettingsHostSectionRoute(serverId, "connections");
    if (isCompactLayout) {
      router.replace(target);
    } else {
      router.replace(target);
    }
  }, [activeHostServerId, isCompactLayout, router, view]);

  const handleBackFromDetail = useCallback(() => {
    if (view.kind === "provider" && view.apiPage) {
      returnFromSettings(view);
      return;
    }
    if (
      view.kind === "script-tool" ||
      view.kind === "cli-login-profile" ||
      view.kind === "process-editor" ||
      view.kind === "model-scenario" ||
      view.kind === "model-gateway" ||
      view.kind === "model-aggregator" ||
      view.kind === "model-aggregator-target" ||
      view.kind === "model-api" ||
      view.kind === "usage-budget"
    ) {
      returnFromSettings(view);
      return;
    }
    if (view.kind === "clientHost" || view.kind === "provider") {
      returnFromCoreSettings(view);
      return;
    }
    navigateBackWithHistory({
      canGoBack: () => router.canGoBack(),
      back: () => router.back(),
      fallback: () => returnFromSettings(view),
    });
  }, [router, view]);

  const handleBackToWorkspace = useCallback(() => {
    returnFromSettings({ kind: "root" });
  }, []);

  const detailHeader =
    securityRequestHeader ??
    resolveSettingsDetailHeader({
      view,
      channelDetailNavigation,
      callbacks: {
        closeLocalRelay: handleCloseLocalRelay,
        backFromDetail: handleBackFromDetail,
      },
      t,
    });

  let content: ReactNode;
  if (view.kind === "section" && view.section === "layout") {
    content = isDesktopApp ? <OpenLocationSection /> : null;
  } else {
    content = (() => {
      if (view.kind === "host") {
        return renderHostSettingsContent(
          view,
          handleHostRemoved,
          handleOpenLocalRelay,
          setChannelDetailNavigation,
        );
      }
      if (view.kind === "clientHost") {
        return (
          <ClientHostDetailPage
            serverId={view.serverId}
            onBack={handleBackFromDetail}
            onAddHost={handleAddHost}
            onHostRemoved={handleHostRemoved}
          />
        );
      }
      if (view.kind === "provider") {
        return (
          <ApiProviderDetailPage
            serverId={view.serverId}
            provider={view.providerId}
            apiPage={view.apiPage}
            onBack={handleBackFromDetail}
          />
        );
      }
      const nestedContent = renderNestedSettingsContent(view, handleBackFromDetail);
      if (nestedContent !== undefined) return nestedContent;
      if (view.kind === "section") {
        const desktopOnlyContent = renderDesktopOnlySettingsContent(view.section, isDesktopApp);
        if (desktopOnlyContent !== undefined) return desktopOnlyContent;
        switch (view.section) {
          case "general":
            return (
              <>
                <GeneralSection
                  settings={settings}
                  isDesktopApp={isDesktopApp}
                  handleSendBehaviorChange={handleSendBehaviorChange}
                  handleServiceUrlBehaviorChange={handleServiceUrlBehaviorChange}
                  handleLanguageChange={handleLanguageChange}
                  handleTerminalScrollbackLinesChange={handleTerminalScrollbackLinesChange}
                />
                {isDesktopApp ? <BrowserDataSection /> : null}
              </>
            );
          case "appearance":
            return <AppearanceSection />;
          case "hosts":
            return (
              <ClientHostsSection
                onSelectHost={handleSelectClientHost}
                onAddHost={handleAddHost}
                enableBuiltInDaemonOption={enableBuiltInDaemonOption}
              />
            );
          case "sidebar":
            return <SidebarNavSection />;
          case "chat":
            return (
              <>
                <SendingSection />
                <ChatSection />
                <TerminalSection />
                <OpenLocationSection />
                {isWeb ? <EditorSection /> : null}
                {isDesktopApp ? <FilesSection /> : null}
              </>
            );
          case "editor":
            return isWeb ? <EditorSection /> : null;
          case "diagnostics":
            return (
              <DiagnosticsSection
                voiceAudioEngine={voiceAudioEngine}
                isPlaybackTestRunning={isPlaybackTestRunning}
                playbackTestResult={playbackTestResult}
                handlePlaybackTest={handlePlaybackTest}
              />
            );
          case "about":
            return (
              <AboutSection
                appVersion={appVersion}
                appVersionText={appVersionText}
                isDesktopApp={isDesktopApp}
              />
            );
        }
      }
      return null;
    })();
  }

  if (settingsLoading) {
    return (
      <View style={styles.loadingContainer}>
        <Text style={styles.loadingText}>{t("settings.loading")}</Text>
      </View>
    );
  }

  const desktopDetailHeaderLeft = renderDesktopSettingsDetailHeader({
    detailHeader,
    iconSize: theme.iconSize.md,
    iconColor: theme.colors.foregroundMuted,
  });

  // Mobile root: full-screen sidebar-as-list.
  if (isCompactLayout && view.kind === "root") {
    return (
      <View style={styles.container}>
        <BackHeader title={t("settings.title")} onBack={handleBackToWorkspace} />
        <ScrollView style={styles.scrollView} contentContainerStyle={insetBottomStyle}>
          <SettingsSidebar
            view={view}
            onSelectSection={handleSelectSection}
            onSelectHostSection={handleSelectHostSection}
            onSelectHost={handleSelectHost}
            onAddHost={handleAddHost}
            onBackToWorkspace={handleBackToWorkspace}
            activeHostServerId={activeHostServerId}
            layout="mobile"
          />
        </ScrollView>
      </View>
    );
  }

  // Keep the detail ancestry stable across breakpoints: child pages own open
  // dialogs and unsaved form sessions that must survive a sidebar/header switch.
  return (
    <View style={styles.container}>
      <View style={desktopStyles.row}>
        {!isCompactLayout ? (
          <WindowChromeRegion key="sidebar" corners="top-left">
            <SettingsSidebar
              view={view}
              onSelectSection={handleSelectSection}
              onSelectHostSection={handleSelectHostSection}
              onSelectHost={handleSelectHost}
              onAddHost={handleAddHost}
              onBackToWorkspace={handleBackToWorkspace}
              activeHostServerId={activeHostServerId}
              layout="desktop"
            />
          </WindowChromeRegion>
        ) : null}
        <WindowChromeRegion key="detail" corners={isCompactLayout ? "both" : "top-right"}>
          <View style={desktopStyles.contentPane} testID="settings-detail-pane">
            {isCompactLayout ? (
              <SettingsMobileDetailHeader
                detailHeader={detailHeader}
                fallbackBack={handleBackFromDetail}
                iconColor={theme.colors.foregroundMuted}
              />
            ) : (
              <ScreenHeader
                borderless={!detailHeader}
                left={desktopDetailHeaderLeft}
                leftStyle={desktopStyles.detailLeft}
              />
            )}
            <ScrollView style={styles.scrollView} contentContainerStyle={insetBottomStyle}>
              <View
                style={[
                  styles.content,
                  !isCompactLayout && view.kind === "memory" && styles.wideContent,
                ]}
              >
                {content}
              </View>
            </ScrollView>
          </View>
        </WindowChromeRegion>
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const styles = StyleSheet.create((theme) => ({
  pressHighlight: { backgroundColor: theme.colors.interactionHighlight },
  loadingContainer: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
    alignItems: "center",
    justifyContent: "center",
  },
  loadingText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  scrollView: {
    flex: 1,
  },
  content: {
    padding: theme.spacing[4],
    paddingTop: theme.spacing[6],
    width: "100%",
    maxWidth: 720,
    alignSelf: "center",
  },
  wideContent: {
    maxWidth: 920,
  },
  aboutValue: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  aboutVersionMismatch: {
    color: theme.colors.palette.amber[500],
  },
  aboutErrorText: {
    color: theme.colors.palette.red[300],
    fontSize: theme.fontSize.sm,
    marginTop: theme.spacing[1],
  },
  aboutCommunity: {
    marginTop: theme.spacing[4],
  },
  aboutUpdateActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  themeTrigger: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingVertical: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  themeTriggerText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  terminalScrollbackInput: {
    width: 112,
    minHeight: 36,
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
  },
  terminalScrollbackInputText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    textAlign: "right",
  },
  placeholder: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: theme.spacing[8],
  },
  placeholderText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
}));

const desktopStyles = StyleSheet.create((theme) => ({
  row: {
    flex: 1,
    flexDirection: "row",
  },
  contentPane: {
    flex: 1,
  },
  detailLeft: {
    gap: theme.spacing[2],
  },
}));

const sidebarStyles = StyleSheet.create((theme) => ({
  desktopContainer: {
    width: SETTINGS_DESKTOP_SIDEBAR_WIDTH,
    borderRightWidth: 1,
    borderRightColor: theme.colors.border,
    backgroundColor: theme.colors.surfaceSidebar,
  },
  scrollBody: {
    flex: 1,
  },
  sidebarDragArea: {
    position: "relative",
  },
  mobileContainer: {
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
  },
  list: {
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    gap: theme.spacing[1],
  },
  groupLabel: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
  },
  item: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minHeight: 36,
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
  },
  itemHovered: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  itemSelected: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  label: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
    fontWeight: theme.fontWeight.normal,
    flex: 1,
  },
  pickerTrigger: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minHeight: 36,
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
  },
  pickerTriggerHovered: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  pickerTriggerLabel: {
    flex: 1,
    minWidth: 0,
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.normal,
  },
  // Match the setting items' icon footprint so the host label aligns with them.
  pickerTriggerDot: {
    width: theme.iconSize.md,
    height: theme.iconSize.md,
    alignItems: "center",
    justifyContent: "center",
  },
}));
