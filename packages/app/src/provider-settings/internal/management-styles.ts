import { StyleSheet } from "react-native-unistyles";
export const managementStyles = StyleSheet.create((theme) => ({
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: theme.spacing[2] },
  pickerRow: { flexDirection: "row", alignItems: "center" },
  modelRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[2],
  },
  identity: { flex: 1, minWidth: 0 },
  id: { color: theme.colors.foregroundMuted, fontFamily: theme.fontFamily.mono },
  body: { padding: theme.spacing[4], gap: theme.spacing[4] },
}));
