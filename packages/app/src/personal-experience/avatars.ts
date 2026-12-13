export type AvatarPack = "orbit" | "monogram";
export type AvatarTier = "compact" | "regular" | "large";
export type AvatarState = "idle" | "thinking" | "working" | "needs_you" | "offline";
export interface AvatarPreference {
  pack: AvatarPack;
  tier: AvatarTier;
  // Independent of the app/chat appearance; defaults to light when unset.
  theme?: "light" | "dark";
}
export function avatarAppearance(input: AvatarPreference & { state: AvatarState }) {
  const theme = input.theme ?? "light";
  return {
    pack: input.pack,
    theme,
    size: { compact: 32, regular: 56, large: 88 }[input.tier],
    stateColor: {
      idle: "#4d9277",
      thinking: "#7e71c7",
      working: "#328cc1",
      needs_you: "#bb731c",
      offline: "#7d8794",
    }[input.state],
    border: theme === "dark" ? "#d8dfeb" : "#243449",
    background: input.pack === "orbit" ? "#d4e5dd" : "#dfdcf0",
    // Activity states animate; idle/offline stay still.
    pulse: input.state === "thinking" || input.state === "working" || input.state === "needs_you",
    // Tier adds visible rings, not just size: compact 1, regular 2, large 3.
    rings: { compact: 1, regular: 2, large: 3 }[input.tier],
  };
}
