import type { PluginThemeContribution } from "@getpaseo/plugin";
import type { CreativeTheme } from "../shared/creative.js";

/** Stored AgentDock tokens are authoritative, including themes with older collapsed palettes. */
export function toCreativeThemeContribution(theme: CreativeTheme): PluginThemeContribution {
  const { id, name, appearance, tokens: t } = theme;
  return {
    id,
    name,
    appearance,
    colors: {
      ...theme.colors,
      background: t.bgCanvas,
      sidebar: t.bgSidebar,
      raised: t.bgSurface,
      control: t.bgSurfaceHover,
      surfaceHover: t.bgSurfaceHover,
      elevated: t.bgElevated,
      bubbleUser: t.bgBubbleUser,
      code: t.bgCode,
      foreground: t.textPrimary,
      mutedForeground: t.textSecondary,
      foregroundExtraMuted: t.textMuted,
      foregroundInverse: t.textInverse,
      border: t.borderSubtle,
      borderAccent: t.borderStrong,
      ring: t.borderStrong,
      accent: t.accent,
      surfaceSelected: t.accentSoft,
      sidebarSelected: t.accentSoft,
      accentForeground: t.accentForeground,
      statusSuccess: t.success,
      statusWarning: t.warning,
      statusDanger: t.danger,
      statusInfo: t.info,
    },
  };
}
