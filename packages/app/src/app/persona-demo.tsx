import { StyleSheet, Text, View } from "react-native";
import { IsolatedExperienceDemo } from "@/personal-experience";

// Standalone offline demo route. It runs without any daemon, host or network
// client and can never send or forward messages externally.
export default function PersonaDemoRoute() {
  return (
    <View style={styles.root}>
      <View style={styles.banner}>
        <Text accessibilityRole="header" style={styles.bannerText}>
          ISOLATED DEMO - no daemon, no external messages
        </Text>
      </View>
      <View style={styles.body}>
        <IsolatedExperienceDemo />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#182235" },
  banner: { padding: 12, backgroundColor: "#263247" },
  bannerText: { color: "#e5ebf5", fontSize: 13, fontWeight: "600", textAlign: "center" },
  body: { flex: 1 },
});
