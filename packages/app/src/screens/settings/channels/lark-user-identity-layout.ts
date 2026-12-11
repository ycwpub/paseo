import type { ViewStyle } from "react-native";
export const personalLayout = {
  section: { gap: 12 },
  spaced: { gap: 18 },
  editor: { gap: 16 },
  fields: { gap: 8 },
  details: { gap: 10 },
  account: { gap: 6 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  compactActions: { flexDirection: "row", gap: 8 },
} satisfies Record<string, ViewStyle>;
