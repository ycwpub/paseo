import React, { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_THEME_PREFERENCE,
  resolveContentMaxWidth,
  type AppSettings,
} from "@/hooks/use-settings/storage";
import {
  REGISTERED_THEMES,
  PLUGIN_THEME_NAMES,
  PLUGIN_THEME_PREFERENCE,
  type Theme,
} from "@/styles/theme";
import { buildPluginTheme } from "@/plugins/themes/build";
import type { PluginThemeOption } from "@/plugins/themes";
import { AppearanceProvider, useContributedThemes } from "./provider";

const state = vi.hoisted(() => ({
  settings: {} as AppSettings,
  loading: false,
  catalog: [] as PluginThemeOption[],
  themes: new Map<string, Theme>(),
  active: undefined as string | undefined,
  adaptive: false,
  mounts: 0,
  updateSettings: vi.fn(),
}));

vi.mock("@/hooks/use-settings", () => ({
  DEFAULT_THEME_PREFERENCE,
  resolveContentMaxWidth,
  useAppSettings: () => ({
    settings: state.settings,
    isLoading: state.loading,
    updateSettings: state.updateSettings,
  }),
}));
vi.mock("@/plugins/themes", () => ({
  usePluginThemeCatalog: () => state.catalog,
  rememberPluginThemeHost: vi.fn(),
}));
vi.mock("react-native-unistyles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-native-unistyles")>()),
  UnistylesRuntime: {
    get themeName() {
      return state.active;
    },
    updateTheme(name: string, update: (theme: Theme) => Theme) {
      const theme = state.themes.get(name);
      if (!theme) throw new Error(`Unregistered theme: ${name}`);
      state.themes.set(name, update(theme));
    },
    setTheme(name: string) {
      state.active = name;
    },
    setAdaptiveThemes(enabled: boolean) {
      state.adaptive = enabled;
    },
  },
}));

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.settings = {
    ...DEFAULT_APP_SETTINGS,
    theme: PLUGIN_THEME_PREFERENCE,
    pluginThemeId: "test/theme/distinct",
  };
  state.loading = false;
  state.catalog = [];
  state.themes = new Map(Object.entries(REGISTERED_THEMES));
  state.active = undefined;
  state.adaptive = false;
  state.mounts = 0;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function option(code = "#414243"): PluginThemeOption {
  return {
    id: "test/theme/distinct",
    serverId: "theme-host",
    name: "Distinct",
    swatch: "#101112",
    theme: buildPluginTheme({
      id: "distinct",
      name: "Distinct",
      appearance: "dark",
      colors: {
        background: "#101112",
        foreground: "#f1f2f3",
        raised: "#202122",
        control: "#303132",
        border: "#404142",
        mutedForeground: "#909192",
        ring: "#606162",
        elevated: "#212223",
        bubbleUser: "#313233",
        code,
      },
    }),
  };
}

function Screen() {
  const { selected } = useContributedThemes();
  useEffect(() => {
    state.mounts++;
  }, []);
  return <span>{selected?.name ?? "Built-in"}</span>;
}
function render() {
  act(() =>
    root.render(
      <AppearanceProvider>
        <Screen />
      </AppearanceProvider>,
    ),
  );
}
function activeTheme(): Theme {
  const theme = state.active && state.themes.get(state.active);
  if (!theme) throw new Error("No active theme");
  return theme;
}

it("applies late catalog arrival and same-scheme semantic refresh without remounting screens", () => {
  render();
  expect(container.textContent).toBe("Built-in");
  state.catalog = [option()];
  render();
  expect(state.active).toBe(PLUGIN_THEME_NAMES.dark);
  expect(state.adaptive).toBe(false);
  expect(activeTheme().colors.surfaceCode).toBe("#414243");
  expect(activeTheme().colors.surfaceBubbleUser).toBe("#313233");
  state.catalog = [option("#717273")];
  render();
  expect(activeTheme().colors.surfaceCode).toBe("#717273");
  expect(activeTheme().colors.surface1).toBe("#202122");
  expect(activeTheme().fontSize.content).toBe(state.settings.contentFontSize);
  expect(state.mounts).toBe(1);
});

it("waits for settings hydration and restores system appearance when a plugin theme disappears", () => {
  state.loading = true;
  state.catalog = [option()];
  render();
  expect(state.mounts).toBe(0);
  state.loading = false;
  render();
  expect(state.mounts).toBe(1);
  state.catalog = [];
  render();
  expect(state.adaptive).toBe(true);
  expect(container.textContent).toBe("Built-in");
  state.settings = { ...state.settings, theme: "light" };
  render();
  expect(state.active).toBe("light");
  expect(state.adaptive).toBe(false);
  expect(state.mounts).toBe(1);
});
