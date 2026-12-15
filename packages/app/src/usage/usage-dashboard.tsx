import { useCallback, useState } from "react";
import { View } from "react-native";
import { Button } from "@/components/ui/button";
import { UsageScopeScreen } from "./usage-scope-screen";
import { UsageScreen } from "./usage-screen";
import { usageStyles as styles } from "./usage-report-view";

export function UsageDashboard({ serverId }: { serverId: string }) {
  const [advanced, setAdvanced] = useState(false);
  const toggle = useCallback(() => setAdvanced((v) => !v), []);
  return (
    <View style={styles.section}>
      <UsageScopeScreen serverId={serverId} />
      <Button variant="outline" onPress={toggle}>
        {advanced ? "收起预算与高级详情" : "预算与高级详情"}
      </Button>
      {advanced && <UsageScreen serverId={serverId} />}
    </View>
  );
}
