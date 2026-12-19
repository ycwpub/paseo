// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { ProviderList } from "@/provider-settings/internal/provider-list";
import { createMutableDaemonConfig } from "@/test-utils/mutable-daemon-config";

const state = vi.hoisted(() => ({
  entries: [] as ProviderSnapshotEntry[] | undefined,
  connected: true,
  connectionStatus: "online" as "online" | "offline" | "connecting" | "error" | "idle",
  patchConfig: vi.fn(async () => undefined),
  open: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { name?: string; count?: number }) => {
      if (key === "settings.providers.providerDetails") return `${values?.name} provider details`;
      if (key === "settings.providers.enableProvider") return `Enable ${values?.name}`;
      if (key === "settings.providers.statuses.disabled") return "Disabled";
      return key;
    },
  }),
}));
vi.mock("@/components/settings", () => ({
  SettingsSection: ({ children }: { children: React.ReactNode }) => <section>{children}</section>,
  SettingsCard: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SettingsAddRow: ({ label }: { label: string }) => <span>{label}</span>,
  SettingsDetailRow: ({
    label,
    hint,
    control,
    onPress,
    accessibilityLabel,
  }: {
    label: string;
    hint?: string;
    control?: React.ReactNode;
    onPress: () => void;
    accessibilityLabel: string;
  }) => (
    <div role="button" aria-label={accessibilityLabel} onClick={onPress}>
      <span>{label}</span>
      <span>{hint}</span>
      {control}
    </div>
  ),
}));
vi.mock("@/components/provider-installation", () => ({
  useProviderInstallation: () => ({
    state: { status: "ready", installation: null },
    updates: { status: "ready", updateCheck: null },
    action: null,
  }),
}));
vi.mock("@/provider-settings/internal/add-provider-sheet", () => ({
  AddProviderSheet: () => null,
}));
vi.mock("@/provider-settings/internal/provider-glyph", () => ({
  ProviderGlyph: () => null,
}));
vi.mock("@/contexts/toast-api-context", () => ({
  useToast: () => ({ error: vi.fn() }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: state.entries, isLoading: false, refresh: vi.fn() }),
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({
    config: createMutableDaemonConfig(),
    patchConfig: state.patchConfig,
  }),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeIsConnected: () => state.connected,
  useHostRuntimeConnectionStatus: () => state.connectionStatus,
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => false }));

function entry(provider: string, enabled = true): ProviderSnapshotEntry {
  return {
    provider,
    label: provider === "claude" ? "Claude" : "Codex",
    description: "",
    enabled,
    status: enabled ? "ready" : "unavailable",
    defaultModeId: null,
    modes: [],
    models: [{ provider, id: "model", label: "Model" }],
  };
}

beforeEach(() => {
  state.entries = [entry("claude"), entry("codex", false)];
  state.connected = true;
  state.connectionStatus = "online";
  state.patchConfig.mockClear();
  state.open.mockClear();
});
afterEach(cleanup);

test("canonical provider list retains snapshot labels and disabled-provider navigation", () => {
  render(<ProviderList serverId="host" onOpenProvider={state.open} />);
  expect(screen.getByText("Claude")).toBeTruthy();
  expect(screen.getByText("Codex")).toBeTruthy();
  expect(screen.getByText("Disabled")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Codex provider details" }));
  expect(state.open).toHaveBeenCalledExactlyOnceWith("codex");
});

test("canonical provider switch writes config without opening the diagnostic sheet", async () => {
  render(<ProviderList serverId="host" onOpenProvider={state.open} />);
  fireEvent.click(screen.getByRole("switch", { name: "Enable Claude" }));
  await waitFor(() =>
    expect(state.patchConfig).toHaveBeenCalledExactlyOnceWith({
      providers: { claude: { enabled: false } },
    }),
  );
  expect(state.open).not.toHaveBeenCalled();
});

test("keeps showing cached providers while the host is reconnecting", () => {
  state.connected = false;
  state.connectionStatus = "connecting";
  render(<ProviderList serverId="host" onOpenProvider={state.open} />);
  expect(screen.getByText("Claude")).toBeTruthy();
  expect(screen.getByText("Codex")).toBeTruthy();
  expect(screen.getByText("settings.providers.addProvider")).toBeTruthy();
  expect(screen.queryByText("settings.providers.unavailable")).toBeNull();
});

test("shows a loading list while the host connects before any snapshot", () => {
  state.entries = undefined;
  state.connected = false;
  state.connectionStatus = "connecting";
  render(<ProviderList serverId="host" onOpenProvider={state.open} />);
  expect(screen.getByTestId("providers-skeleton")).toBeTruthy();
  expect(screen.queryByText("settings.providers.unavailable")).toBeNull();
});

test("shows the unavailable notice once an offline host has no cached snapshot", () => {
  state.entries = undefined;
  state.connected = false;
  state.connectionStatus = "offline";
  render(<ProviderList serverId="host" onOpenProvider={state.open} />);
  expect(screen.getByText("settings.providers.unavailable")).toBeTruthy();
  expect(screen.queryByTestId("providers-skeleton")).toBeNull();
});
