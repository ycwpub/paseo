import { useCallback } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { ScrollView, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { Button } from "@/components/ui/button";
import { normalizeProjectSettingsRouteId } from "@/utils/host-routes";
import { UsageScreen } from "./usage-screen";

export function UsageBudgetRoute() {
  const params = useLocalSearchParams<{ serverId?: string }>();
  const serverId = normalizeProjectSettingsRouteId(params.serverId);
  const router = useRouter();
  const back = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace({ pathname: "/settings/hosts/[serverId]/usage", params: { serverId } });
  }, [router, serverId]);
  return (
    <HostRouteBootstrapBoundary>
      <ScrollView contentContainerStyle={styles.container}>
        <View style={styles.content}>
          <Button size="sm" variant="outline" onPress={back}>
            返回使用情况
          </Button>
          <Text accessibilityRole="header" style={styles.heading}>
            预算与高级详情
          </Text>
          <UsageScreen key={serverId} serverId={serverId} />
        </View>
      </ScrollView>
    </HostRouteBootstrapBoundary>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: { padding: theme.spacing[4], backgroundColor: theme.colors.background, flexGrow: 1 },
  content: { maxWidth: 1100, width: "100%", alignSelf: "center", gap: theme.spacing[4] },
  heading: { fontSize: theme.fontSize["2xl"], color: theme.colors.foreground, fontWeight: "600" },
}));
