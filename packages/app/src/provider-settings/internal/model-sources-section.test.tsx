// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ModelSourcesSection } from "./model-sources-section";

const state = vi.hoisted(() => ({
  syncModelSources: vi.fn(),
  pruneStaleModels: vi.fn(),
  refresh: vi.fn(async () => undefined),
}));

vi.mock("react-native", () => ({
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  Text: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <span data-testid={testID}>{children}</span>
  ),
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({ actions: {}, hint: {}, error: {}, form: {}, formBody: {} }) },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/styles/settings", () => ({ settingsStyles: {} }));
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
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    testID,
  }: {
    children?: React.ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/form-field", () => ({ Field: () => null, FormTextInput: () => null }));
vi.mock("@/components/ui/select-field", () => ({ SelectField: () => null }));
vi.mock("@/components/settings", () => ({
  SettingsCard: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  SettingsRow: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  SettingsSection: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/hooks/use-daemon-config", () => {
  const config = {
    providers: {
      codex: {
        models: [
          { id: "current", label: "Current" },
          { id: "stale", label: "Stale" },
        ],
        modelSources: [{ id: "ferry", url: "http://127.0.0.1:8790/models", format: "openai" }],
      },
    },
  };
  const patchConfig = vi.fn();
  return { useDaemonConfig: () => ({ config, patchConfig }) };
});
vi.mock("@/hooks/use-providers-snapshot", () => {
  const result = { refresh: state.refresh };
  return { useProvidersSnapshot: () => result };
});
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => true }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => ({
    syncModelSources: state.syncModelSources,
    pruneStaleModels: state.pruneStaleModels,
    getModelSourcesStatus: async () => ({ sources: [], error: null }),
  }),
}));

afterEach(() => {
  cleanup();
  state.syncModelSources.mockReset();
  state.pruneStaleModels.mockReset();
});

function sourceStatus() {
  return {
    provider: "codex",
    sourceId: "ferry",
    url: "http://127.0.0.1:8790/models",
    format: "openai",
    enabled: true,
    refreshIntervalMinutes: 60,
    fetchedAt: "2026-12-21T00:00:00.000Z",
    ok: true,
    error: null,
    modelCount: 1,
    stale: false,
  };
}

function report() {
  return {
    provider: "codex",
    sourceId: "ferry",
    ok: true,
    error: null,
    added: [],
    removed: [],
    updated: [],
    affectedAgents: { active: 0, archived: 0 },
    aliasSuggestions: [],
  };
}

it("confirms stale models after syncing and only prunes on confirmation", async () => {
  state.syncModelSources.mockResolvedValue({
    reports: [report()],
    sources: [sourceStatus()],
    staleModels: ["stale"],
    error: null,
  });
  state.pruneStaleModels.mockResolvedValue({ removed: ["stale"], error: null });
  render(<ModelSourcesSection serverId="s1" provider="codex" />);

  expect(screen.getByTestId("model-source-sync").textContent).toContain("modelSources.syncNow");
  fireEvent.click(screen.getByTestId("model-source-sync-prune"));

  await waitFor(() => expect(screen.getByTestId("model-source-prune-sheet")).toBeTruthy());
  expect(state.pruneStaleModels).not.toHaveBeenCalled();
  expect(screen.getByTestId("model-source-prune-models").textContent).toContain("Stale · stale");

  fireEvent.click(screen.getByTestId("model-source-prune-confirm"));
  await waitFor(() => expect(state.pruneStaleModels).toHaveBeenCalledWith({ provider: "codex" }));
  await waitFor(() =>
    expect(screen.getByTestId("model-source-prune-result").textContent).toContain(
      "modelSources.pruneResult",
    ),
  );
  expect(screen.queryByTestId("model-source-prune-sheet")).toBeNull();
  expect(state.refresh).toHaveBeenCalledWith(["codex"]);
});

it("reports when there are no stale configured models to remove", async () => {
  state.syncModelSources.mockResolvedValue({
    reports: [report()],
    sources: [sourceStatus()],
    staleModels: [],
    error: null,
  });
  render(<ModelSourcesSection serverId="s1" provider="codex" />);

  fireEvent.click(screen.getByTestId("model-source-sync-prune"));
  await waitFor(() =>
    expect(screen.getByTestId("model-source-prune-result").textContent).toContain(
      "modelSources.pruneNothing",
    ),
  );
  expect(screen.queryByTestId("model-source-prune-sheet")).toBeNull();
  expect(state.pruneStaleModels).not.toHaveBeenCalled();
});
