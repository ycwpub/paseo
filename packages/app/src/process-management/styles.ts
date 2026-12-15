import { StyleSheet } from "react-native-unistyles";

export const processStyles = StyleSheet.create((theme) => ({
  section: { gap: theme.spacing[4], marginBottom: theme.spacing[6], minWidth: 0 },
  card: { gap: theme.spacing[3], padding: theme.spacing[4], minWidth: 0 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2], alignItems: "center" },
  heading: { color: theme.colors.foreground, fontSize: theme.fontSize.lg, fontWeight: "600" },
  text: { color: theme.colors.foreground, fontSize: theme.fontSize.sm, flexShrink: 1 },
  muted: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm, flexShrink: 1 },
  error: { color: theme.colors.statusDanger, fontSize: theme.fontSize.sm },
  grow: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
  field: { flexGrow: 1, flexBasis: 180, minWidth: 0 },
  switchRow: { flexDirection: "row", gap: theme.spacing[3], alignItems: "center" },
  logs: { color: theme.colors.foreground, fontSize: theme.fontSize.sm, lineHeight: 20 },
}));
