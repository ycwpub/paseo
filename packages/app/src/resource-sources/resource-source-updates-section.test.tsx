/**
 * @vitest-environment jsdom
 */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResourceSourceUpdateItem } from "./model";
import { ResourceSourceUpdatesSection } from "./resource-source-updates-section";

(globalThis as typeof globalThis & { React: typeof React }).React = React;

const state = vi.hoisted(() => ({
  supported: true,
  connected: true,
  enabled: true,
  sourceKey: "plugin-registry",
  sourceOptions: [
    { value: "plugin-registry", label: "Plugin registry (default)" },
    { value: "plugin-marketplace:m1", label: "Plugin marketplace: Local market" },
  ],
  setSourceKey: vi.fn(),
  items: [] as ResourceSourceUpdateItem[],
  lastCheckedAt: null as number | null,
  checking: false,
  updating: false,
  updatingPluginIds: new Set<string>(),
  error: null as string | null,
  checkNow: vi.fn(),
  updateItems: vi.fn(),
  updateAll: vi.fn(),
}));

vi.mock("./use-resource-source-updates", () => ({
  useResourceSourceUpdates: () => state,
}));

const skillUpdate: ResourceSourceUpdateItem = {
  id: "demo:skill:deploy",
  kind: "skills",
  pluginId: "demo",
  pluginDisplayName: "Demo Plugin",
  resourceType: "skill",
  resourceName: "deploy",
  currentLabel: "aaaaaaa",
  targetLabel: "bbbbbbb",
  targetKind: "managed",
};

beforeEach(() => {
  Object.assign(state, {
    supported: true,
    connected: true,
    enabled: true,
    sourceKey: "plugin-registry",
    items: [],
    lastCheckedAt: null,
    checking: false,
    updating: false,
    updatingPluginIds: new Set<string>(),
    error: null,
  });
  state.setSourceKey.mockReset();
  state.checkNow.mockReset().mockResolvedValue(undefined);
  state.updateItems.mockReset().mockResolvedValue(undefined);
  state.updateAll.mockReset().mockResolvedValue(undefined);
});

afterEach(cleanup);

describe("ResourceSourceUpdatesSection", () => {
  it("renders nothing when the host cannot manage plugins", () => {
    state.supported = false;
    render(<ResourceSourceUpdatesSection serverId="host-a" kind="skills" />);
    expect(screen.queryByTestId("resource-source-skills")).toBeNull();
  });

  it("shows the selected download source and empty state before any check", () => {
    render(<ResourceSourceUpdatesSection serverId="host-a" kind="skills" />);
    expect(screen.getByText("Skill download source and updates")).toBeTruthy();
    expect(screen.getByText("Plugin registry (default)")).toBeTruthy();
    expect(screen.getByText("Not checked yet")).toBeTruthy();
    expect(screen.getByText("No updates available from this download source.")).toBeTruthy();
    expect(screen.queryByTestId("resource-source-skills-update-all")).toBeNull();
  });

  it("lists pending updates and updates one item or all of them", () => {
    state.items = [skillUpdate];
    state.lastCheckedAt = Date.UTC(2026, 11, 21, 12, 0, 0);
    render(<ResourceSourceUpdatesSection serverId="host-a" kind="skills" />);

    expect(screen.getByText("deploy")).toBeTruthy();
    expect(screen.getByText("Skill · Demo Plugin")).toBeTruthy();
    expect(screen.getByText("aaaaaaa → bbbbbbb")).toBeTruthy();

    fireEvent.click(screen.getByTestId("resource-source-skills-check"));
    expect(state.checkNow).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Update deploy" }));
    expect(state.updateItems).toHaveBeenCalledWith([skillUpdate]);

    fireEvent.click(screen.getByTestId("resource-source-skills-update-all"));
    expect(state.updateAll).toHaveBeenCalledTimes(1);
  });

  it("shows the check error", () => {
    state.error = "network down";
    render(<ResourceSourceUpdatesSection serverId="host-a" kind="tools" />);
    expect(screen.getByText("Update check failed")).toBeTruthy();
    expect(screen.getByText("network down")).toBeTruthy();
  });
});
