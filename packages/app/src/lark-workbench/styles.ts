import { StyleSheet } from "react-native-unistyles";

export function useWorkbenchStyles() {
  return styles;
}
const styles = StyleSheet.create((theme) => ({
  root: { flex: 1, minHeight: 0, backgroundColor: theme.colors.surface0 },
  row: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  toolbar: { padding: 12, gap: 10, borderBottomWidth: 1, borderColor: theme.colors.border },
  body: { flex: 1, minHeight: 0, flexDirection: "row" },
  resize: { width: 6, backgroundColor: theme.colors.surface2, flexShrink: 0 },
  navigation: {
    width: 150,
    flexGrow: 0,
    flexShrink: 0,
    padding: 8,
    borderRightWidth: 1,
    borderColor: theme.colors.border,
  },
  list: { width: 300, minWidth: 0, borderRightWidth: 1, borderColor: theme.colors.border },
  compactList: { flex: 1, minWidth: 0 },
  panel: { flex: 1, minWidth: 0, borderRightWidth: 1, borderColor: theme.colors.border },
  content: { padding: 16, gap: 12 },
  chooser: { maxHeight: 180 },
  editor: { padding: 12, gap: 8, borderTopWidth: 1, borderColor: theme.colors.border },
  card: { padding: 12, gap: 6, borderBottomWidth: 1, borderColor: theme.colors.border },
  messageBody: { gap: 6 },
  selected: { backgroundColor: theme.colors.surfaceSelected ?? theme.colors.surface2 },
  title: { color: theme.colors.foreground, fontSize: 16, fontWeight: "600" },
  text: { color: theme.colors.foreground, fontSize: 14 },
  muted: { color: theme.colors.foregroundMuted, fontSize: 12 },
  error: { color: theme.colors.destructive, fontSize: 13 },
  chip: { padding: 8, borderRadius: 8, backgroundColor: theme.colors.surface2, minWidth: 44 },
  avatar: { color: theme.colors.accent, fontSize: 18, fontWeight: "600", textAlign: "center" },
  avatarFrame: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface2,
    flexShrink: 0,
  },
  identity: { flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0, flexShrink: 1 },
  identityName: { flexShrink: 1, flexGrow: 1, minWidth: 0 },
  profileBackdrop: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0, 0, 0, 0.3)",
    padding: 16,
  },
  profileCard: { backgroundColor: theme.colors.surface0, borderRadius: 12, padding: 16, gap: 12 },
  profileContent: { gap: 12, paddingVertical: 8 },
  form: { padding: 16, gap: 16, maxWidth: 760, width: "100%", alignSelf: "center" },
}));
