import type { PluginThemeContribution } from "@getpaseo/plugin";
import { describe, expect, it } from "vitest";
import { darkTheme, lightTheme } from "@/styles/theme";
import { toPluginTheme } from "../theme";
import { buildPluginTheme, parsePluginThemeContribution } from "./build";
import { createMarkdownStyles } from "@/components/markdown/styles";

const legacy: PluginThemeContribution = {
  id: "distinct",
  name: "Distinct semantic roles",
  appearance: "dark",
  colors: {
    background: "#101112",
    foreground: "#f1f2f3",
    raised: "#202122",
    control: "#303132",
    border: "#404142",
    accent: "#505152",
    mutedForeground: "#909192",
    ring: "#606162",
  },
};

const roles = {
  elevated: "#212223",
  bubbleUser: "#313233",
  code: "#414243",
  foregroundInverse: "#a1a2a3",
  accentForeground: "#b1b2b3",
  surfaceHover: "#515253",
  surfaceSelected: "#616263",
  borderAccent: "#717273",
  statusSuccess: "#123456",
  statusWarning: "#234567",
  statusDanger: "#345678",
  statusInfo: "#456789",
};

describe.each(["dark", "light"] as const)("%s plugin semantic roles", (appearance) => {
  it("validates and applies distinct semantic roles without repainting generic surfaces", () => {
    const contribution = parsePluginThemeContribution({
      ...legacy,
      appearance,
      colors: { ...legacy.colors, ...roles },
    });
    const theme = buildPluginTheme(contribution);
    expect(theme.colors).toMatchObject({
      surface0: legacy.colors.background,
      surface1: legacy.colors.raised,
      surface2: legacy.colors.control,
      surfaceElevated: roles.elevated,
      surfaceBubbleUser: roles.bubbleUser,
      surfaceCode: roles.code,
      foregroundInverse: roles.foregroundInverse,
      accentForeground: roles.accentForeground,
      surfaceHover: roles.surfaceHover,
      surfaceSelected: roles.surfaceSelected,
      borderAccent: roles.borderAccent,
      borderFocus: legacy.colors.ring,
      statusSuccess: roles.statusSuccess,
      statusWarning: roles.statusWarning,
      statusDanger: roles.statusDanger,
      statusInfo: roles.statusInfo,
      statusDotSuccess: roles.statusSuccess,
      statusDotWarning: roles.statusWarning,
      statusDotDanger: roles.statusDanger,
      statusDotRunning: roles.statusInfo,
      statusSuccessTint: `${roles.statusSuccess}${appearance === "light" ? "1f" : "29"}`,
      destructive: roles.statusDanger,
      destructiveForeground: roles.foregroundInverse,
      primaryForeground: roles.foregroundInverse,
      popover: roles.elevated,
    });
    expect(toPluginTheme(theme).colors).toMatchObject({
      surface3: theme.colors.surface3,
      surface4: theme.colors.surface4,
      surfaceHover: roles.surfaceHover,
      surfaceSelected: roles.surfaceSelected,
      borderAccent: roles.borderAccent,
      ring: legacy.colors.ring,
      surfaceElevated: roles.elevated,
      surfaceBubbleUser: roles.bubbleUser,
      surfaceCode: roles.code,
      foregroundInverse: roles.foregroundInverse,
      accentForeground: roles.accentForeground,
      statusInfo: roles.statusInfo,
    });
  });

  it("uses the code role in native inline and fenced Markdown without repainting tables", () => {
    const theme = buildPluginTheme({
      ...legacy,
      appearance,
      colors: { ...legacy.colors, ...roles },
    });
    const { markdownStyle } = createMarkdownStyles(theme, { blockGap: 12 });
    expect(markdownStyle.code?.backgroundColor).toBe(roles.code);
    expect(markdownStyle.codeBlock?.backgroundColor).toBe(roles.code);
    expect(markdownStyle.table?.headerBackgroundColor).toBe(legacy.colors.control);
  });

  it("keeps legacy palettes and status defaults working", () => {
    const theme = buildPluginTheme({ ...legacy, appearance });
    const builtin = appearance === "light" ? lightTheme : darkTheme;
    expect(theme.colors).toMatchObject({
      surfaceElevated: legacy.colors.raised,
      surfaceBubbleUser: theme.colors.surface3,
      surfaceCode: legacy.colors.control,
      foregroundInverse: legacy.colors.foreground,
      accentForeground: legacy.colors.background,
      popover: appearance === "light" ? legacy.colors.background : legacy.colors.control,
      primaryForeground: legacy.colors.background,
      destructiveForeground: appearance === "light" ? legacy.colors.background : "#ffffff",
      statusSuccess: builtin.colors.statusSuccess,
      statusDotSuccess: builtin.colors.statusDotSuccess,
      destructive: builtin.colors.destructive,
    });
  });

  it.each(Object.keys(roles))("rejects invalid %s colors", (role) => {
    expect(() =>
      parsePluginThemeContribution({ ...legacy, colors: { ...legacy.colors, [role]: "invalid" } }),
    ).toThrow();
  });

  it.each(["#abc", "#aabbcc80"])("derives a valid status tint from %s", (statusSuccess) => {
    const theme = buildPluginTheme({
      ...legacy,
      appearance,
      colors: { ...legacy.colors, statusSuccess },
    });
    expect(theme.colors.statusSuccess).toBe(statusSuccess);
    expect(theme.colors.statusSuccessTint).toBe(`#aabbcc${appearance === "light" ? "1f" : "29"}`);
  });
});
