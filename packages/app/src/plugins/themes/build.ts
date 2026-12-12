import type { PluginMessage } from "@getpaseo/plugin/client";
import { isPluginMessage } from "@getpaseo/plugin/client/host";
import { z } from "zod";
import { HexColorSchema } from "@getpaseo/protocol/messages";
import type { PluginThemeContribution } from "../types";
import {
  buildDarkSemanticColors,
  buildDarkTheme,
  buildLightSemanticColors,
  buildLightTheme,
  darkTheme,
  lightTheme,
  type Theme,
} from "@/styles/theme";
import {
  deriveNeutralFills,
  deriveTertiaryText,
  deriveSurfaceStates,
  deriveSidebarStateText,
} from "@/styles/derive-colors";

const contributionSchema: z.ZodType<PluginThemeContribution> = z.strictObject({
  id: z.string(),
  name: z.union([z.string().trim().min(1).max(60), z.custom<PluginMessage>(isPluginMessage)]),
  appearance: z.enum(["light", "dark"]),
  colors: z.strictObject({
    background: HexColorSchema,
    foreground: HexColorSchema,
    raised: HexColorSchema,
    control: HexColorSchema,
    border: HexColorSchema,
    accent: HexColorSchema.optional(),
    mutedForeground: HexColorSchema,
    ring: HexColorSchema,
    sidebar: HexColorSchema.optional(),
    sidebarHover: HexColorSchema.optional(),
    sidebarSelected: HexColorSchema.optional(),
    surface3: HexColorSchema.optional(),
    surface4: HexColorSchema.optional(),
    foregroundExtraMuted: HexColorSchema.optional(),
    elevated: HexColorSchema.optional(),
    bubbleUser: HexColorSchema.optional(),
    code: HexColorSchema.optional(),
    foregroundInverse: HexColorSchema.optional(),
    accentForeground: HexColorSchema.optional(),
    surfaceHover: HexColorSchema.optional(),
    surfaceSelected: HexColorSchema.optional(),
    borderAccent: HexColorSchema.optional(),
    statusSuccess: HexColorSchema.optional(),
    statusWarning: HexColorSchema.optional(),
    statusDanger: HexColorSchema.optional(),
    statusInfo: HexColorSchema.optional(),
  }),
});

export function parsePluginThemeContribution(value: unknown): PluginThemeContribution {
  return contributionSchema.parse(value);
}

function buildDarkPluginTheme(contribution: PluginThemeContribution): Theme {
  const colors = contribution.colors;
  const accent = colors.accent ?? colors.foreground;
  const fills = deriveNeutralFills(colors.background, colors.foreground, "dark");
  const sidebar = colors.sidebar ?? colors.background;
  const states = deriveSurfaceStates(sidebar, colors.foreground, "dark");
  const hover = colors.sidebarHover ?? states.hover;
  const selected = colors.sidebarSelected ?? states.selected;
  const tertiary =
    colors.foregroundExtraMuted ?? deriveTertiaryText(colors.mutedForeground, colors.background);
  return buildDarkTheme(
    buildDarkSemanticColors({
      surface0: colors.background,
      surface1: colors.raised,
      surface2: colors.control,
      surface3: colors.surface3 ?? fills.surface3,
      surface4: colors.surface4 ?? fills.surface4,
      surfaceElevated: colors.elevated,
      surfaceBubbleUser: colors.bubbleUser,
      surfaceCode: colors.code,
      foregroundInverse: colors.foregroundInverse,
      surfaceHover: colors.surfaceHover,
      surfaceSelected: colors.surfaceSelected,
      statusSuccess: colors.statusSuccess,
      statusWarning: colors.statusWarning,
      statusDanger: colors.statusDanger,
      statusInfo: colors.statusInfo,
      surfaceSidebar: sidebar,
      surfaceSidebarHover: hover,
      surfaceSidebarSelected: selected,
      foregroundSidebarHover:
        colors.foregroundExtraMuted ?? deriveSidebarStateText(tertiary, hover, colors.foreground),
      foregroundSidebarSelected:
        colors.foregroundExtraMuted ??
        deriveSidebarStateText(tertiary, selected, colors.foreground),
      foreground: colors.foreground,
      foregroundMuted: colors.mutedForeground,
      foregroundExtraMuted: tertiary,
      border: colors.border,
      borderAccent: colors.borderAccent ?? colors.border,
      accent,
      accentBright: accent,
      accentForeground: colors.accentForeground ?? colors.background,
      destructive: darkTheme.colors.destructive,
      terminalBlack: colors.control,
      terminalBrightBlack: colors.ring,
      ring: colors.ring,
    }),
  );
}

function buildLightPluginTheme(contribution: PluginThemeContribution): Theme {
  const colors = contribution.colors;
  const accent = colors.accent ?? colors.foreground;
  const fills = deriveNeutralFills(colors.background, colors.foreground, "light");
  const sidebar = colors.sidebar ?? colors.control;
  const states = deriveSurfaceStates(sidebar, colors.foreground, "light");
  const hover = colors.sidebarHover ?? states.hover;
  const selected = colors.sidebarSelected ?? states.selected;
  const tertiary =
    colors.foregroundExtraMuted ?? deriveTertiaryText(colors.mutedForeground, colors.background);
  return buildLightTheme(
    buildLightSemanticColors({
      surface0: colors.background,
      surface1: colors.raised,
      surface2: colors.control,
      surface3: colors.surface3 ?? fills.surface3,
      surface4: colors.surface4 ?? fills.surface4,
      surfaceElevated: colors.elevated,
      surfaceBubbleUser: colors.bubbleUser,
      surfaceCode: colors.code,
      foregroundInverse: colors.foregroundInverse,
      surfaceHover: colors.surfaceHover,
      surfaceSelected: colors.surfaceSelected,
      statusSuccess: colors.statusSuccess,
      statusWarning: colors.statusWarning,
      statusDanger: colors.statusDanger,
      statusInfo: colors.statusInfo,
      surfaceSidebar: sidebar,
      surfaceSidebarHover: hover,
      surfaceSidebarSelected: selected,
      foregroundSidebarHover:
        colors.foregroundExtraMuted ?? deriveSidebarStateText(tertiary, hover, colors.foreground),
      foregroundSidebarSelected:
        colors.foregroundExtraMuted ??
        deriveSidebarStateText(tertiary, selected, colors.foreground),
      foreground: colors.foreground,
      foregroundMuted: colors.mutedForeground,
      foregroundExtraMuted: tertiary,
      border: colors.border,
      borderAccent: colors.borderAccent ?? colors.border,
      accent,
      accentBright: accent,
      accentForeground: colors.accentForeground ?? colors.background,
      primary: colors.foreground,
      primaryForeground: colors.background,
      destructive: lightTheme.colors.destructive,
      terminalBlack: colors.foreground,
      terminalBrightBlack: colors.ring,
      ring: colors.ring,
    }),
  );
}

export function buildPluginTheme(contribution: PluginThemeContribution): Theme {
  return contribution.appearance === "light"
    ? buildLightPluginTheme(contribution)
    : buildDarkPluginTheme(contribution);
}
