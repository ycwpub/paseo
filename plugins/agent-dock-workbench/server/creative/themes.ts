import { randomUUID } from "node:crypto";
import {
  themesStateSchema,
  themeSchema,
  themeInputSchema,
  preferencesSchema,
  semanticKeys,
  type ThemeInput,
  type CreativeTheme,
  type ThemesState,
  type Palette,
} from "../../shared/creative.js";
import { DurableStore } from "../store.js";

const defaults: Record<"light" | "dark", Palette> = {
  dark: {
    background: "#18181b",
    foreground: "#fafafa",
    raised: "#27272a",
    control: "#3f3f46",
    border: "#52525b",
    accent: "#a78bfa",
    mutedForeground: "#d4d4d8",
    ring: "#a78bfa",
    sidebar: "#18181b",
    sidebarHover: "#27272a",
    sidebarSelected: "#3f3f46",
    surface3: "#3f3f46",
    surface4: "#52525b",
    foregroundExtraMuted: "#a1a1aa",
  },
  light: {
    background: "#ffffff",
    foreground: "#18181b",
    raised: "#f4f4f5",
    control: "#e4e4e7",
    border: "#a1a1aa",
    accent: "#6d28d9",
    mutedForeground: "#3f3f46",
    ring: "#6d28d9",
    sidebar: "#f4f4f5",
    sidebarHover: "#e4e4e7",
    sidebarSelected: "#d4d4d8",
    surface3: "#e4e4e7",
    surface4: "#d4d4d8",
    foregroundExtraMuted: "#52525b",
  },
};
const mapping: Partial<Record<(typeof semanticKeys)[number], keyof Palette>> = {
  bgCanvas: "background",
  bgSidebar: "sidebar",
  bgSurface: "raised",
  bgSurfaceHover: "control",
  textPrimary: "foreground",
  textSecondary: "mutedForeground",
  textMuted: "foregroundExtraMuted",
  borderSubtle: "border",
  borderStrong: "ring",
  accent: "accent",
  accentSoft: "sidebarSelected",
};
export function hex(value: string, background = "#ffffff"): string {
  let input = value.trim();
  if (/^#[\da-f]{3,4}$/i.test(input))
    input = `#${input
      .slice(1)
      .split("")
      .map((c) => c + c)
      .join("")}`;
  if (!/^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(input)) throw new Error("THEME_INVALID_COLOR");
  if (input.length === 9) {
    const alpha = parseInt(input.slice(7), 16) / 255;
    return `#${[1, 3, 5]
      .map((i) =>
        Math.round(
          parseInt(input.slice(i, i + 2), 16) * alpha +
            parseInt(background.slice(i, i + 2), 16) * (1 - alpha),
        )
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")}`;
  }
  return input.toLowerCase();
}
function luminance(color: string): number {
  const rgb = [1, 3, 5]
    .map((i) => parseInt(hex(color).slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return rgb[0]! * 0.2126 + rgb[1]! * 0.7152 + rgb[2]! * 0.0722;
}
export function contrast(a: string, b: string): number {
  const x = luminance(a),
    y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
export function correctContrast(
  color: string,
  backgrounds: string[],
  target: number,
): { color: string; ratio: number } {
  const ratio = (value: string) => Math.min(...backgrounds.map((bg) => contrast(value, bg)));
  if (ratio(color) >= target) return { color, ratio: ratio(color) };
  const dest = ratio("#000000") > ratio("#ffffff") ? "#000000" : "#ffffff";
  for (let step = 1; step <= 100; step++) {
    const mixed = `#${[1, 3, 5]
      .map((i) =>
        Math.round(
          parseInt(color.slice(i, i + 2), 16) * (1 - step / 100) +
            (parseInt(dest.slice(i, i + 2), 16) * step) / 100,
        )
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")}`;
    if (ratio(mixed) >= target) return { color: mixed, ratio: ratio(mixed) };
  }
  return { color: dest, ratio: ratio(dest) };
}
export function buildTheme(input: ThemeInput): CreativeTheme {
  const data = themeInputSchema.parse(input),
    colors: Palette = { ...defaults[data.appearance], ...data.colors };
  for (const [key, value] of Object.entries(data.tokens ?? {})) {
    const paletteKey = mapping[key as (typeof semanticKeys)[number]];
    if (paletteKey) colors[paletteKey] = value;
  }
  colors.background = hex(colors.background);
  for (const key of Object.keys(colors) as (keyof Palette)[])
    colors[key] = hex(colors[key], colors.background);
  const adjustments: CreativeTheme["adjustments"] = [];
  const fix = (key: keyof Palette, bgs: (keyof Palette)[], minimum: number) => {
    const before = colors[key],
      adjusted = correctContrast(
        before,
        bgs.map((backgroundKey) => colors[backgroundKey]),
        minimum,
      );
    colors[key] = adjusted.color;
    if (before !== adjusted.color)
      adjustments.push({ key, before, after: adjusted.color, ratio: adjusted.ratio });
  };
  fix("foreground", ["background", "raised", "sidebar"], 7);
  fix("mutedForeground", ["background", "raised", "sidebar"], 4.5);
  fix("foregroundExtraMuted", ["background", "sidebar"], 3.2);
  const tokens: Partial<CreativeTheme["tokens"]> = {};
  for (const key of semanticKeys)
    tokens[key] = hex(
      data.tokens?.[key] ??
        (mapping[key]
          ? colors[mapping[key]!]
          : (
              {
                bgElevated: colors.raised,
                bgBubbleUser: colors.surface3,
                bgCode: colors.control,
                textInverse: data.appearance === "dark" ? "#18181b" : "#ffffff",
                accentForeground: data.appearance === "dark" ? "#18181b" : "#ffffff",
                success: "#22c55e",
                warning: "#d97706",
                danger: "#ef4444",
                info: "#3b82f6",
              } as Record<string, string>
            )[key]!),
      colors.background,
    );
  for (const [key, target] of [
    ["textPrimary", 7],
    ["textSecondary", 4.5],
    ["textMuted", 3.2],
  ] as const) {
    const before = tokens[key]!,
      adjusted = correctContrast(
        before,
        [tokens.bgCanvas!, tokens.bgSidebar!, tokens.bgSurface!, tokens.bgElevated!],
        target,
      );
    tokens[key] = adjusted.color;
    colors[mapping[key]!] = adjusted.color;
    if (before !== adjusted.color)
      adjustments.push({ key, before, after: adjusted.color, ratio: adjusted.ratio });
  }
  for (const [key, bg, minimum] of [
    ["textInverse", "bgBubbleUser", 4.5],
    ["accentForeground", "accent", 4.5],
  ] as const) {
    const before = tokens[key]!,
      adjusted = correctContrast(before, [tokens[bg]!], minimum);
    tokens[key] = adjusted.color;
    if (before !== adjusted.color)
      adjustments.push({ key, before, after: adjusted.color, ratio: adjusted.ratio });
  }
  return themeSchema.parse({
    id: data.id ?? `creative-${randomUUID()}`,
    name: data.name,
    description: data.description ?? "",
    appearance: data.appearance,
    source: data.source ?? "custom",
    colors,
    tokens,
    adjustments,
  });
}

export class ThemeStore {
  private readonly store: DurableStore<ThemesState>;
  private readonly listeners = new Set<(state: ThemesState) => void>();
  constructor(file: string) {
    this.store = new DurableStore(file, themesStateSchema, () => ({
      revision: 0,
      themes: [],
      preferences: { mode: "system" },
    }));
  }
  state(): Promise<ThemesState> {
    return this.store.read();
  }
  subscribe(listener: (state: ThemesState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  close(): void {
    this.listeners.clear();
  }
  private async change(mutate: (state: ThemesState) => void): Promise<ThemesState> {
    const committed = await this.store.update((state) => {
      mutate(state);
      state.revision++;
      return structuredClone(state);
    });
    for (const listener of this.listeners) {
      try {
        listener(structuredClone(committed));
      } catch {
        /* One consumer must not block persistence or other consumers. */
      }
    }
    return committed;
  }
  async save(input: ThemeInput): Promise<CreativeTheme> {
    let theme: CreativeTheme | undefined;
    await this.change((state) => {
      const existing = input.id ? state.themes.find((saved) => saved.id === input.id) : undefined;
      const tokens = { ...existing?.tokens, ...input.tokens };
      for (const [semantic, palette] of Object.entries(mapping))
        if (
          palette &&
          input.colors?.[palette] !== undefined &&
          input.tokens?.[semantic as (typeof semanticKeys)[number]] === undefined
        )
          delete tokens[semantic as (typeof semanticKeys)[number]];
      theme = buildTheme({
        ...existing,
        ...input,
        colors: { ...existing?.colors, ...input.colors },
        tokens,
      });
      if (existing) state.themes[state.themes.indexOf(existing)] = theme;
      else {
        if (state.themes.length >= 200) throw new Error("THEME_LIMIT");
        state.themes.push(theme);
      }
    });
    return theme!;
  }
  delete(id: string): Promise<ThemesState> {
    return this.change((state) => {
      if (!state.themes.some((theme) => theme.id === id)) throw new Error("THEME_NOT_FOUND");
      state.themes = state.themes.filter((theme) => theme.id !== id);
      if (state.preferences.lightId === id) delete state.preferences.lightId;
      if (state.preferences.darkId === id) delete state.preferences.darkId;
    });
  }
  preferences(input: ThemesState["preferences"]): Promise<ThemesState> {
    return this.change((state) => {
      const prefs = preferencesSchema.parse(input);
      for (const [key, appearance] of [
        ["lightId", "light"],
        ["darkId", "dark"],
      ] as const)
        if (
          prefs[key] &&
          !state.themes.some((theme) => theme.id === prefs[key] && theme.appearance === appearance)
        )
          throw new Error("THEME_PREFERENCE_INVALID");
      state.preferences = prefs;
    });
  }
  async export(): Promise<string> {
    const state = await this.state();
    return JSON.stringify(
      {
        format: "paseo.creative.themes",
        version: 1,
        themes: state.themes,
        preferences: state.preferences,
      },
      null,
      2,
    );
  }
  async import(content: string): Promise<ThemesState> {
    let data: {
      format: string;
      version: number;
      themes: CreativeTheme[];
      preferences?: ThemesState["preferences"];
    };
    try {
      data = JSON.parse(content);
      if (
        data.format !== "paseo.creative.themes" ||
        data.version !== 1 ||
        !Array.isArray(data.themes) ||
        data.themes.length > 200
      )
        throw new Error();
    } catch {
      throw new Error("THEME_IMPORT_INVALID");
    }
    const themes = data.themes.map((theme) => buildTheme(themeSchema.parse(theme)));
    if (new Set(themes.map((theme) => theme.id)).size !== themes.length)
      throw new Error("THEME_DUPLICATE_ID");
    return this.change((state) => {
      const merged = new Map(state.themes.map((theme) => [theme.id, theme]));
      for (const theme of themes) merged.set(theme.id, theme);
      if (merged.size > 200) throw new Error("THEME_LIMIT");
      state.themes = [...merged.values()];
      if (data.preferences) {
        const preferences = preferencesSchema.parse(data.preferences);
        for (const [key, mode] of [
          ["lightId", "light"],
          ["darkId", "dark"],
        ] as const)
          if (
            preferences[key] &&
            !state.themes.some(
              (theme) => theme.id === preferences[key] && theme.appearance === mode,
            )
          )
            delete preferences[key];
        state.preferences = preferences;
      }
    });
  }
}
