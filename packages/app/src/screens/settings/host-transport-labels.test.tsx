/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { defaultHostAppearance } from "@/hosts/appearance";
import { HostConnectionLine } from "@/hosts/host-icon";
import type { HostRuntimeSnapshot } from "@/runtime/host-runtime";
import type { HostProfile } from "@/types/host-connection";
import { ClientHostsSection } from "./client-hosts-page";

const noop = () => undefined;
const disabledDaemonOption = { visible: false, onPress: noop };
const state = vi.hoisted(() => ({
  snapshot: {} as HostRuntimeSnapshot,
  hosts: [] as HostProfile[],
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeSnapshot: () => state.snapshot,
  useHosts: () => state.hosts,
  useHostMutations: () => ({}),
}));
vi.mock("@/hooks/use-is-local-daemon", () => ({
  useLocalDaemonServerId: () => null,
  useIsLocalDaemon: () => false,
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (value: unknown) => unknown) => selector({ sessions: {} }),
}));
vi.mock("@/hosts/host-status-icon", () => ({ HostStatusIcon: () => null }));
vi.mock("@/components/host-status-dot", () => ({ HostStatusDot: () => null }));
vi.mock("@/desktop/daemon/desktop-daemon", () => ({
  startDesktopDaemon: vi.fn(),
  stopDesktopDaemon: vi.fn(),
}));
vi.mock("@/desktop/hooks/use-daemon-status", () => ({ useDaemonStatus: () => ({}) }));
vi.mock("@/desktop/settings/desktop-settings", () => ({ useDesktopSettings: () => ({}) }));
vi.mock("@/screens/settings/host-page", () => ({ HostConnectionError: () => null }));
vi.mock("@/screens/settings/host-appearance-section", () => ({
  HostAppearanceSection: () => null,
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({ AdaptiveModalSheet: () => null }));
vi.mock("@/components/ui/button", () => ({ Button: () => null }));
vi.mock("@/components/ui/status-badge", () => ({ StatusBadge: () => null }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/components/settings", () => ({
  SettingsSection: ({ children }: { children: ReactNode }) => <section>{children}</section>,
  SettingsCard: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SettingsDetailRow: ({ label, hint }: { label: string; hint?: string }) => (
    <div>
      {label}
      <span>{hint}</span>
    </div>
  ),
  SettingsAddRow: () => null,
  SettingsDetailHeader: () => null,
  SettingsRow: () => null,
}));

beforeEach(() => {
  state.hosts = [
    {
      serverId: "remote",
      label: "远程主机",
      appearance: defaultHostAppearance(),
      lifecycle: {},
      connections: [],
      preferredConnectionId: null,
      createdAt: "2026-12-08T00:00:00Z",
      updatedAt: "2026-12-08T00:00:00Z",
    },
  ];
  state.snapshot = {
    serverId: "remote",
    activeConnectionId: "relay",
    activeConnection: { type: "relay", endpoint: "relay.example:6769", display: "relay" },
    connectionStatus: "online",
    transport: { type: "relay", endpoint: "relay.example:6769", e2ee: true },
    probeByConnectionId: new Map(),
    client: null,
    lastError: null,
    lastOnlineAt: null,
    agentDirectoryStatus: "idle",
    agentDirectoryError: null,
    hasEverLoadedAgentDirectory: false,
    clientGeneration: 0,
    connectionEpoch: 0,
  };
});
afterEach(cleanup);

test.each(["sidebar", "settings"] as const)(
  "%s follows the live Relay → direct → Relay transport without changing the configured route",
  (surface) => {
    const element =
      surface === "sidebar" ? (
        <HostConnectionLine serverId="remote" />
      ) : (
        <ClientHostsSection
          onSelectHost={noop}
          onAddHost={noop}
          enableBuiltInDaemonOption={disabledDaemonOption}
        />
      );
    const mounted = render(element);
    expect(screen.getByText(/relay\.example:6769/)).toBeDefined();
    state.snapshot = {
      ...state.snapshot,
      transport: {
        type: "direct",
        endpoint: "ws://10.37.55.187:30267",
        e2ee: true,
        upgradedFromRelay: true,
      },
    };
    mounted.rerender(React.cloneElement(element));
    expect(screen.getByText(/10\.37\.55\.187:30267/)).toBeDefined();
    expect(screen.queryByText(/relay\.example:6769/)).toBeNull();
    state.snapshot = {
      ...state.snapshot,
      transport: { type: "relay", endpoint: "relay.example:6769", e2ee: true },
    };
    mounted.rerender(React.cloneElement(element));
    expect(screen.getByText(/relay\.example:6769/)).toBeDefined();
    expect(screen.queryByText(/10\.37\.55\.187:30267/)).toBeNull();
    expect(state.snapshot.activeConnection?.type).toBe("relay");
  },
);
