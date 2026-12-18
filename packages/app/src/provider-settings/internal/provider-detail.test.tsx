// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { ProviderDetail } from "./provider-detail";

const state = vi.hoisted(() => ({ setTranslate: vi.fn() }));
vi.mock("react-native", () => ({
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({ section: {} }) },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/styles/settings", () => ({ settingsStyles: {} }));
vi.mock("@/components/ui/alert", () => ({ Alert: () => null }));
vi.mock("@/components/ui/button", () => ({ Button: () => null }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: vi.fn() }));
vi.mock("@/components/settings", () => ({
  SettingsCard: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  SettingsSection: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  SettingsRow: () => null,
  SettingsDetailRow: () => null,
  SettingsSwitch: () => null,
}));
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    testID,
  }: {
    value: boolean;
    onValueChange: (value: boolean) => void;
    testID: string;
  }) => {
    const handleClick = React.useCallback(() => onValueChange(!value), [onValueChange, value]);
    return (
      <button
        type="button"
        data-testid={testID}
        role="switch"
        aria-checked={value}
        onClick={handleClick}
      />
    );
  },
}));
vi.mock("@/agent-stream/aiden-claude-reasoning-settings", () => ({
  useAidenClaudeReasoningSettings: () => ({
    translateToChinese: false,
    setTranslateToChinese: state.setTranslate,
  }),
}));
vi.mock("@/components/provider-installation", () => ({
  useProviderInstallation: () => ({
    state: { status: "unsupported" },
    updates: { status: "ready" },
    refresh: vi.fn(),
  }),
}));
vi.mock("@/components/provider-installation-section", () => ({
  ProviderInstallationSection: () => null,
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ refresh: vi.fn(), isRefreshing: false }),
}));
vi.mock("./provider-config", () => ({
  readCatalogProviderInstallGuide: () => null,
  useProviderConfigActions: () => ({ setEnabled: vi.fn() }),
}));
vi.mock("./managed-provider-models", () => ({ ManagedProviderModels: () => null }));
vi.mock("./model-sources-section", () => ({ ModelSourcesSection: () => null }));
vi.mock("./provider-models", () => ({ ProviderModels: () => null }));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => true }));
vi.mock("./managed-provider-actions", () => ({ ManagedProviderActions: () => null }));
vi.mock("./ark-provider-detail", () => ({ ArkProviderDetail: () => null }));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: { providers: {}, arkConnections: {} } }),
}));
vi.mock("./diagnostic-sheet", () => ({ DiagnosticSheet: () => null }));
vi.mock("./provider-refresh", () => ({
  ProviderRefreshButton: () => null,
  useCheckedLabel: () => "",
}));
vi.mock("./provider-notice", () => ({ ProviderNotice: () => null }));
vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeIsConnected: () => true }));

afterEach(() => {
  cleanup();
  state.setTranslate.mockClear();
});

function createDetail(provider: string) {
  const entry: ProviderSnapshotEntry = {
    provider,
    label: provider,
    status: "ready",
    enabled: true,
    modes: [],
    models: [],
  };
  return {
    provider: entry.provider,
    label: entry.label ?? entry.provider,
    presence: { kind: "found" as const, entry },
    canRemove: () => false,
    removing: false,
    remove: vi.fn(),
  };
}

it("keeps the Aiden translation preference usable in the canonical provider detail", () => {
  const detail = createDetail("aiden-claude");
  const { rerender } = render(<ProviderDetail serverId="host" detail={detail} />);
  fireEvent.click(screen.getByTestId("aiden-claude-reasoning-translation-switch"));
  expect(state.setTranslate).toHaveBeenCalledWith(true);
  const codexDetail = createDetail("codex");
  rerender(<ProviderDetail serverId="host" detail={codexDetail} />);
  expect(screen.queryByTestId("aiden-claude-reasoning-translation-switch")).toBeNull();
});
