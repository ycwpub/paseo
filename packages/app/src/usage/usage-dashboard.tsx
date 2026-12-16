import { useCallback } from "react";
import { useRouter } from "expo-router";
import { View } from "react-native";
import { Button } from "@/components/ui/button";
import { UsageScopeScreen } from "./usage-scope-screen";
import { usageStyles as styles } from "./usage-report-view";

export function UsageDashboard({ serverId }: { serverId: string }) {
  const router = useRouter();
  const openBudget = useCallback(() => {
    router.push({ pathname: "/settings/hosts/[serverId]/usage-budget", params: { serverId } });
  }, [router, serverId]);
  return (
    <View style={styles.section}>
      <UsageScopeScreen serverId={serverId} />
      <Button variant="outline" onPress={openBudget}>
        预算与高级详情
      </Button>
    </View>
  );
}
