// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AddProviderSheet } from "./add-provider-sheet";
import { ArkProviderList as ProviderList } from "./ark-provider-list";

vi.mock("react-native", () => ({
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Platform: { OS: "web" },
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({}) },
  withUnistyles: (component: unknown) => component,
}));
vi.mock("lucide-react-native", () => ({ Plus: () => null, PackagePlus: () => null }));
vi.mock("react-native-svg", () => ({ SvgXml: () => null }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/styles/settings", () => ({ settingsStyles: {} }));
vi.mock("@/styles/theme", () => ({ ICON_SIZE: { md: 16 } }));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    visible,
    children,
    testID,
  }: {
    visible: boolean;
    children?: React.ReactNode;
    testID?: string;
  }) => (visible ? <div data-testid={testID}>{children}</div> : null),
}));
vi.mock("@/components/settings", () => ({
  SettingsSection: ({ children }: { children?: React.ReactNode }) => <section>{children}</section>,
  SettingsCard: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  SettingsRow: ({ children, label }: { children?: React.ReactNode; label: string }) => (
    <div>
      {label}
      {children}
    </div>
  ),
  SettingsAddRow: ({ onPress, testID }: { onPress: () => void; testID: string }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      Add provider
    </button>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    testID,
  }: {
    children?: React.ReactNode;
    onPress: () => void;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/hooks/use-acp-provider-catalog", () => ({
  useAcpProviderCatalog: () => ({
    entries: [{ id: "custom-catalog", title: "Custom catalog provider" }],
  }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({
    entries: [{ provider: "existing-custom", label: "My existing provider" }],
    isLoading: false,
  }),
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: { providers: {}, arkConnections: {} } }),
}));
vi.mock("./model-management-capability", () => ({ useModelManagementCapability: () => true }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeIsConnected: () => true,
  useHostRuntimeConnectionStatus: () => "online",
  useHostRuntimeClient: () => null,
}));
vi.mock("@/components/provider-installation", () => ({ useProviderInstallation: () => ({}) }));
vi.mock("@/components/ui/skeleton", () => ({
  SkeletonPulse: () => null,
  useSkeletonPulse: () => null,
}));
vi.mock("@/utils/provider-definitions", () => ({
  buildProviderDefinitions: () => [{ id: "existing-custom", label: "My existing provider" }],
}));
vi.mock("./provider-row", () => ({
  ProviderRow: ({ label }: { label: string }) => <div>{label}</div>,
}));
vi.mock("./provider-glyph", () => ({ ProviderGlyph: () => null }));
vi.mock("./provider-notice", () => ({ ProviderNotice: () => null }));
vi.mock("./row-summary", () => ({ readRowSummary: () => ({}) }));
vi.mock("./provider-config", () => ({
  useProviderConfigActions: () => ({ add: vi.fn(), addingProviderId: null, setEnabled: vi.fn() }),
}));
vi.mock("@/contexts/toast-api-context", () => ({
  useToast: () => ({ show: vi.fn(), error: vi.fn() }),
}));
vi.mock("./ark-connections", () => ({
  ArkConnections: ({ serverId }: { serverId: string }) => (
    <div data-testid="managed-ark-list">{serverId}</div>
  ),
}));
vi.mock("@/model-scenarios/model-scenario-list", () => ({
  ModelScenarioList: () => null,
}));
vi.mock("./ark-provider-hierarchy", () => ({ ArkProviderHierarchy: () => null }));
vi.mock("./model-gateway-panel", () => ({
  ModelGatewayPanel: () => <div data-testid="standalone-model-gateway-panel" />,
  ModelGatewayManagement: () => null,
}));
vi.mock("./model-aggregator-panel", () => ({ ModelAggregatorPanel: () => null }));
vi.mock("./model-aggregator-overview", () => ({
  ModelAggregatorPanel: () => <div data-testid="model-aggregator-overview" />,
}));
vi.mock("./model-aggregator-agent-card", () => ({
  ModelAggregatorAgentSection: () => <div data-testid="model-aggregator-agent-section" />,
}));
vi.mock("@/model-api/model-api-entry-panel", () => ({ ModelApiEntryPanel: () => null }));
vi.mock("./model-coordination-panel", () => ({
  ModelCoordinationPanel: () => <div data-testid="standalone-model-coordination-panel" />,
}));
vi.mock("./ark-provider-sheet", () => ({
  ArkProviderSheet: ({
    visible,
    onClose,
    onSaved,
  }: {
    visible: boolean;
    onClose: () => void;
    onSaved: (result: unknown) => void;
  }) => {
    const save = React.useCallback(
      () =>
        onSaved({ saved: true, providerIds: ["managed-provider"], diagnostic: { verified: true } }),
      [onSaved],
    );
    return visible ? (
      <div data-testid="ark-editor">
        <button type="button" onClick={onClose}>
          Back to catalog
        </button>
        <button type="button" onClick={save}>
          Save Ark
        </button>
      </div>
    ) : null;
  },
}));
afterEach(cleanup);
const noop = () => {};

it("does not offer creating a new model provider from the add agent sheet", () => {
  render(<AddProviderSheet serverId="remote" visible onClose={noop} onAdded={noop} />);
  expect(screen.queryByTestId("provider-catalog-add-ark")).toBeNull();
  expect(screen.getByTestId("add-provider-sheet")).toBeTruthy();
  expect(screen.getByText("Custom catalog provider")).toBeTruthy();
});

it("shows existing custom providers without the removed standalone API model provider section", () => {
  render(<ProviderList serverId="remote" onOpenProvider={noop} />);
  expect(screen.getByText("My existing provider")).toBeTruthy();
  expect(screen.queryByTestId("managed-ark-list")).toBeNull();
  expect(screen.queryByText("API 模型提供方")).toBeNull();
  expect(screen.getByTestId("model-aggregator-overview")).toBeTruthy();
  expect(screen.getByTestId("model-aggregator-agent-section")).toBeTruthy();
  expect(screen.queryByTestId("standalone-model-gateway-panel")).toBeNull();
  expect(screen.queryByTestId("standalone-model-coordination-panel")).toBeNull();
  expect(screen.getByTestId("provider-list-add-row")).toBeTruthy();
});
