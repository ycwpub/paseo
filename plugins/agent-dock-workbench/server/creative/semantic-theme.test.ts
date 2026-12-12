import { expect, it } from "vitest";
import { buildTheme } from "./themes.js";
import { toCreativeThemeContribution } from "../../client/creative-theme.js";

it("keeps independent AgentDock roles through storage and the host contribution", () => {
  const theme = buildTheme({
    name: "Independent roles",
    appearance: "dark",
    tokens: {
      bgCanvas: "#101112",
      bgSurface: "#202122",
      bgSurfaceHover: "#303132",
      bgElevated: "#212223",
      bgBubbleUser: "#313233",
      bgCode: "#414243",
      textInverse: "#fafbfc",
      accent: "#515253",
      accentForeground: "#fbfcfd",
      success: "#123456",
      warning: "#234567",
      danger: "#345678",
      info: "#456789",
    },
  });
  expect(theme.colors.raised).toBe("#202122");
  expect(theme.colors.control).toBe("#303132");
  const contribution = toCreativeThemeContribution(theme);
  expect(contribution.colors).toMatchObject({
    background: theme.tokens.bgCanvas,
    raised: theme.tokens.bgSurface,
    control: theme.tokens.bgSurfaceHover,
    surfaceHover: theme.tokens.bgSurfaceHover,
    elevated: theme.tokens.bgElevated,
    bubbleUser: theme.tokens.bgBubbleUser,
    code: theme.tokens.bgCode,
    foregroundInverse: theme.tokens.textInverse,
    accentForeground: theme.tokens.accentForeground,
    statusSuccess: theme.tokens.success,
    statusWarning: theme.tokens.warning,
    statusDanger: theme.tokens.danger,
    statusInfo: theme.tokens.info,
  });
});

it("prefers stored semantic tokens over the legacy collapsed palette", () => {
  const theme = buildTheme({ name: "Stored roles", appearance: "light" });
  const contribution = toCreativeThemeContribution({
    ...theme,
    colors: { ...theme.colors, raised: "#123456", control: "#234567" },
    tokens: { ...theme.tokens, bgSurface: "#345678", bgCode: "#456789" },
  });
  expect(contribution.colors.raised).toBe("#345678");
  expect(contribution.colors.code).toBe("#456789");
});
