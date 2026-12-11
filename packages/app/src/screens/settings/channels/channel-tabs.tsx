import { useCallback, useMemo } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";

export type ChannelTab = "lark" | "wecom";

export function ChannelTabs({
  value,
  onChange,
}: {
  value: ChannelTab;
  onChange: (value: ChannelTab) => void;
}) {
  const lark = useCallback(() => onChange("lark"), [onChange]);
  const wecom = useCallback(() => onChange("wecom"), [onChange]);
  const larkState = useMemo(() => ({ selected: value === "lark" }), [value]);
  const wecomState = useMemo(() => ({ selected: value === "wecom" }), [value]);
  return (
    <View style={styles.tabs} accessibilityRole="tablist" testID="host-channel-tabs">
      <Button
        onPress={lark}
        variant={value === "lark" ? "secondary" : "ghost"}
        accessibilityRole="tab"
        aria-selected={value === "lark"}
        accessibilityState={larkState}
      >
        飞书
      </Button>
      <Button
        onPress={wecom}
        variant={value === "wecom" ? "secondary" : "ghost"}
        accessibilityRole="tab"
        aria-selected={value === "wecom"}
        accessibilityState={wecomState}
      >
        微信
      </Button>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  tabs: { flexDirection: "row", gap: theme.spacing[2], marginBottom: theme.spacing[4] },
}));
